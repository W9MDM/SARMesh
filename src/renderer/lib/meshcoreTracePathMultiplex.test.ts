import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { touch } from '@/shared/touch';

import { meshcorePathHashSizeFromTraceFlags } from '../../shared/meshcorePathHash';
import { meshcoreTraceHopDisplayRows } from './meshcorePathChainDisplay';
import {
  buildMeshcoreSendTracePathFrame,
  cancelAllPendingMeshcoreTracePaths,
  MC_CMD_SEND_TRACE_PATH,
  meshcoreTracePendingRouteCount,
  meshcoreTraceResponsesInFlightCount,
  meshcoreTraceWireRequest,
  resetMeshcoreTraceResponsesInFlightForTests,
  startMeshcoreTracePathMultiplexed,
  traceDataPayloadToResult,
} from './meshcoreTracePathMultiplex';
import { MC_RESP_ERR, MC_RESP_SENT } from './meshcoreWireCodes';
import { createRepeaterRemoteRpcQueue } from './repeaterRemoteRpcQueue';

function createTraceConn() {
  const handlers = new Map<string | number, Set<(...args: unknown[]) => void>>();
  return {
    on(event: string | number, cb: (...args: unknown[]) => void) {
      let set = handlers.get(event);
      if (!set) {
        set = new Set();
        handlers.set(event, set);
      }
      set.add(cb);
    },
    off(event: string | number, cb: (...args: unknown[]) => void) {
      handlers.get(event)?.delete(cb);
    },
    once(event: string | number, cb: (...args: unknown[]) => void) {
      const wrapper = (...args: unknown[]) => {
        handlers.get(event)?.delete(wrapper);
        cb(...args);
      };
      let set = handlers.get(event);
      if (!set) {
        set = new Set();
        handlers.set(event, set);
      }
      set.add(wrapper);
    },
    emit(event: string | number, payload?: unknown) {
      handlers.get(event)?.forEach((cb) => {
        cb(payload);
      });
    },
    sendToRadioFrame: vi.fn(async () => {}),
    sendCommandSendTracePath: vi.fn((...args: unknown[]) => {
      touch(args);
      return Promise.resolve();
    }),
  };
}

describe('meshcoreTracePathMultiplex multibyte', () => {
  it('decodes 2-byte trace payload (10 hash bytes, 6 SNR bytes)', () => {
    const pathHashes = Array.from({ length: 10 }, (_, i) => i + 1);
    const pathSnrs = [40, 41, 42, 43, 44, 45];
    const result = traceDataPayloadToResult({
      pathLen: 10,
      flags: 1,
      pathHashes,
      pathSnrs,
      lastSnr: 11.25,
      tag: 0x1234,
    });
    expect(result.pathLen).toBe(5);
    expect(result.pathLenByte).toBe(10);
    expect(result.pathHashes).toHaveLength(10);
    expect(result.pathSnrs).toHaveLength(5);
    expect(result.lastSnr).toBe(11.25);
  });

  it('aligns hop display rows with decoded segments and hash size from flags', () => {
    // 1-byte hashes: 3 segments [relay, relay2, dest], 3 SNR hop bytes + lastSnr
    // node_ids chosen so meshcoreNodeHash(id) === path hash byte
    const relayId = 0xaa;
    const relay2Id = 0xbb;
    const destId = 0xcc;
    const result = traceDataPayloadToResult({
      pathLen: 3,
      flags: 0,
      pathHashes: [0xaa, 0xbb, 0xcc],
      pathSnrs: [40, 41, 42],
      lastSnr: 8.5,
      tag: 1,
    });
    expect(result.pathLen).toBe(3);
    expect(result.pathSnrs).toHaveLength(3);
    expect(meshcorePathHashSizeFromTraceFlags(result.flags)).toBe(1);
    const hashSizeBytes = 1;

    const rows = meshcoreTraceHopDisplayRows({
      pathHashes: result.pathHashes,
      pathSnrs: result.pathSnrs,
      hashSizeBytes,
      destNodeId: destId,
      getNodeLabel: (id) =>
        id === relayId ? 'R1' : id === relay2Id ? 'R2' : id === destId ? 'Dest' : '?',
      candidates: [
        { node_id: relayId, last_heard: 1 },
        { node_id: relay2Id, last_heard: 1 },
        { node_id: destId, last_heard: 1 },
      ],
    });
    // Dest segment suppressed; two intermediate hops remain
    expect(rows).toHaveLength(2);
    expect(rows.map((r) => r.label)).toEqual(['R1', 'R2']);
    expect(rows.map((r) => r.snr)).toEqual(result.pathSnrs.slice(0, 2));
  });
});

const MC_PUSH_TRACE_DATA = 0x89;

