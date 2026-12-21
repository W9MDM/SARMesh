import http from 'node:http';
import type { AddressInfo } from 'node:net';

import { afterEach, describe, expect, it, vi } from 'vitest';

import type { AprsCaltopoSettings } from '../../shared/aprs-types';
import {
  buildCaltopoMarker,
  buildCaltopoTrack,
  CALTOPO_MAX_TRACK_POINTS,
  CaltopoDesktopSink,
  caltopoErrorMessage,
  caltopoFeatureName,
  caltopoFeatureUrl,
  type CaltopoFetch,
  caltopoFormBody,
  caltopoStyle,
} from './caltopo-desktop';

const SETTINGS: AprsCaltopoSettings = {
  enabled: true,
  host: '127.0.0.1',
  port: 8080,
  mapId: 'BQ4',
  trackClass: 'Shape',
};

interface Call {
  url: string;
  body: string;
}

function recordingFetch(status = 200): { fetch: CaltopoFetch; calls: Call[] } {
  const calls: Call[] = [];
  const fetch: CaltopoFetch = (url, init) => {
    calls.push({ url, body: init.body });
    return Promise.resolve({ ok: status >= 200 && status < 300, status });
  };
  return { fetch, calls };
}

/** Decode a `json=<feature>` form body back to the feature. */
function decodeBody(body: string): { id: string; geometry: { coordinates: unknown } } {
  const json = new URLSearchParams(body).get('json');
  if (json === null) throw new Error('body has no json field');
  return JSON.parse(json) as { id: string; geometry: { coordinates: unknown } };
}

describe('caltopoFeatureName', () => {
  it.each([
    ['TEAM1', 'TEAM-01'],
    ['TEAM-01', 'TEAM-01'],
    ['TEAM52', 'TEAM-52'],
    ['SARSIM', 'SARSIM'],
    ['TEAM12-5', 'TEAM12-5'],
  ])('%s -> %s', (callsign, expected) => {
    expect(caltopoFeatureName(callsign)).toBe(expected);
  });
});

