import { Connection } from '@liamcottle/meshcore.js';
import type EventEmitter from '@liamcottle/meshcore.js/src/events.js';
import { describe, expect, it } from 'vitest';

// patches/@liamcottle__meshcore.js@1.15.0.patch (src/connection/connection.js, getStats): stock
// 1.15.x listened for the Stats reply with once(), but its callback skips a reply of another stats
// type. useMeshcoreRuntime asks for radio and packet stats together (and a send can start another
// round while the poll is in flight), so the first reply unhooked every pending request and the
// others never settled: each held its promise and the caller's async frame until an Err reply.
const STATS_RESPONSE = 24;
const STATS_CORE = 0;
const STATS_RADIO = 1;
const STATS_PACKETS = 2;
// Body lengths after the type byte: core u16+u32+u8, radio i16+i8+i8+u32+u32, packets 7 x u32.
const BODY_BYTES: Record<number, number> = {
  [STATS_CORE]: 7,
  [STATS_RADIO]: 12,
  [STATS_PACKETS]: 28,
};

class FakeCompanion extends Connection {
  readonly sent: Uint8Array[] = [];

  sendToRadioFrame(data: Uint8Array): Promise<void> {
    this.sent.push(data);
    return Promise.resolve();
  }

  reply(type: number): void {
    const frame = new Uint8Array(2 + BODY_BYTES[type]);
    frame[0] = STATS_RESPONSE;
    frame[1] = type;
    this.onFrameReceived(frame);
  }
}

const tick = () => new Promise((r) => setTimeout(r, 0));
const HUNG = 'hung';
const settleOrHung = <T>(p: Promise<T>) =>
  Promise.race([
    p,
    new Promise<typeof HUNG>((r) => {
      setTimeout(() => {
        r(HUNG);
      }, 200);
    }),
  ]);
const statsListeners = (c: Connection) =>
  (c as unknown as EventEmitter).eventListenersMap.get(STATS_RESPONSE)?.length ?? 0;

describe('meshcore.js getStats with concurrent requests (patched)', () => {
  it('settles radio and packet requests made together when replies arrive in separate ticks', async () => {
    const conn = new FakeCompanion();
    const both = Promise.all([conn.getStatsRadio(), conn.getStatsPackets()]);
    await tick();
    // Both GetStats commands are out before the first reply: [command code, stats type].
    expect(conn.sent.map((frame) => frame[1])).toEqual([STATS_RADIO, STATS_PACKETS]);
    conn.reply(STATS_RADIO);
    await tick();
    await tick();
    conn.reply(STATS_PACKETS);
    const result = await settleOrHung(both);
    expect(result).not.toBe(HUNG);
    if (result === HUNG) return;
    expect(result.map((r) => r.type)).toEqual([STATS_RADIO, STATS_PACKETS]);
    expect(statsListeners(conn)).toBe(0);
  });

  it('keeps a pending request through a reply of another type from an overlapping round', async () => {
    const conn = new FakeCompanion();
    const radio = conn.getStatsRadio();
    const core = conn.getStatsCore();
    await tick();
    conn.reply(STATS_CORE);
    await tick();
    await tick();
    expect(await settleOrHung(core)).not.toBe(HUNG);
    conn.reply(STATS_RADIO);
    const result = await settleOrHung(radio);
    expect(result).not.toBe(HUNG);
    if (result === HUNG) return;
    expect(result.type).toBe(STATS_RADIO);
    expect(statsListeners(conn)).toBe(0);
  });
});