describe('meshcoreTraceWireRequest', () => {
  it('keeps 1-byte paths on flags 0', () => {
    const path = new Uint8Array([0x11, 0x22, 0x33]);
    expect(meshcoreTraceWireRequest(path, 1)).toEqual({ flags: 0, path });
    expect(meshcoreTraceWireRequest(path)).toEqual({ flags: 0, path });
  });

  it('sends 2-byte paths with flags 1', () => {
    const path = new Uint8Array([0x11, 0x12, 0x21, 0x22]);
    expect(meshcoreTraceWireRequest(path, 2)).toEqual({ flags: 1, path });
  });

  it('traces 3-byte paths as 2-byte prefixes with flags 1', () => {
    const path = new Uint8Array([0x11, 0x12, 0x13, 0x21, 0x22, 0x23]);
    const wire = meshcoreTraceWireRequest(path, 3);
    expect(wire.flags).toBe(1);
    expect(Array.from(wire.path)).toEqual([0x11, 0x12, 0x21, 0x22]);
  });

  it('falls back to flags 0 when the path is not a whole number of hashes', () => {
    const path = new Uint8Array([0x11, 0x22, 0x33, 0x44]);
    expect(meshcoreTraceWireRequest(path, 3)).toEqual({ flags: 0, path });
    expect(meshcoreTraceWireRequest(new Uint8Array([0x11, 0x22, 0x33]), 2).flags).toBe(0);
  });
});

describe('buildMeshcoreSendTracePathFrame', () => {
  it('lays out [36, tag u32 LE, auth u32 LE, flags, path]', () => {
    const frame = buildMeshcoreSendTracePathFrame(
      0xdeadbeef,
      0,
      1,
      new Uint8Array([0xaa, 0xbb, 0xcc, 0xdd]),
    );
    expect(Array.from(frame)).toEqual([
      MC_CMD_SEND_TRACE_PATH,
      0xef,
      0xbe,
      0xad,
      0xde,
      0,
      0,
      0,
      0,
      1,
      0xaa,
      0xbb,
      0xcc,
      0xdd,
    ]);
  });
});

describe('startMeshcoreTracePathMultiplexed success', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    resetMeshcoreTraceResponsesInFlightForTests();
  });
  afterEach(() => {
    vi.useRealTimers();
    resetMeshcoreTraceResponsesInFlightForTests();
  });

  it('resolves when TraceData arrives after RESP_SENT', async () => {
    const conn = createTraceConn();
    let capturedTag = 0;
    vi.mocked(conn.sendCommandSendTracePath).mockImplementation((...args: unknown[]) => {
      capturedTag = args[0] as number;
      return Promise.resolve();
    });
    const runSerialized = createRepeaterRemoteRpcQueue();
    const handle = startMeshcoreTracePathMultiplexed(
      conn,
      new Uint8Array([0xab]),
      1000,
      runSerialized,
    );
    await Promise.resolve();
    await Promise.resolve();
    conn.emit(MC_RESP_SENT, { estTimeout: 200 });
    await Promise.resolve();
    expect(meshcoreTraceResponsesInFlightCount()).toBe(1);

    conn.emit(MC_PUSH_TRACE_DATA, {
      tag: capturedTag,
      pathLen: 2,
      flags: 0,
      pathHashes: [1, 2],
      pathSnrs: [40, 41],
      lastSnr: 5,
    });
    const result = await handle.promise;
    expect(result.pathLen).toBe(2);
    expect(result.pathLenByte).toBe(2);
    expect(meshcoreTraceResponsesInFlightCount()).toBe(0);
  });

  it('sends a 3-byte route as a flags 1 raw frame and returns the 3-byte route', async () => {
    const conn = createTraceConn();
    const route = new Uint8Array([0x11, 0x12, 0x13, 0x21, 0x22, 0x23]);
    const runSerialized = createRepeaterRemoteRpcQueue();
    const handle = startMeshcoreTracePathMultiplexed(conn, route, 1000, runSerialized, {
      hashSizeBytes: 3,
    });
    await Promise.resolve();
    await Promise.resolve();
    expect(conn.sendCommandSendTracePath).not.toHaveBeenCalled();
    expect(conn.sendToRadioFrame).toHaveBeenCalledTimes(1);
    const sentCalls = vi.mocked(conn.sendToRadioFrame).mock.calls as unknown as Uint8Array[][];
    const frame = sentCalls[0]?.[0] ?? new Uint8Array(0);
    expect(frame[0]).toBe(MC_CMD_SEND_TRACE_PATH);
    expect(frame[9]).toBe(1);
    expect(Array.from(frame.subarray(10))).toEqual([0x11, 0x12, 0x21, 0x22]);
    const tag = new DataView(frame.buffer, frame.byteOffset).getUint32(1, true);

    conn.emit(MC_RESP_SENT, { estTimeout: 200 });
    await Promise.resolve();
    conn.emit(MC_PUSH_TRACE_DATA, {
      tag,
      pathLen: 4,
      flags: 1,
      pathHashes: [0x11, 0x12, 0x21, 0x22],
      pathSnrs: [40, 41, 42],
      lastSnr: 5,
    });
    const result = await handle.promise;
    expect(result.pathLen).toBe(2);
    expect(result.pathHashes).toEqual([0x11, 0x12, 0x21, 0x22]);
    expect(Array.from(result.routePath ?? [])).toEqual(Array.from(route));
  });

  it('rejects on RESP_ERR during send', async () => {
    const conn = createTraceConn();
    const runSerialized = createRepeaterRemoteRpcQueue();
    const handle = startMeshcoreTracePathMultiplexed(
      conn,
      new Uint8Array([0xcd]),
      1000,
      runSerialized,
    );
    await Promise.resolve();
    conn.emit(MC_RESP_ERR);
    await expect(handle.promise).rejects.toThrow(/rejected trace/i);
  });
  it('does not SendTracePath while a prior TraceData is still in flight', async () => {
    const conn = createTraceConn();
    const runSerialized = createRepeaterRemoteRpcQueue();
    let firstTag = 0;
    let secondSendCount = 0;
    vi.mocked(conn.sendCommandSendTracePath).mockImplementation((...args: unknown[]) => {
      if (firstTag === 0) firstTag = args[0] as number;
      else secondSendCount += 1;
      return Promise.resolve();
    });

    const first = startMeshcoreTracePathMultiplexed(
      conn,
      new Uint8Array([0x11]),
      1000,
      runSerialized,
    );
    await Promise.resolve();
    await Promise.resolve();
    conn.emit(MC_RESP_SENT, { estTimeout: 500 });
    await Promise.resolve();
    expect(meshcoreTraceResponsesInFlightCount()).toBe(1);

    const second = startMeshcoreTracePathMultiplexed(
      conn,
      new Uint8Array([0x22]),
      1000,
      runSerialized,
    );
    await Promise.resolve();
    await Promise.resolve();
    // Still awaiting first TraceData — second must not have sent yet.
    expect(secondSendCount).toBe(0);

    conn.emit(MC_PUSH_TRACE_DATA, {
      tag: firstTag,
      pathLen: 1,
      flags: 0,
      pathHashes: [0x11],
      pathSnrs: [40],
      lastSnr: 5,
    });
    await first.promise;
    await vi.advanceTimersByTimeAsync(60);
    await Promise.resolve();
    await Promise.resolve();
    conn.emit(MC_RESP_SENT, { estTimeout: 200 });
    await Promise.resolve();
    expect(secondSendCount).toBe(1);
    second.cancel('test cleanup');
    await expect(second.promise).rejects.toThrow(/test cleanup/);
  });
});

