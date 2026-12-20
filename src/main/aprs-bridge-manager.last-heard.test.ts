import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { AprsSettings } from '../shared/aprs-types';
import { DEFAULT_APRS_SETTINGS } from '../shared/aprs-types';

const userData = { dir: '' };

vi.mock('electron', () => ({
  app: { getPath: () => userData.dir },
}));

const { AprsBridgeManager } = await import('./aprs-bridge-manager');
const { CaltopoDesktopSink } = await import('./aprs/caltopo-desktop');

/** CalTopo on (with a no-op fetch) so the bridge has a sink and binds no port. */
const SETTINGS: AprsSettings = {
  ...DEFAULT_APRS_SETTINGS,
  enabled: true,
  localServer: { ...DEFAULT_APRS_SETTINGS.localServer, enabled: false },
  caltopo: { ...DEFAULT_APRS_SETTINGS.caltopo, enabled: true, mapId: 'BQ4' },
  minIntervalSeconds: 0,
  maxAgeSeconds: 600,
};

/** `DDHHMMz` for a time, as the APRS encoder writes it. */
function zulu(ms: number): string {
  const d = new Date(ms);
  const two = (n: number) => String(n).padStart(2, '0');
  return `${two(d.getUTCDate())}${two(d.getUTCHours())}${two(d.getUTCMinutes())}z`;
}

async function startedManager(): Promise<InstanceType<typeof AprsBridgeManager>> {
  const sink = new CaltopoDesktopSink(() => Promise.resolve({ ok: true, status: 200 }));
  const manager = new AprsBridgeManager(sink);
  manager.setRoster([
    {
      nodeId: 42,
      callsign: 'TEAM1',
      trackerType: 'ground-team',
      symbolTable: '/',
      symbolCode: '[',
      enabled: true,
    },
  ]);
  await manager.start(SETTINGS);
  return manager;
}

describe('AprsBridgeManager last_heard units', () => {
  beforeEach(() => {
    userData.dir = mkdtempSync(join(tmpdir(), 'aprs-last-heard-'));
  });

  afterEach(() => {
    rmSync(userData.dir, { recursive: true, force: true });
  });

  it.each([
    ['unix seconds', (ms: number) => Math.floor(ms / 1000)],
    ['epoch milliseconds', (ms: number) => ms],
  ])('stamps the frame with the fix time when last_heard is %s', async (_label, toUnit) => {
    const manager = await startedManager();
    const heardMs = Date.now() - 60_000;
    const result = manager.onNodeUpdate({
      node_id: 42,
      latitude: 41.5418,
      longitude: -87.128,
      last_heard: toUnit(heardMs),
    });
    expect(typeof result).toBe('object');
    const frame = typeof result === 'object' ? result.frame : '';
    expect(frame).toContain(`:@${zulu(heardMs)}`);
    await manager.stop();
  });

  it('drops a stale fix whose last_heard is epoch milliseconds', async () => {
    const manager = await startedManager();
    const result = manager.onNodeUpdate({
      node_id: 42,
      latitude: 41.5418,
      longitude: -87.128,
      last_heard: Date.now() - 3_600_000,
    });
    expect(result).toBe('stale');
    await manager.stop();
  });
});
