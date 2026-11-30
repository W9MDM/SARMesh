import { useEffect, useRef } from 'react';

import type { TakChatResult, TakChatToMesh } from '@/shared/tak-types';

import {
  isTakChatToMesh,
  planTakChatParts,
  routeTakChat,
  TakChatResultTracker,
} from '../lib/tak/takChatBridge';
import type { MeshtasticSendOptions, StatusUpdateEvent } from '../lib/transport/types';
import type { DeviceState, MeshNode } from '../lib/types';

/** A chat with no result this long after it was sent is reported as not delivered. */
export const TAK_CHAT_RESULT_TIMEOUT_MS = 3 * 60_000;

/** The parts of the Meshtastic runtime the TAK chat bridge uses. */
export interface TakChatBridgeRuntime {
  state: Pick<DeviceState, 'status' | 'connectionType' | 'myNodeNum'>;
  mqttStatus: string;
  virtualNodeId?: number | null;
  nodes: ReadonlyMap<number, MeshNode>;
  sendMessage: (
    text: string,
    channel?: number,
    destination?: number,
    replyId?: number,
    options?: MeshtasticSendOptions,
  ) => number;
  onOutboundStatus: (listener: (event: StatusUpdateEvent) => void) => () => void;
}

const RADIO_UP: ReadonlySet<DeviceState['status']> = new Set(['connected', 'configured', 'stale']);

/**
 * Sends chats from TAK users (WinTAK, ATAK) to listed units over Meshtastic,
 * as a direct message to the unit's node, and reports each result back to the
 * TAK server. Mount once, from App.
 */
export function useTakChatBridge(runtime: TakChatBridgeRuntime): void {
  const runtimeRef = useRef(runtime);
  useEffect(() => {
    runtimeRef.current = runtime;
  });
  const { myNodeNum } = runtime.state;
  const virtualNodeId = runtime.virtualNodeId ?? 0;

  // Tell the TAK server this window sends chats, and which node numbers are
  // this app's own, so a unit's direct message to one of them is a reply.
  useEffect(() => {
    const ids = [myNodeNum, virtualNodeId].filter((n) => Number.isInteger(n) && n > 0);
    void window.electronAPI.tak.setChatBridge([...new Set(ids)]).catch((err: unknown) => {
      console.warn(
        '[useTakChatBridge] setChatBridge failed',
        err instanceof Error ? err.message : String(err),
      );
    });
  }, [myNodeNum, virtualNodeId]);

  useEffect(() => {
    const tracker = new TakChatResultTracker();
    const timers = new Map<string, ReturnType<typeof setTimeout>>();

    const report = (result: TakChatResult): void => {
      const timer = timers.get(result.requestId);
      if (timer) clearTimeout(timer);
      timers.delete(result.requestId);
      void window.electronAPI.tak.sendChatResult(result).catch((err: unknown) => {
        console.warn(
          '[useTakChatBridge] sendChatResult failed',
          err instanceof Error ? err.message : String(err),
        );
      });
    };

    const unsubStatus = runtimeRef.current.onOutboundStatus((event) => {
      const result = tracker.onStatus(event);
      if (result) report(result);
    });

    const unsubChat = window.electronAPI.tak.onChatToMesh((request: TakChatToMesh) => {
      if (!isTakChatToMesh(request)) return;
      const rt = runtimeRef.current;
      const fail = (error: string): void => {
        report({ requestId: request.requestId, ok: false, error });
      };
      const plan = planTakChatParts(request.senderCallsign, request.text);
      if (!plan.ok) {
        fail(plan.error);
        return;
      }
      const node = rt.nodes.get(request.nodeId);
      const route = routeTakChat({
        hasDevice: RADIO_UP.has(rt.state.status) && rt.state.connectionType != null,
        mqttConnected: rt.mqttStatus === 'connected',
        // Session flag when known, else the stored source.
        unitMqttOnly: node?.heard_via_mqtt_only ?? node?.source === 'mqtt',
      });
      if (!route.ok) {
        fail(route.error);
        return;
      }
      const tempIds: number[] = [];
      try {
        for (const part of plan.parts) {
          tempIds.push(
            rt.sendMessage(part, 0, request.nodeId, undefined, { mqttOnly: route.mqttOnly }),
          );
        }
      } catch (err) {
        const reason = err instanceof Error ? err.message : String(err);
        console.warn('[useTakChatBridge] send to unit failed', reason);
        fail(reason);
        return;
      }
      tracker.track(request.requestId, route.transport, tempIds);
      timers.set(
        request.requestId,
        setTimeout(() => {
          timers.delete(request.requestId);
          tracker.forgetRequest(request.requestId);
          report({
            requestId: request.requestId,
            ok: false,
            error: 'no answer from the radio within 3 minutes',
          });
        }, TAK_CHAT_RESULT_TIMEOUT_MS),
      );
    });

    return () => {
      unsubChat();
      unsubStatus();
      for (const timer of timers.values()) clearTimeout(timer);
      timers.clear();
    };
  }, []);
}
