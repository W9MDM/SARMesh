import { EventEmitter } from 'events';
import fs from 'fs';
import os from 'os';
import path from 'path';
import type tls from 'tls';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const userData = fs.mkdtempSync(path.join(os.tmpdir(), 'sarmesh-tak-stale-'));

vi.mock('electron', () => ({
  app: { getPath: () => userData },
}));

vi.mock('./log-service', async () => {
  const { sanitizeLogMessage } = await import('./sanitize-log-message');
  return { sanitizeLogMessage };
});

import { TAK_RESEND_INTERVAL_MS, TakServerManager } from './tak-server-manager';

const MIN = 60_000;
const NOW = Date.parse('2026-11-29T23:00:00.000Z');
const SETTINGS_FILE = path.join(userData, 'tak-settings.json');

interface Internals {
  _handleClient: (s: tls.TLSSocket) => void;
  startResendTimer: () => void;
  stopResendTimer: () => void;
}

function withClient(): { manager: TakServerManager; write: ReturnType<typeof vi.fn> } {
  const write = vi.fn();
  const socket = Object.assign(new EventEmitter(), {
    remoteAddress: '127.0.0.1',
    destroy: vi.fn(),
    write,
  }) as unknown as tls.TLSSocket;
  const manager = new TakServerManager();
  (manager as unknown as Internals)._handleClient(socket);
  write.mockClear();
  return { manager, write };
}

/** A unit parked in staging: last heard `minutesAgo`, not moving. */
function parkedUnit(nodeId: number, minutesAgo: number) {
  return {
    node_id: nodeId,
    short_name: `U${nodeId}`,
    latitude: 41.47,
    longitude: -87.06,
    last_heard: (NOW - minutesAgo * MIN) / 1000,
  };
}

function cotFor(write: ReturnType<typeof vi.fn>, nodeId: number): string[] {
  return write.mock.calls
    .map(([chunk]) => String(chunk))
    .flatMap((chunk) => chunk.split('</event>'))
    .filter((cot) => cot.includes(`uid="MESH-${nodeId}"`));
}

describe('TAK stale time and resend', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(NOW);
    fs.rmSync(SETTINGS_FILE, { force: true });
    vi.spyOn(console, 'debug').mockImplementation(() => {});
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('re-sends cached units every 60 seconds', () => {
    const { manager, write } = withClient();
    manager.onNodeUpdate(parkedUnit(1, 5));
    write.mockClear();

    (manager as unknown as Internals).startResendTimer();
    vi.advanceTimersByTime(TAK_RESEND_INTERVAL_MS);
    expect(cotFor(write, 1)).toHaveLength(1);
    vi.advanceTimersByTime(TAK_RESEND_INTERVAL_MS);
    expect(cotFor(write, 1)).toHaveLength(2);
    (manager as unknown as Internals).stopResendTimer();
  });

  it('keeps a unit parked 8 hours on the map with the default 12-hour window', () => {
    const { manager, write } = withClient();
    manager.onNodeUpdate(parkedUnit(2, 8 * 60));
    expect(cotFor(write, 2)).toHaveLength(1);
    manager.resendAllNodes();
    expect(cotFor(write, 2)).toHaveLength(2);
  });

  it('stops sending a unit once its window since last heard has passed', () => {
    const { manager, write } = withClient();
    manager.setStaleMinutes(60);
    manager.onNodeUpdate(parkedUnit(3, 30));
    expect(cotFor(write, 3)).toHaveLength(1);

    vi.setSystemTime(NOW + 31 * MIN);
    manager.resendAllNodes();
    expect(cotFor(write, 3)).toHaveLength(1);
  });

  it('applies a new stale time at once and re-sends with it', () => {
    const { manager, write } = withClient();
    manager.onNodeUpdate(parkedUnit(4, 0));
    write.mockClear();

    manager.setStaleMinutes(90);
    expect(manager.getStaleMinutes()).toBe(90);
    const [cot] = cotFor(write, 4);
    expect(cot).toContain(`stale="${new Date(NOW + 90 * MIN).toISOString()}"`);
  });

  it('rejects a stale time outside 10–1440 whole minutes', () => {
    const manager = new TakServerManager();
    expect(() => {
      manager.setStaleMinutes(9);
    }).toThrow();
    expect(() => {
      manager.setStaleMinutes(1441);
    }).toThrow();
    expect(() => {
      manager.setStaleMinutes(30.5);
    }).toThrow();
    expect(manager.getStaleMinutes()).toBe(720);
  });

  it('saves a new stale time into the existing settings file', () => {
    fs.writeFileSync(
      SETTINGS_FILE,
      JSON.stringify({
        enabled: true,
        port: 8089,
        serverName: 'sarmesh',
        requireClientCert: true,
        autoStart: true,
      }),
    );
    const manager = new TakServerManager();
    manager.setStaleMinutes(480);
    const saved = JSON.parse(fs.readFileSync(SETTINGS_FILE, 'utf-8')) as Record<string, unknown>;
    expect(saved.staleMinutes).toBe(480);
    expect(saved.autoStart).toBe(true);
    expect(manager.getSavedSettings()?.staleMinutes).toBe(480);
  });
});
