import { useCallback, useEffect, useRef, useState } from 'react';

import type { TakChatResult, TakChatToMesh } from '@/shared/tak-types';

import {
  checkTakChatChannel,
  isTakChatToMesh,
  planTakChatParts,
  routeTakChat,
  TakChatResultTracker,
} from '../lib/tak/takChatBridge';
import { MS_PER_MINUTE } from '../lib/timeConstants';
import type { MeshtasticSendOptions, StatusUpdateEvent } from '../lib/transport/types';
import type { DeviceState, MeshNode } from '../lib/types';

/** A chat with no result this long after it was sent is reported as not delivered. */
export const TAK_CHAT_RESULT_TIMEOUT_MS = 3 * MS_PER_MINUTE;

/** The parts of the Meshtastic runtime the TAK chat bridge uses. */
export interface TakChatBridgeRuntime {
  state: Pick<DeviceState, 'status' | 'connectionType' | 'myNodeNum'>;
  mqttStatus: string;
  virtualNodeId?: number | null;
  nodes: ReadonlyMap<number, MeshNode>;
  /** The radio's channels now, to check the channel chosen in the TAK tab. */
  channels: readonly { index: number; name: string }[];
  sendMessage: (
    text: string,
    channel?: number,
    destination?: number,
    replyId?: number,
    options?: MeshtasticSendOptions,
  ) => number;
  onOutboundStatus: (listener: (event: StatusUpdateEvent) => void) => () => void;
  /** True when a radio is attached now: the check sendMessage itself uses. */
  hasRadioAttached: () => boolean;
}

/**
 * Sends chats from TAK users (WinTAK, ATAK) over Meshtastic on the channel
 * chosen in the TAK tab: a chat to a listed unit as a direct message to the
 * unit's node, an All Chat Rooms chat as a public broadcast on the group
 * channel. Reports each result back to the TAK server. Mount once, from App.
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

  // In-flight chats live as long as the hook, not as long as one runtime
  // subscription: a chat sent before the runtime object is replaced (a
  // reconnect, a provider re-mount) still gets its result from the new one.
  const [tracker] = useState(() => new TakChatResultTracker());
  const [timers] = useState(() => new Map<string, ReturnType<typeof setTimeout>>());

  const report = useCallback(
    (result: TakChatResult): void => {
      const timer = timers.get(result.requestId);
      if (timer) clearTimeout(timer);
      timers.delete(result.requestId);
      void window.electronAPI.tak.sendChatResult(result).catch((err: unknown) => {
        console.warn(
          '[useTakChatBridge] sendChatResult failed',
          err instanceof Error ? err.message : String(err),
        );
      });
    },
    [timers],
  );

  // Follow the runtime's status stream: subscribe again whenever the runtime
  // hands out a different onOutboundStatus, so acks from a replaced runtime
  // are never missed (they would otherwise surface as "no answer from the
  // radio within 3 minutes" on a chat that was delivered).
  const { onOutboundStatus } = runtime;
  useEffect(() => {
    return onOutboundStatus((event) => {
      const result = tracker.onStatus(event);
      if (result) report(result);
    });
  }, [onOutboundStatus, tracker, report]);

  useEffect(() => {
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
      const destination = request.kind === 'dm' ? request.nodeId : undefined;
      if (
        destination !== undefined &&
        (destination === rt.state.myNodeNum || destination === (rt.virtualNodeId ?? 0))
      ) {
        fail("this is SARMesh's own radio");
        return;
      }
      const channelCheck = checkTakChatChannel(request.channel, rt.channels);
      if (!channelCheck.ok) {
        fail(channelCheck.error);
        return;
      }
      const node = destination === undefined ? undefined : rt.nodes.get(destination);
      const route = routeTakChat({
        // Whether the send goes over the radio decides which link's ack counts,
        // so ask the same thing sendMessage asks, not the connection status,
        // which lags while a reconnect finishes.
        hasDevice: rt.hasRadioAttached(),
        mqttConnected: rt.mqttStatus === 'connected',
        // Session flag when known, else the stored source. A broadcast has no unit.
        unitMqttOnly: node !== undefined && (node.heard_via_mqtt_only ?? node.source === 'mqtt'),
      });
      if (!route.ok) {
        fail(route.error);
        return;
      }
      const tempIds: number[] = [];
      try {
        for (const part of plan.parts) {
          tempIds.push(
            rt.sendMessage(part, request.channel.index, destination, undefined, {
              mqttOnly: route.mqttOnly,
            }),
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
      for (const timer of timers.values()) clearTimeout(timer);
      timers.clear();
    };
  }, [tracker, timers, report]);
}
