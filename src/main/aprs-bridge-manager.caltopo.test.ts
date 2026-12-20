import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { AprsSettings } from '../shared/aprs-types';
import { DEFAULT_APRS_SETTINGS } from '../shared/aprs-types';
import type { CaltopoFetch } from './aprs/caltopo-desktop';

const userData = { dir: '' };

vi.mock('electron', () => ({
  app: { getPath: () => userData.dir },
}));

const { AprsBridgeManager } = await import('./aprs-bridge-manager');
const { CaltopoDesktopSink } = await import('./aprs/caltopo-desktop');

/** CalTopo on, every network sink off, so nothing binds a port. */
const SETTINGS: AprsSettings = {
  ...DEFAULT_APRS_SETTINGS,
  enabled: true,
  localServer: { ...DEFAULT_APRS_SETTINGS.localServer, enabled: false },
  caltopo: { ...DEFAULT_APRS_SETTINGS.caltopo, enabled: true, mapId: 'BQ4' },
  minIntervalSeconds: 0,
};

function setup(): { manager: InstanceType<typeof AprsBridgeManager>; urls: string[] } {
  const urls: string[] = [];
  const fetch: CaltopoFetch = (url) => {
    urls.push(url);
    return Promise.resolve({ ok: true, status: 200 });
  };
  const sink = new CaltopoDesktopSink(fetch);
  const manager = new AprsBridgeManager(sink);
  return { manager, urls };
}

describe('AprsBridgeManager CalTopo Desktop output', () => {
  beforeEach(() => {
    userData.dir = mkdtempSync(join(tmpdir(), 'aprs-caltopo-'));
  });

  afterEach(() => {
    rmSync(userData.dir, { recursive: true, force: true });
  });

  it('posts a roster radio position to CalTopo and records the sink', async () => {
    const { manager, urls } = setup();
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

    const result = manager.onNodeUpdate({
      node_id: 42,
      latitude: 41.5418,
      longitude: -87.128,
      last_heard: Math.floor(Date.now() / 1000),
    });
    expect(typeof result).toBe('object');
    expect(typeof result === 'object' && result.sinks).toEqual(['caltopo-desktop']);

    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(urls).toEqual([
      'http://127.0.0.1:8080/api/v1/map/BQ4/Marker/TEAM-01-marker',
      'http://127.0.0.1:8080/api/v1/map/BQ4/Shape/TEAM-01-track',
    ]);

    const status = manager.getStatus();
    expect(status.running).toBe(true);
    expect(status.sinks.find((s) => s.kind === 'caltopo-desktop')).toMatchObject({
      running: true,
      clients: 1,
      emitted: 1,
    });
    await manager.stop();
  });

  it('takes CalTopo off a beacon whose queued post was dropped by a stop', async () => {
    let release: () => void = () => {};
    const stalled = new Promise<void>((resolve) => {
      release = resolve;
    });
    const urls: string[] = [];
    const sink = new CaltopoDesktopSink(async (url) => {
      urls.push(url);
      if (urls.length === 1) await stalled;
      return { ok: true, status: 200 };
    });
    const manager = new AprsBridgeManager(sink);
    manager.setRoster(
      [
        [42, 'TEAM1'],
        [43, 'TEAM2'],
      ].map(([nodeId, callsign]) => ({
        nodeId: nodeId as number,
        callsign: callsign as string,
        trackerType: 'ground-team' as const,
        symbolTable: '/',
        symbolCode: '[',
        enabled: true,
      })),
    );
    await manager.start(SETTINGS);
    const heard = Math.floor(Date.now() / 1000);

    manager.onNodeUpdate({ node_id: 42, latitude: 41.5, longitude: -87.1, last_heard: heard });
    await Promise.resolve(); // TEAM1 is on the wire
    const queued = manager.onNodeUpdate({
      node_id: 43,
      latitude: 41.6,
      longitude: -87.2,
      last_heard: heard,
    });
    expect(typeof queued === 'object' && queued.sinks).toEqual(['caltopo-desktop']);

    await manager.stop();
    release();
    await sink.flush();

    const [team2, team1] = manager.getRecent();
    expect(team2?.callsign).toBe('TEAM2');
    expect(team2?.sinks).toEqual([]);
    expect(team1?.callsign).toBe('TEAM1');
    expect(team1?.sinks).toEqual(['caltopo-desktop']);
    expect(urls.some((url) => url.includes('TEAM-02'))).toBe(false);
  });

  it('sends the test beacon to CalTopo as TEST-1', async () => {
    const { manager, urls } = setup();
    await manager.start(SETTINGS);
    manager.sendTestBeacon('TEST-1', 41.5934, -87.3464);
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(urls[0]).toBe('http://127.0.0.1:8080/api/v1/map/BQ4/Marker/TEST-1-marker');
    await manager.stop();
  });

  it('ignores radios not on the roster', async () => {
    const { manager, urls } = setup();
    await manager.start(SETTINGS);
    expect(manager.onNodeUpdate({ node_id: 7, latitude: 41.5, longitude: -87.1 })).toBe(
      'not-tracked',
    );
    expect(urls).toHaveLength(0);
    await manager.stop();
  });

  it('surfaces a missing map ID as a start error', async () => {
    const { manager } = setup();
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {});
    await manager.start({ ...SETTINGS, caltopo: { ...SETTINGS.caltopo, mapId: '' } });
    expect(manager.getStatus().error).toMatch(/^CalTopo Desktop: .*map ID/);
    errors.mockRestore();
    await manager.stop();
  });

  it('fills CalTopo defaults into a settings file from an older build', () => {
    const { manager } = setup();
    const older: Partial<AprsSettings> = { ...DEFAULT_APRS_SETTINGS };
    delete older.caltopo;
    manager.saveSettings(older as AprsSettings);
    expect(manager.loadSettings().caltopo).toEqual(DEFAULT_APRS_SETTINGS.caltopo);
  });
});
