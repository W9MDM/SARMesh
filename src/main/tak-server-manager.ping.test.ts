import { EventEmitter } from 'events';
import type tls from 'tls';
import { describe, expect, it, vi } from 'vitest';

vi.mock('electron', () => ({
  app: { getPath: () => '/tmp/sarmesh-test' },
}));

vi.mock('./log-service', async () => {
  const { sanitizeLogMessage } = await import('./sanitize-log-message');
  return { sanitizeLogMessage };
});

import { buildTakPong, countTakPings, TakServerManager } from './tak-server-manager';

/** A WinTAK 5.8 keepalive, as captured from a live session. */
const WINTAK_PING =
  '<?xml version="1.0"?>' +
  '<event version="2.0" uid="S-1-5-21-1-ping" type="t-x-c-t" access="Undefined"' +
  ' time="2026-11-29T20:39:00.621Z" start="2026-11-29T20:39:00.621Z"' +
  ' stale="2026-11-29T20:39:10.621Z" how="m-g">' +
  '<point lat="0.00000000" lon="0.00000000" hae="0.00000000" ce="9999999" le="9999999" />' +
  '<detail/></event>';

/** A WinTAK self-position (SA) event, which must not be answered. */
const WINTAK_SA =
  '<?xml version="1.0" encoding="utf-8" standalone="yes"?>' +
  '<event version="2.0" uid="S-1-5-21-1" type="a-f-G-E-V-C"' +
  ' time="2026-11-29T20:38:46.39Z" start="2026-11-29T20:38:46.39Z"' +
  ' stale="2026-11-29T20:45:01.39Z" how="h-g-i-g-o" access="Undefined">' +
  '<point lat="0" lon="0" hae="0" ce="9999999" le="9999999" />' +
  '<detail><contact callsign="CQJ" endpoint="*:-1:stcp" /></detail></event>';

function connect(): { socket: tls.TLSSocket; write: ReturnType<typeof vi.fn> } {
  const write = vi.fn();
  const socket = Object.assign(new EventEmitter(), {
    remoteAddress: '127.0.0.1',
    destroy: vi.fn(),
    write,
  }) as unknown as tls.TLSSocket;
  const manager = new TakServerManager() as unknown as {
    _handleClient: (s: tls.TLSSocket) => void;
  };
  manager._handleClient(socket);
  return { socket, write };
}

function pongsWritten(write: ReturnType<typeof vi.fn>): number {
  return write.mock.calls.filter(([data]) => String(data).includes('type="t-x-c-t-r"')).length;
}

describe('TAK ping/pong', () => {
  it('counts only t-x-c-t ping events', () => {
    expect(countTakPings(WINTAK_PING)).toBe(1);
    expect(countTakPings(WINTAK_SA)).toBe(0);
    expect(countTakPings(WINTAK_PING + WINTAK_SA + WINTAK_PING)).toBe(2);
    // The pong type must not be mistaken for a ping.
    expect(countTakPings(buildTakPong())).toBe(0);
  });

  it('builds a pong that is stale 20 s after it is sent', () => {
    const pong = buildTakPong(new Date('2026-11-29T20:39:00.000Z'));
    expect(pong).toContain('type="t-x-c-t-r"');
    expect(pong).toContain('time="2026-11-29T20:39:00.000Z"');
    expect(pong).toContain('stale="2026-11-29T20:39:20.000Z"');
    expect(pong.endsWith('</event>')).toBe(true);
  });

  it('answers each WinTAK ping with one pong', () => {
    const { socket, write } = connect();
    socket.emit('data', Buffer.from(WINTAK_SA + WINTAK_PING));
    expect(pongsWritten(write)).toBe(1);
    socket.emit('data', Buffer.from(WINTAK_PING + WINTAK_PING));
    expect(pongsWritten(write)).toBe(3);
  });

  it('answers a ping split across two reads once, when it completes', () => {
    const { socket, write } = connect();
    const half = Math.floor(WINTAK_PING.length / 2);
    socket.emit('data', Buffer.from(WINTAK_PING.slice(0, half)));
    expect(pongsWritten(write)).toBe(0);
    socket.emit('data', Buffer.from(WINTAK_PING.slice(half)));
    expect(pongsWritten(write)).toBe(1);
  });

  it('does not answer a self-position event', () => {
    const { socket, write } = connect();
    socket.emit('data', Buffer.from(WINTAK_SA));
    expect(pongsWritten(write)).toBe(0);
  });
});
