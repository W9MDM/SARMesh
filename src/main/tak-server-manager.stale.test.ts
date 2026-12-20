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

import { TAK_SETTINGS_DEFAULT } from '../shared/tak-types';
import { MS_PER_MINUTE } from '../shared/timeConstants';
import {
  TAK_REPLY_MAX_AGE_MS,
  TAK_RESEND_INTERVAL_MS,
  TakServerManager,
} from './tak-server-manager';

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
  // Field setup: only listed units reach TAK; list the units these tests use.
  (manager as unknown as { onlyListedUnits: boolean }).onlyListedUnits = true;
  manager.setListedUnitsSource(() =>
    [1, 2, 3, 4].map((nodeId) => ({
      nodeId,
      callsign: `U${nodeId}`,
      trackerType: 'ground-team' as const,
      symbolTable: '/',
      symbolCode: '[',
      enabled: true,
    })),
  );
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

  it('keeps its timings in whole shared minutes', () => {
    expect(TAK_RESEND_INTERVAL_MS).toBe(MS_PER_MINUTE);
    expect(TAK_REPLY_MAX_AGE_MS).toBe(10 * MS_PER_MINUTE);
    expect(MIN).toBe(MS_PER_MINUTE);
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

  it('keeps a unit parked 8 hours on the map with a 12-hour window', () => {
    const { manager, write } = withClient();
    manager.setStaleMinutes(720);
    write.mockClear();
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

  it('sends no unit missing from the tracker list or switched off there', () => {
    const { manager, write } = withClient();
    manager.setListedUnitsSource(() => [
      {
        nodeId: 1,
        callsign: 'U1',
        trackerType: 'ground-team',
        symbolTable: '/',
        symbolCode: '[',
        enabled: false,
      },
    ]);
    manager.onNodeUpdate(parkedUnit(1, 5));
    manager.onNodeUpdate(parkedUnit(9, 5));
    manager.resendAllNodes();
    expect(cotFor(write, 1)).toHaveLength(0);
    expect(cotFor(write, 9)).toHaveLength(0);
  });

  it('sends every unit, unlisted ones as Cyan team members, when the filter is off', () => {
    const { manager, write } = withClient();
    (manager as unknown as { onlyListedUnits: boolean }).onlyListedUnits = false;
    manager.onNodeUpdate(parkedUnit(9, 5));
    const [cot] = cotFor(write, 9);
    expect(cot).toContain('type="a-f-G-U-C"');
    expect(cot).toContain('<__group name="Cyan" role="Team Member"/>');
    // Not on the list, so not a TAK contact.
    expect(cot).not.toContain('endpoint=');
  });

  it('with the filter off, sends a switched-off unit as an unlisted node', () => {
    const { manager, write } = withClient();
    (manager as unknown as { onlyListedUnits: boolean }).onlyListedUnits = false;
    manager.setListedUnitsSource(() => [
      {
        nodeId: 1,
        callsign: 'LIST1',
        trackerType: 'ground-team',
        symbolTable: '/',
        symbolCode: '[',
        enabled: false,
        takColor: 'Red',
      },
    ]);
    manager.onNodeUpdate(parkedUnit(1, 5));
    const [cot] = cotFor(write, 1);
    expect(cot).not.toContain('endpoint=');
    expect(cot).toContain('<contact callsign="U1"/>');
    expect(cot).toContain('<__group name="Cyan" role="Team Member"/>');
  });

  it('keeps running and sends nothing when the tracker list cannot be read', () => {
    const { manager, write } = withClient();
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    manager.setListedUnitsSource(() => {
      throw new Error('roster unreadable');
    });
    expect(() => {
      manager.onNodeUpdate(parkedUnit(1, 5));
    }).not.toThrow();
    expect(cotFor(write, 1)).toHaveLength(0);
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
    expect(manager.getStaleMinutes()).toBe(10);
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

  it('keeps a stale time and chat channels set before the server was ever started', () => {
    // Fresh install: no settings file until Start. The user picks the
    // channels and a stale time, then quits without starting the server.
    expect(fs.existsSync(SETTINGS_FILE)).toBe(false);
    const first = new TakServerManager();
    first.setStaleMinutes(720);
    first.setChatChannels({ index: 2, name: 'SAR' }, null);

    // Next launch: a new manager reads what was saved.
    const saved = new TakServerManager().getSavedSettings();
    expect(saved).toEqual({
      ...TAK_SETTINGS_DEFAULT,
      staleMinutes: 720,
      chatDmChannel: { index: 2, name: 'SAR' },
      chatGroupChannel: null,
    });
    // Whole settings, not a fragment: the fields tak:getSettings and the
    // startup auto-start check require are all there, and nothing starts.
    expect(saved).toMatchObject({
      enabled: false,
      port: 8089,
      serverName: 'sarmesh',
      requireClientCert: true,
      autoStart: false,
    });
  });
});
