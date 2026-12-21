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
  // No rate limit, so only the duplicate check can hold a beacon back.
  minIntervalSeconds: 0,
  maxAgeSeconds: 600,
};

async function startedManager(): Promise<{
  manager: InstanceType<typeof AprsBridgeManager>;
  sink: InstanceType<typeof CaltopoDesktopSink>;
  posts: string[];
}> {
  const posts: string[] = [];
  const sink = new CaltopoDesktopSink((url) => {
    posts.push(url);
    return Promise.resolve({ ok: true, status: 200 });
  });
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
  return { manager, sink, posts };
}

const NOW_SEC = Math.floor(Date.now() / 1000);

describe('AprsBridgeManager duplicate fixes', () => {
  beforeEach(() => {
    userData.dir = mkdtempSync(join(tmpdir(), 'aprs-duplicate-'));
  });

  afterEach(() => {
    rmSync(userData.dir, { recursive: true, force: true });
  });

  it('beacons one fix offered twice (MQTT update and node save) once', async () => {
    const { manager, sink, posts } = await startedManager();
    const fix = { node_id: 42, latitude: 41.5418, longitude: -87.128, last_heard: NOW_SEC - 10 };

    const first = manager.onNodeUpdate(fix);
    const second = manager.onNodeUpdate({ ...fix, long_name: 'Team 1' });
    expect(typeof first).toBe('object');
    expect(second).toBe('duplicate');

    await sink.flush();
    await manager.stop();
    expect(posts).toHaveLength(2); // one marker, one track
    expect(manager.getRecent()).toHaveLength(1);
  });

  it('drops the second offer when it arrives with no last_heard', async () => {
    const { manager } = await startedManager();
    expect(typeof manager.onNodeUpdate({ node_id: 42, latitude: 41.5, longitude: -87.1 })).toBe(
      'object',
    );
    expect(manager.onNodeUpdate({ node_id: 42, latitude: 41.5, longitude: -87.1 })).toBe(
      'duplicate',
    );
    await manager.stop();
  });

  it('beacons a radio that has moved', async () => {
    const { manager } = await startedManager();
    manager.onNodeUpdate({ node_id: 42, latitude: 41.5, longitude: -87.1, last_heard: NOW_SEC });
    const moved = manager.onNodeUpdate({
      node_id: 42,
      latitude: 41.5001,
      longitude: -87.1,
      last_heard: NOW_SEC,
    });
    expect(typeof moved).toBe('object');
    await manager.stop();
  });

  it('beacons a radio whose altitude changed', async () => {
    const { manager } = await startedManager();
    const base = { node_id: 42, latitude: 41.5, longitude: -87.1, last_heard: NOW_SEC };
    manager.onNodeUpdate({ ...base, altitude: 200 });
    expect(typeof manager.onNodeUpdate({ ...base, altitude: 240 })).toBe('object');
    await manager.stop();
  });

  it('beacons a radio that stayed put once it is heard again later', async () => {
    const { manager } = await startedManager();
    const base = { node_id: 42, latitude: 41.5, longitude: -87.1 };
    manager.onNodeUpdate({ ...base, last_heard: NOW_SEC - 60 });
    // A newer packet from the same spot is a fresh report, not a copy.
    expect(typeof manager.onNodeUpdate({ ...base, last_heard: NOW_SEC })).toBe('object');
    await manager.stop();
  });

  it('keeps each radio separate', async () => {
    const { manager } = await startedManager();
    manager.setRoster([
      ...manager.getRoster(),
      {
        nodeId: 43,
        callsign: 'TEAM2',
        trackerType: 'ground-team',
        symbolTable: '/',
        symbolCode: '[',
        enabled: true,
      },
    ]);
    const fix = { latitude: 41.5, longitude: -87.1, last_heard: NOW_SEC };
    expect(typeof manager.onNodeUpdate({ node_id: 42, ...fix })).toBe('object');
    expect(typeof manager.onNodeUpdate({ node_id: 43, ...fix })).toBe('object');
    await manager.stop();
  });
});