describe('caltopoStyle', () => {
  it('colours teams by number: TEAM-01 red circle, TEAM-02 blue square', () => {
    expect(caltopoStyle('TEAM-01')).toEqual({ color: '#FF0000', symbol: 'circle' });
    expect(caltopoStyle('TEAM-02')).toEqual({ color: '#0000FF', symbol: 'square' });
  });

  it('wraps the palette and never indexes out of range', () => {
    expect(caltopoStyle('TEAM-13')).toEqual(caltopoStyle('TEAM-01'));
    expect(caltopoStyle('TEAM-00').color).toMatch(/^#[0-9A-F]{6}$/);
  });

  it('draws other callsigns as a green triangle', () => {
    expect(caltopoStyle('TEST-1')).toEqual({ color: '#00FF00', symbol: 'triangle' });
  });
});

describe('feature builders', () => {
  it('builds a marker as a GeoJSON point in lon, lat order', () => {
    const marker = buildCaltopoMarker('TEAM-01', {
      callsign: 'TEAM1',
      latitude: 41.5418123456,
      longitude: -87.128,
      team: 'Alpha',
    });
    expect(marker.id).toBe('TEAM-01-marker');
    expect(marker.geometry).toEqual({ type: 'Point', coordinates: [-87.128, 41.541812] });
    expect(marker.properties.title).toBe('TEAM-01');
    expect(marker.properties.comments).toBe('Last Known Position (Alpha)');
    expect(marker.properties['marker-color']).toBe('#FF0000');
  });

  it('doubles a single fix so the track is a valid LineString', () => {
    const track = buildCaltopoTrack('TEAM-01', [[-87.1, 41.5]]);
    expect(track.id).toBe('TEAM-01-track');
    expect(track.geometry.coordinates).toEqual([
      [-87.1, 41.5],
      [-87.1, 41.5],
    ]);
    expect(track.properties.stroke).toBe('#FF0000');
  });

  it('form-encodes the feature under json', () => {
    const marker = buildCaltopoMarker('TEAM-01', {
      callsign: 'TEAM1',
      latitude: 41.5,
      longitude: -87.1,
    });
    expect(decodeBody(caltopoFormBody(marker))).toEqual(marker);
  });

  it('builds the map API URL, escaping the ids', () => {
    expect(caltopoFeatureUrl(SETTINGS, 'Marker', 'TEAM-01-marker')).toBe(
      'http://127.0.0.1:8080/api/v1/map/BQ4/Marker/TEAM-01-marker',
    );
    expect(caltopoFeatureUrl({ ...SETTINGS, host: '::1' }, 'Shape', 'a/b')).toBe(
      'http://[::1]:8080/api/v1/map/BQ4/Shape/a%2Fb',
    );
  });

  it.each([
    ['::1', 'http://[::1]:8080'],
    ['[::1]', 'http://[::1]:8080'],
    ['fe80::1', 'http://[fe80::1]:8080'],
    ['127.0.0.1', 'http://127.0.0.1:8080'],
    [' localhost ', 'http://localhost:8080'],
  ])('builds a valid URL for host %j', (host, origin) => {
    const url = caltopoFeatureUrl({ ...SETTINGS, host }, 'Marker', 'TEAM-01-marker');
    expect(url).toBe(`${origin}/api/v1/map/BQ4/Marker/TEAM-01-marker`);
    expect(() => new URL(url)).not.toThrow();
  });
});

describe('CaltopoDesktopSink', () => {
  it('does nothing until started', () => {
    const { fetch, calls } = recordingFetch();
    const sink = new CaltopoDesktopSink(fetch);
    expect(sink.send({ callsign: 'TEAM1', latitude: 41.5, longitude: -87.1 })).toBe(false);
    expect(calls).toHaveLength(0);
    expect(sink.running).toBe(false);
  });

  it('refuses to start without a usable map ID', () => {
    const sink = new CaltopoDesktopSink(recordingFetch().fetch);
    expect(() => {
      sink.start({ ...SETTINGS, mapId: '' });
    }).toThrow(/map ID/);
    expect(() => {
      sink.start({ ...SETTINGS, mapId: 'a/b' });
    }).toThrow(/map ID/);
  });

  it('posts the marker then the track, using the configured track class', async () => {
    const { fetch, calls } = recordingFetch();
    const sink = new CaltopoDesktopSink(fetch);
    sink.start(SETTINGS);
    sink.send({ callsign: 'TEAM1', latitude: 41.5, longitude: -87.1 });
    await sink.flush();

    expect(calls.map((c) => c.url)).toEqual([
      'http://127.0.0.1:8080/api/v1/map/BQ4/Marker/TEAM-01-marker',
      'http://127.0.0.1:8080/api/v1/map/BQ4/Shape/TEAM-01-track',
    ]);
    expect(sink.emittedCount).toBe(1);
    expect(sink.clientCount).toBe(1);

    sink.start({ ...SETTINGS, trackClass: 'Track' });
    sink.send({ callsign: 'TEAM1', latitude: 41.5, longitude: -87.1 });
    await sink.flush();
    expect(calls[3]?.url).toBe('http://127.0.0.1:8080/api/v1/map/BQ4/Track/TEAM-01-track');
  });

  it('extends one track per team, merging TEAM1 and TEAM-01', async () => {
    const { fetch, calls } = recordingFetch();
    const sink = new CaltopoDesktopSink(fetch);
    sink.start(SETTINGS);
    sink.send({ callsign: 'TEAM1', latitude: 41.5, longitude: -87.1 });
    await sink.flush();
    sink.send({ callsign: 'TEAM-01', latitude: 41.6, longitude: -87.2 });
    await sink.flush();

    const lastTrack = decodeBody(calls[3]?.body ?? '');
    expect(lastTrack.id).toBe('TEAM-01-track');
    expect(lastTrack.geometry.coordinates).toEqual([
      [-87.1, 41.5],
      [-87.2, 41.6],
    ]);
  });

  it('coalesces a burst of fixes into one post of the newest position', async () => {
    const { fetch, calls } = recordingFetch();
    const sink = new CaltopoDesktopSink(fetch);
    sink.start(SETTINGS);
    sink.send({ callsign: 'TEAM1', latitude: 41.5, longitude: -87.1 });
    sink.send({ callsign: 'TEAM1', latitude: 41.6, longitude: -87.2 });
    sink.send({ callsign: 'TEAM2', latitude: 41.7, longitude: -87.3 });
    await sink.flush();
    expect(calls.map((c) => decodeBody(c.body).id)).toEqual([
      'TEAM-01-marker',
      'TEAM-01-track',
      'TEAM-02-marker',
      'TEAM-02-track',
    ]);
    expect(decodeBody(calls[0]?.body ?? '').geometry.coordinates).toEqual([-87.2, 41.6]);
    expect(decodeBody(calls[1]?.body ?? '').geometry.coordinates).toHaveLength(2);
  });

  it('adds no track point for a fix at the same spot, but still posts the marker', async () => {
    const { fetch, calls } = recordingFetch();
    const sink = new CaltopoDesktopSink(fetch);
    sink.start(SETTINGS);
    sink.send({ callsign: 'TEAM1', latitude: 41.5, longitude: -87.1 });
    await sink.flush();
    // The same fix offered again, and a reading that only differs past the
    // six decimals CalTopo keeps.
    sink.send({ callsign: 'TEAM1', latitude: 41.5, longitude: -87.1 });
    await sink.flush();
    sink.send({ callsign: 'TEAM1', latitude: 41.5000001, longitude: -87.1 });
    await sink.flush();
    sink.send({ callsign: 'TEAM1', latitude: 41.6, longitude: -87.1 });
    await sink.flush();

    expect(calls.map((c) => decodeBody(c.body).id)).toEqual([
      'TEAM-01-marker',
      'TEAM-01-track',
      'TEAM-01-marker',
      'TEAM-01-track',
      'TEAM-01-marker',
      'TEAM-01-track',
      'TEAM-01-marker',
      'TEAM-01-track',
    ]);
    expect(sink.emittedCount).toBe(4);
    expect(decodeBody(calls[5]?.body ?? '').geometry.coordinates).toEqual([
      [-87.1, 41.5],
      [-87.1, 41.5],
    ]);
    expect(decodeBody(calls[7]?.body ?? '').geometry.coordinates).toEqual([
      [-87.1, 41.5],
      [-87.1, 41.6],
    ]);
  });

  it('keeps a return to an earlier spot on the track', async () => {
    const { fetch, calls } = recordingFetch();
    const sink = new CaltopoDesktopSink(fetch);
    sink.start(SETTINGS);
    for (const latitude of [41.5, 41.6, 41.5]) {
      sink.send({ callsign: 'TEAM1', latitude, longitude: -87.1 });
      await sink.flush();
    }
    expect(decodeBody(calls.at(-1)?.body ?? '').geometry.coordinates).toEqual([
      [-87.1, 41.5],
      [-87.1, 41.6],
      [-87.1, 41.5],
    ]);
  });

  it('caps the track history', async () => {
    const { fetch, calls } = recordingFetch();
    const sink = new CaltopoDesktopSink(fetch);
    sink.start(SETTINGS);
    for (let i = 0; i <= CALTOPO_MAX_TRACK_POINTS; i += 1) {
      sink.send({ callsign: 'TEAM1', latitude: 41 + i * 1e-5, longitude: -87 });
    }
    await sink.flush();
    const lastTrack = decodeBody(calls.at(-1)?.body ?? '');
    expect(lastTrack.geometry.coordinates).toHaveLength(CALTOPO_MAX_TRACK_POINTS);
  });

  it('reports an HTTP failure as an error and recovers on the next success', async () => {
    let status = 404;
    const fetch: CaltopoFetch = () => Promise.resolve({ ok: status === 200, status });
    const sink = new CaltopoDesktopSink(fetch);
    const errors: string[] = [];
    const changes = vi.fn();
    sink.on('error', (err: Error) => errors.push(err.message));
    sink.on('statusChanged', changes);
    sink.start(SETTINGS);

    sink.send({ callsign: 'TEAM1', latitude: 41.5, longitude: -87.1 });
    await sink.flush();
    expect(errors).toEqual(['CalTopo Desktop: Marker TEAM-01-marker rejected with HTTP 404']);
    expect(sink.error).toMatch(/HTTP 404/);
    expect(sink.clientCount).toBe(0);
    expect(sink.emittedCount).toBe(0);

    status = 200;
    sink.send({ callsign: 'TEAM1', latitude: 41.6, longitude: -87.2 });
    await sink.flush();
    expect(sink.error).toBeUndefined();
    expect(sink.clientCount).toBe(1);
    expect(changes).toHaveBeenCalledTimes(2);
  });

  it('counts the beacon when the marker lands but the track is rejected', async () => {
    const urls: string[] = [];
    const fetch: CaltopoFetch = (url) => {
      urls.push(url);
      const status = url.includes('/Shape/') ? 400 : 200;
      return Promise.resolve({ ok: status === 200, status });
    };
    const sink = new CaltopoDesktopSink(fetch);
    const errors: string[] = [];
    const changes = vi.fn();
    sink.on('error', (err: Error) => errors.push(err.message));
    sink.on('statusChanged', changes);
    sink.start(SETTINGS);

    sink.send({ callsign: 'TEAM1', latitude: 41.5, longitude: -87.1 });
    await sink.flush();
    expect(urls).toHaveLength(2);
    // "1 sent, Shape rejected", not "0 sent, unreachable".
    expect(sink.emittedCount).toBe(1);
    expect(sink.clientCount).toBe(1);
    expect(sink.error).toBe('Shape TEAM-01-track rejected with HTTP 400');
    expect(errors).toEqual(['CalTopo Desktop: Shape TEAM-01-track rejected with HTTP 400']);
    expect(changes).toHaveBeenCalledOnce();

    // A full success counts once per beacon, not once per request.
    sink.start({ ...SETTINGS, trackClass: 'Track' });
    sink.send({ callsign: 'TEAM1', latitude: 41.6, longitude: -87.2 });
    await sink.flush();
    expect(sink.emittedCount).toBe(2);
    expect(sink.error).toBeUndefined();
  });

  it('pushes status when the sent count moves, so the card stays current', async () => {
    const { fetch } = recordingFetch();
    const sink = new CaltopoDesktopSink(fetch);
    const changes = vi.fn();
    sink.on('statusChanged', changes);
    sink.start(SETTINGS);
    for (const latitude of [41.5, 41.6, 41.7]) {
      sink.send({ callsign: 'TEAM1', latitude, longitude: -87.1 });
      await sink.flush();
    }
    expect(sink.emittedCount).toBe(3);
    expect(changes).toHaveBeenCalledTimes(3);
  });

  it('reports a connection failure without throwing', async () => {
    const fetch: CaltopoFetch = () => Promise.reject(new Error('connect ECONNREFUSED'));
    const sink = new CaltopoDesktopSink(fetch);
    const onError = vi.fn();
    sink.on('error', onError);
    sink.start(SETTINGS);
    expect(sink.send({ callsign: 'TEAM1', latitude: 41.5, longitude: -87.1 })).toBe(true);
    await sink.flush();
    expect(onError).toHaveBeenCalledOnce();
    expect(sink.error).toBe('connect ECONNREFUSED');
  });

  it('shows the cause behind a bare "fetch failed"', async () => {
    const refused = Object.assign(new Error('connect ECONNREFUSED 127.0.0.1:8080'), {
      code: 'ECONNREFUSED',
    });
    const fetch: CaltopoFetch = () =>
      Promise.reject(new TypeError('fetch failed', { cause: refused }));
    const sink = new CaltopoDesktopSink(fetch);
    const onError = vi.fn();
    sink.on('error', onError);
    sink.start(SETTINGS);
    sink.send({ callsign: 'TEAM1', latitude: 41.5, longitude: -87.1 });
    await sink.flush();
    expect(sink.error).toBe('fetch failed: connect ECONNREFUSED 127.0.0.1:8080');
    expect(onError).toHaveBeenCalledWith(
      new Error('CalTopo Desktop: fetch failed: connect ECONNREFUSED 127.0.0.1:8080'),
    );
  });

  /** A fetch whose first request hangs until `release()`; later ones answer 200. */
  function stallingFetch(): { fetch: CaltopoFetch; urls: string[]; release: () => void } {
    const urls: string[] = [];
    let release: () => void = () => {};
    const first = new Promise<void>((resolve) => {
      release = resolve;
    });
    const fetch: CaltopoFetch = async (url) => {
      urls.push(url);
      if (urls.length === 1) await first;
      return { ok: true, status: 200 };
    };
    return {
      fetch,
      urls,
      release: () => {
        release();
      },
    };
  }

  it.each([
    [
      'stopped',
      (sink: CaltopoDesktopSink) => {
        sink.stop();
      },
    ],
    [
      'restarted',
      (sink: CaltopoDesktopSink) => {
        sink.start(SETTINGS);
      },
    ],
  ])('reports a queued fix as dropped when the output is %s', async (label, interrupt) => {
    const { fetch, urls, release } = stallingFetch();
    const sink = new CaltopoDesktopSink(fetch);
    const logs: string[] = [];
    sink.on('log', (message: string) => logs.push(message));
    sink.start(SETTINGS);
    const inFlight = vi.fn();
    const queued = vi.fn();
    const coalesced = vi.fn();

    sink.send({ callsign: 'TEAM1', latitude: 41.5, longitude: -87.1 }, inFlight);
    await Promise.resolve(); // let TEAM1's post start
    sink.send({ callsign: 'TEAM2', latitude: 41.6, longitude: -87.2 }, queued);
    sink.send({ callsign: 'TEAM2', latitude: 41.7, longitude: -87.3 }, coalesced);
    interrupt(sink);

    // TEAM2 never left the machine: every send that fed it is told so, once.
    expect(queued).toHaveBeenCalledOnce();
    expect(coalesced).toHaveBeenCalledOnce();
    expect(logs).toContain(`CalTopo Desktop ${label}; dropped queued position for TEAM-02`);

    release();
    await sink.flush();
    // TEAM1 was already on the wire, so it is not reported as dropped.
    expect(inFlight).not.toHaveBeenCalled();
    expect(urls.some((url) => url.includes('TEAM-02'))).toBe(false);
  });

  it('never reports a posted fix as dropped', async () => {
    const { fetch } = recordingFetch();
    const sink = new CaltopoDesktopSink(fetch);
    sink.start(SETTINGS);
    const dropped = vi.fn();
    sink.send({ callsign: 'TEAM1', latitude: 41.5, longitude: -87.1 }, dropped);
    await sink.flush();
    sink.stop();
    sink.start(SETTINGS);
    expect(dropped).not.toHaveBeenCalled();
  });

  it('stops posting after stop()', async () => {
    const { fetch, calls } = recordingFetch();
    const sink = new CaltopoDesktopSink(fetch);
    sink.start(SETTINGS);
    sink.stop();
    expect(sink.send({ callsign: 'TEAM1', latitude: 41.5, longitude: -87.1 })).toBe(false);
    await sink.flush();
    expect(calls).toHaveLength(0);
    expect(sink.running).toBe(false);
  });
});

describe('caltopoErrorMessage', () => {
  it('appends the cause to fetch failed', () => {
    const err = new TypeError('fetch failed', {
      cause: new Error('getaddrinfo ENOTFOUND caltopo.local'),
    });
    expect(caltopoErrorMessage(err)).toBe('fetch failed: getaddrinfo ENOTFOUND caltopo.local');
  });

  it('lists each address when every connect attempt was refused', () => {
    const v6 = Object.assign(new Error('connect ECONNREFUSED ::1:8080'), { code: 'ECONNREFUSED' });
    const v4 = Object.assign(new Error('connect ECONNREFUSED 127.0.0.1:8080'), {
      code: 'ECONNREFUSED',
    });
    const err = new TypeError('fetch failed', { cause: new AggregateError([v6, v4], '') });
    expect(caltopoErrorMessage(err)).toBe(
      'fetch failed: connect ECONNREFUSED ::1:8080, connect ECONNREFUSED 127.0.0.1:8080',
    );
  });

  it('falls back to the cause code when the cause has no message', () => {
    const cause = Object.assign(new Error(''), { code: 'ECONNRESET' });
    expect(caltopoErrorMessage(new TypeError('fetch failed', { cause }))).toBe(
      'fetch failed: ECONNRESET',
    );
  });

  it('says a timed-out request got no answer', () => {
    const err = new DOMException('The operation was aborted due to timeout', 'TimeoutError');
    expect(caltopoErrorMessage(err)).toBe('no answer within 5 s');
  });

  it('leaves an error without a cause alone', () => {
    expect(caltopoErrorMessage(new Error('Marker TEAM-01-marker rejected with HTTP 404'))).toBe(
      'Marker TEAM-01-marker rejected with HTTP 404',
    );
    expect(caltopoErrorMessage('boom')).toBe('boom');
  });
});

describe('CaltopoDesktopSink against a local HTTP server', () => {
  let server: http.Server | undefined;

  afterEach(async () => {
    const s = server;
    server = undefined;
    if (s) {
      await new Promise<void>((resolve) => {
        s.close(() => {
          resolve();
        });
      });
    }
  });

  it('sends form-encoded POSTs that a CalTopo-style server can read', async () => {
    const received: { method?: string; url?: string; type?: string; body: string }[] = [];
    server = http.createServer((req, res) => {
      let body = '';
      req.setEncoding('utf8');
      req.on('data', (chunk: string) => {
        body += chunk;
      });
      req.on('end', () => {
        received.push({
          method: req.method,
          url: req.url,
          type: req.headers['content-type'],
          body,
        });
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end('{"status":"ok"}');
      });
    });
    const s = server;
    await new Promise<void>((resolve) => s.listen(0, '127.0.0.1', resolve));
    const { port } = s.address() as AddressInfo;

    // Default fetch: the same path the packaged app uses.
    const sink = new CaltopoDesktopSink();
    sink.start({ ...SETTINGS, port });
    sink.send({ callsign: 'TEAM2', latitude: 41.5418, longitude: -87.128, team: 'Bravo' });
    await sink.flush();

    expect(sink.error).toBeUndefined();
    expect(received.map((r) => [r.method, r.url])).toEqual([
      ['POST', '/api/v1/map/BQ4/Marker/TEAM-02-marker'],
      ['POST', '/api/v1/map/BQ4/Shape/TEAM-02-track'],
    ]);
    expect(received[0]?.type).toBe('application/x-www-form-urlencoded');
    const marker = decodeBody(received[0]?.body ?? '');
    expect(marker.geometry.coordinates).toEqual([-87.128, 41.5418]);
  });

  it('names connection refused when CalTopo Desktop is not listening', async () => {
    // Take a free port, then close it so nothing answers there.
    const probe = http.createServer();
    await new Promise<void>((resolve) => probe.listen(0, '127.0.0.1', resolve));
    const { port } = probe.address() as AddressInfo;
    await new Promise<void>((resolve) => {
      probe.close(() => {
        resolve();
      });
    });

    // Default fetch: the same path the packaged app uses.
    const sink = new CaltopoDesktopSink();
    sink.on('error', () => {});
    sink.start({ ...SETTINGS, port });
    sink.send({ callsign: 'TEAM2', latitude: 41.5418, longitude: -87.128 });
    await sink.flush();

    expect(sink.error).toBe(`fetch failed: connect ECONNREFUSED 127.0.0.1:${port}`);
    expect(sink.clientCount).toBe(0);
  });
});