describe('startMeshcoreTracePathMultiplexed cancel', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    resetMeshcoreTraceResponsesInFlightForTests();
  });
  afterEach(() => {
    vi.useRealTimers();
    resetMeshcoreTraceResponsesInFlightForTests();
  });

  it('releases pending route counters when cancelled before TraceData', async () => {
    const conn = createTraceConn();
    const runSerialized = createRepeaterRemoteRpcQueue();
    const handle = startMeshcoreTracePathMultiplexed(
      conn,
      new Uint8Array([0xab]),
      1000,
      runSerialized,
    );
    await Promise.resolve();
    await Promise.resolve();
    expect(meshcoreTracePendingRouteCount()).toBe(1);

    conn.emit(MC_RESP_SENT, { estTimeout: 500 });
    await Promise.resolve();
    expect(meshcoreTraceResponsesInFlightCount()).toBe(1);

    handle.cancel('outer timeout');
    await expect(handle.promise).rejects.toThrow(/outer timeout/i);
    expect(meshcoreTracePendingRouteCount()).toBe(0);
    expect(meshcoreTraceResponsesInFlightCount()).toBe(0);
  });

  it('cancelAllPending during idle wait does not SendTracePath or leak in-flight', async () => {
    const conn = createTraceConn();
    const runSerialized = createRepeaterRemoteRpcQueue();
    let firstTag = 0;
    let secondSendCount = 0;
    vi.mocked(conn.sendCommandSendTracePath).mockImplementation((...args: unknown[]) => {
      if (firstTag === 0) firstTag = args[0] as number;
      else secondSendCount += 1;
      return Promise.resolve();
    });

    const first = startMeshcoreTracePathMultiplexed(
      conn,
      new Uint8Array([0x11]),
      1000,
      runSerialized,
    );
    await Promise.resolve();
    await Promise.resolve();
    conn.emit(MC_RESP_SENT, { estTimeout: 500 });
    await Promise.resolve();
    expect(meshcoreTraceResponsesInFlightCount()).toBe(1);

    const second = startMeshcoreTracePathMultiplexed(
      conn,
      new Uint8Array([0x22]),
      1000,
      runSerialized,
    );
    await Promise.resolve();
    await Promise.resolve();
    expect(secondSendCount).toBe(0);

    const cancelled = cancelAllPendingMeshcoreTracePaths(conn, '0-hop CLI preempted stuck ping');
    expect(cancelled).toBe(2);
    await expect(first.promise).rejects.toThrow(/0-hop CLI preempted/i);
    await expect(second.promise).rejects.toThrow(/0-hop CLI preempted/i);

    await vi.advanceTimersByTimeAsync(200);
    await Promise.resolve();
    await Promise.resolve();

    expect(secondSendCount).toBe(0);
    expect(meshcoreTracePendingRouteCount()).toBe(0);
    expect(meshcoreTraceResponsesInFlightCount()).toBe(0);
  });
});
