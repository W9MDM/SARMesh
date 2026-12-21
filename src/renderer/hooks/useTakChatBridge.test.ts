import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { TakChatResult, TakChatToMesh } from '@/shared/tak-types';

import type { StatusUpdateEvent } from '../lib/transport/types';
import type { MeshNode } from '../lib/types';
import {
  TAK_CHAT_RESULT_TIMEOUT_MS,
  type TakChatBridgeRuntime,
  useTakChatBridge,
} from './useTakChatBridge';

const RF_UNIT = 1111;
const MQTT_UNIT = 3333;
const DM_CHANNEL = { index: 2, name: 'SAR' };
const GROUP_CHANNEL = { index: 1, name: 'Teams' };

function node(id: number, extra: Partial<MeshNode>): MeshNode {
  return {
    node_id: id,
    short_name: '',
    long_name: '',
    hw_model: '',
    snr: 0,
    battery: 0,
    last_heard: 0,
    latitude: null,
    longitude: null,
    ...extra,
  };
}

describe('useTakChatBridge', () => {
  let chatHandler: ((r: TakChatToMesh) => void) | null;
  let statusListener: ((e: StatusUpdateEvent) => void) | null;
  let results: TakChatResult[];
  let nextTempId: number;
  let runtime: TakChatBridgeRuntime;
  const setChatBridge = vi.fn().mockResolvedValue(undefined);

  beforeEach(() => {
    chatHandler = null;
    statusListener = null;
    results = [];
    nextTempId = 100;
    setChatBridge.mockClear();
    window.electronAPI.tak.setChatBridge = setChatBridge;
    window.electronAPI.tak.onChatToMesh = vi.fn((cb: (r: TakChatToMesh) => void) => {
      chatHandler = cb;
      return () => {
        chatHandler = null;
      };
    });
    window.electronAPI.tak.sendChatResult = vi.fn((r: TakChatResult) => {
      results.push(r);
      return Promise.resolve();
    });
    runtime = {
      state: { status: 'configured', connectionType: 'ble', myNodeNum: 0xabc },
      mqttStatus: 'connected',
      virtualNodeId: 0xdef,
      nodes: new Map([
        [RF_UNIT, node(RF_UNIT, { source: 'rf', heard_via_mqtt_only: false })],
        [MQTT_UNIT, node(MQTT_UNIT, { source: 'mqtt', heard_via_mqtt_only: true })],
      ]),
      channels: [
        { index: 0, name: 'LongFast' },
        { index: 1, name: 'Teams' },
        { index: 2, name: 'SAR' },
      ],
      sendMessage: vi.fn(() => nextTempId++),
      hasRadioAttached: () => true,
      onOutboundStatus: vi.fn((l: (e: StatusUpdateEvent) => void) => {
        statusListener = l;
        return () => {
          statusListener = null;
        };
      }),
    };
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  const chat = (nodeId: number, text: string): TakChatToMesh => ({
    requestId: `req-${nodeId}`,
    kind: 'dm',
    nodeId,
    channel: DM_CHANNEL,
    senderCallsign: 'CP-SMITH',
    text,
  });
  const groupChat = (text: string): TakChatToMesh => ({
    requestId: 'req-group',
    kind: 'group',
    channel: GROUP_CHANNEL,
    senderCallsign: 'CP-SMITH',
    text,
  });

  it("reports this app's own node numbers to the TAK server", () => {
    renderHook(() => {
      useTakChatBridge(runtime);
    });
    expect(setChatBridge).toHaveBeenCalledWith([0xabc, 0xdef]);
  });

  it('sends a chat to an RF unit as a DM on the chosen DM channel and reports the radio ack', () => {
    renderHook(() => {
      useTakChatBridge(runtime);
    });
    act(() => {
      chatHandler!(chat(RF_UNIT, 'Hold'));
    });
    expect(runtime.sendMessage).toHaveBeenCalledWith('CP-SMITH: Hold', 2, RF_UNIT, undefined, {
      mqttOnly: false,
    });
    act(() => {
      statusListener!({ tempId: 100, transport: 'mqtt', status: 'acked' });
    });
    expect(results).toEqual([]);
    act(() => {
      statusListener!({ tempId: 100, transport: 'device', status: 'acked' });
    });
    expect(results).toEqual([{ requestId: `req-${RF_UNIT}`, ok: true }]);
  });

  it('sends a chat to an MQTT-only unit over MQTT only, in parts', () => {
    renderHook(() => {
      useTakChatBridge(runtime);
    });
    act(() => {
      chatHandler!(chat(MQTT_UNIT, 'word '.repeat(100)));
    });
    expect(runtime.sendMessage).toHaveBeenCalledTimes(3);
    for (const call of vi.mocked(runtime.sendMessage).mock.calls) {
      expect(call[2]).toBe(MQTT_UNIT);
      expect(call[4]).toEqual({ mqttOnly: true });
    }
    act(() => {
      for (const tempId of [100, 101, 102]) {
        statusListener!({ tempId, transport: 'mqtt', status: 'acked' });
      }
    });
    expect(results).toEqual([{ requestId: `req-${MQTT_UNIT}`, ok: true }]);
  });

  it('sends an All Chat Rooms chat as a broadcast on the group channel, never channel 0', () => {
    renderHook(() => {
      useTakChatBridge(runtime);
    });
    act(() => {
      chatHandler!(groupChat('All teams hold'));
    });
    expect(runtime.sendMessage).toHaveBeenCalledWith(
      'CP-SMITH: All teams hold',
      1,
      undefined,
      undefined,
      { mqttOnly: false },
    );
    act(() => {
      statusListener!({ tempId: 100, transport: 'device', status: 'acked' });
    });
    expect(results).toEqual([{ requestId: 'req-group', ok: true }]);
  });

  it.each([
    ['the radio', 0xabc],
    ['the MQTT node', 0xdef],
  ])("refuses a DM to SARMesh's own node (%s)", (_label, own) => {
    renderHook(() => {
      useTakChatBridge(runtime);
    });
    act(() => {
      chatHandler!(chat(own, 'Hold'));
    });
    expect(runtime.sendMessage).not.toHaveBeenCalled();
    expect(results).toEqual([
      { requestId: `req-${own}`, ok: false, error: "this is SARMesh's own radio" },
    ]);
  });

  it('refuses when the chosen channel was removed or renamed on the radio', () => {
    runtime.channels = [
      { index: 0, name: 'LongFast' },
      { index: 2, name: 'Other' },
    ];
    renderHook(() => {
      useTakChatBridge(runtime);
    });
    act(() => {
      chatHandler!(chat(RF_UNIT, 'Hold'));
      chatHandler!(groupChat('All teams hold'));
    });
    expect(runtime.sendMessage).not.toHaveBeenCalled();
    expect(results).toEqual([
      {
        requestId: `req-${RF_UNIT}`,
        ok: false,
        error: "channel 2 has changed; choose it again in SARMesh's TAK tab",
      },
      { requestId: 'req-group', ok: false, error: 'channel 1 is not set up on the radio' },
    ]);
  });

  it.each([
    ['reconnecting', null],
    ['connecting', 'ble'],
  ] as const)(
    'counts the radio ack while the connection status still reads %s after a reconnect',
    (status, connectionType) => {
      // Field case (Nov 30): the radio reconnected, the send went out over it
      // and was acked, but the status lagged, so the bridge waited on MQTT.
      runtime = { ...runtime, state: { status, connectionType, myNodeNum: 0xabc } };
      renderHook(() => {
        useTakChatBridge(runtime);
      });
      act(() => {
        chatHandler!(chat(RF_UNIT, 'Hold'));
        chatHandler!(groupChat('All teams hold'));
      });
      act(() => {
        statusListener!({ tempId: 100, transport: 'device', status: 'acked' });
        statusListener!({ tempId: 101, transport: 'device', status: 'acked' });
      });
      expect(results).toEqual([
        { requestId: `req-${RF_UNIT}`, ok: true },
        { requestId: 'req-group', ok: true },
      ]);
    },
  );

  it('waits on MQTT when no radio is attached', () => {
    runtime = { ...runtime, hasRadioAttached: () => false };
    renderHook(() => {
      useTakChatBridge(runtime);
    });
    act(() => {
      chatHandler!(chat(RF_UNIT, 'Hold'));
    });
    act(() => {
      statusListener!({ tempId: 100, transport: 'device', status: 'acked' });
    });
    expect(results).toEqual([]);
    act(() => {
      statusListener!({ tempId: 100, transport: 'mqtt', status: 'acked' });
    });
    expect(results).toEqual([{ requestId: `req-${RF_UNIT}`, ok: true }]);
  });

  it('reports a failed radio send with its reason', () => {
    renderHook(() => {
      useTakChatBridge(runtime);
    });
    act(() => {
      chatHandler!(chat(RF_UNIT, 'Hold'));
      statusListener!({ tempId: 100, transport: 'device', status: 'failed', error: 'no ack' });
    });
    expect(results).toEqual([{ requestId: `req-${RF_UNIT}`, ok: false, error: 'no ack' }]);
  });

  it('reports without sending when there is no link or the chat is too long', () => {
    runtime = {
      ...runtime,
      state: { status: 'disconnected', connectionType: null, myNodeNum: 0 },
      mqttStatus: 'disconnected',
      hasRadioAttached: () => false,
    };
    renderHook(() => {
      useTakChatBridge(runtime);
    });
    act(() => {
      chatHandler!(chat(RF_UNIT, 'Hold'));
      chatHandler!({ ...chat(RF_UNIT, 'x'.repeat(5000)), requestId: 'long' });
    });
    expect(runtime.sendMessage).not.toHaveBeenCalled();
    expect(results).toEqual([
      { requestId: `req-${RF_UNIT}`, ok: false, error: 'the radio and MQTT are both offline' },
      { requestId: 'long', ok: false, error: 'the message is too long (over 9 parts)' },
    ]);
  });

  it('reports a send that throws', () => {
    runtime.sendMessage = vi.fn(() => {
      throw new Error('Not connected');
    });
    renderHook(() => {
      useTakChatBridge(runtime);
    });
    act(() => {
      chatHandler!(chat(RF_UNIT, 'Hold'));
    });
    expect(results).toEqual([{ requestId: `req-${RF_UNIT}`, ok: false, error: 'Not connected' }]);
  });

  it('reports no answer after 3 minutes, and ignores a late ack', () => {
    vi.useFakeTimers();
    renderHook(() => {
      useTakChatBridge(runtime);
    });
    act(() => {
      chatHandler!(chat(RF_UNIT, 'Hold'));
    });
    act(() => {
      vi.advanceTimersByTime(TAK_CHAT_RESULT_TIMEOUT_MS);
    });
    expect(results).toEqual([
      {
        requestId: `req-${RF_UNIT}`,
        ok: false,
        error: 'no answer from the radio within 3 minutes',
      },
    ]);
    act(() => {
      statusListener!({ tempId: 100, transport: 'device', status: 'acked' });
    });
    expect(results).toHaveLength(1);
  });

  it('follows a replaced runtime: its acks still settle a chat sent before the swap', () => {
    const { rerender } = renderHook(
      (rt: TakChatBridgeRuntime) => {
        useTakChatBridge(rt);
      },
      { initialProps: runtime },
    );
    act(() => {
      chatHandler!(chat(RF_UNIT, 'Hold'));
    });
    const firstListener = statusListener;
    expect(firstListener).not.toBeNull();

    // The runtime is replaced (reconnect, provider re-mount) with its own
    // status stream; the old one goes quiet.
    let newListener: ((e: StatusUpdateEvent) => void) | null = null;
    const replaced: TakChatBridgeRuntime = {
      ...runtime,
      onOutboundStatus: vi.fn((l: (e: StatusUpdateEvent) => void) => {
        newListener = l;
        return () => {
          newListener = null;
        };
      }),
    };
    rerender(replaced);
    expect(replaced.onOutboundStatus).toHaveBeenCalledTimes(1);
    // Unsubscribed from the old runtime.
    expect(statusListener).toBeNull();
    act(() => {
      newListener!({ tempId: 100, transport: 'device', status: 'acked' });
    });
    expect(results).toEqual([{ requestId: `req-${RF_UNIT}`, ok: true }]);
  });

  it('does not subscribe again when the runtime re-renders with the same status stream', () => {
    const { rerender } = renderHook(
      (rt: TakChatBridgeRuntime) => {
        useTakChatBridge(rt);
      },
      { initialProps: runtime },
    );
    rerender({ ...runtime, mqttStatus: 'disconnected' });
    rerender({ ...runtime, nodes: new Map() });
    expect(runtime.onOutboundStatus).toHaveBeenCalledTimes(1);
    expect(statusListener).not.toBeNull();
  });

  it('ignores malformed requests and stops listening on unmount', () => {
    const { unmount } = renderHook(() => {
      useTakChatBridge(runtime);
    });
    act(() => {
      chatHandler!({ ...chat(RF_UNIT, 'hi'), nodeId: -1 });
      chatHandler!({ ...chat(RF_UNIT, 'hi'), channel: { index: 9, name: 'x' } });
      chatHandler!({ ...groupChat('hi'), nodeId: RF_UNIT });
    });
    expect(runtime.sendMessage).not.toHaveBeenCalled();
    unmount();
    expect(chatHandler).toBeNull();
    expect(statusListener).toBeNull();
  });
});
