/**
 * CalTopo Desktop output: posts roster positions straight into a map open in
 * CalTopo Desktop through its local HTTP API.
 *
 * CalTopo Desktop's built-in APRS input reads a TNC on a serial port; it does
 * not connect to an APRS-IS server. So rather than asking the operator to wire
 * up a TNC, this writes one marker (last known position) and one line (the
 * breadcrumb track) per callsign:
 *
 *   POST http://{host}:{port}/api/v1/map/{mapId}/Marker/{CALL}-marker
 *   POST http://{host}:{port}/api/v1/map/{mapId}/{Shape|Track}/{CALL}-track
 *
 * Each body is form-encoded with the GeoJSON feature under `json`. Posting the
 * same id again updates the feature in place.
 *
 * Failure handling: a failed post is logged, surfaced as the sink's `error`,
 * and the sink is marked unreachable unless the marker landed; the track
 * history is kept, so the next successful post redraws the full line. Nothing
 * is retried in the background.
 *
 * A beacon counts as sent once its marker lands. If CalTopo then rejects the
 * track line, the count and reachability stand and only the error is shown, so
 * the card reads "1 sent, Shape ... rejected" rather than "0 sent, unreachable".
 *
 * A fix at the same spot as the track's last point refreshes the marker but
 * adds no point, so a radio left in one place does not fill its track with
 * copies of one position.
 */
import { EventEmitter } from 'node:events';

import type { AprsCaltopoSettings } from '../../shared/aprs-types';
import { isCaltopoMapId } from '../../shared/aprs-types';

/** Points kept per track, so a radio left on for days cannot grow unbounded. */
export const CALTOPO_MAX_TRACK_POINTS = 5000;
const REQUEST_TIMEOUT_MS = 5_000;
/** CalTopo stores coordinates; six decimals is ~0.1 m, plenty for a team. */
const COORD_DECIMALS = 6;

/** Team colours by team number, so TEAM-01 is always red and TEAM-02 blue. */
const TEAM_PALETTE = [
  '#FF0000',
  '#0000FF',
  '#00AA00',
  '#FF8800',
  '#8800CC',
  '#00AAAA',
  '#CC0066',
  '#666600',
  '#0066FF',
  '#996633',
  '#FF00FF',
  '#000000',
] as const;
const TEAM_SYMBOLS = ['circle', 'square', 'triangle'] as const;
const OTHER_COLOR = '#00FF00';
const OTHER_SYMBOL = 'triangle';
const TEAM_RE = /^TEAM-?(\d{1,2})$/;

export interface CaltopoPosition {
  /** Sanitized APRS callsign; becomes the feature title and id. */
  callsign: string;
  latitude: number;
  longitude: number;
  /** Team / assignment label from the roster, shown in the marker comments. */
  team?: string;
}

export interface CaltopoFeature {
  type: 'Feature';
  id: string;
  properties: Record<string, string | number>;
  geometry:
    | { type: 'Point'; coordinates: [number, number] }
    | { type: 'LineString'; coordinates: [number, number][] };
}

export interface CaltopoFetchInit {
  method: 'POST';
  headers: Record<string, string>;
  body: string;
  signal: AbortSignal;
}

/** The slice of `fetch` the sink uses; injectable for tests. */
export type CaltopoFetch = (
  url: string,
  init: CaltopoFetchInit,
) => Promise<{ ok: boolean; status: number }>;

/**
 * Stable feature name for a callsign. `TEAM1` and `TEAM-01` collapse to one
 * name so a roster edit does not split a team's track in two.
 */
export function caltopoFeatureName(callsign: string): string {
  const match = TEAM_RE.exec(callsign);
  if (!match?.[1]) return callsign;
  return `TEAM-${match[1].padStart(2, '0')}`;
}

/** Marker colour and symbol: by team number for TEAM-nn, otherwise green. */
export function caltopoStyle(name: string): { color: string; symbol: string } {
  const match = TEAM_RE.exec(name);
  if (!match?.[1]) return { color: OTHER_COLOR, symbol: OTHER_SYMBOL };
  const n = Number.parseInt(match[1], 10);
  const colorIndex = (((n - 1) % TEAM_PALETTE.length) + TEAM_PALETTE.length) % TEAM_PALETTE.length;
  const symbolIndex = (((n - 1) % TEAM_SYMBOLS.length) + TEAM_SYMBOLS.length) % TEAM_SYMBOLS.length;
  return { color: TEAM_PALETTE[colorIndex], symbol: TEAM_SYMBOLS[symbolIndex] };
}

function roundCoord(value: number): number {
  return Number(value.toFixed(COORD_DECIMALS));
}

export function buildCaltopoMarker(
  name: string,
  position: CaltopoPosition,
): CaltopoFeature & { geometry: { type: 'Point' } } {
  const { color, symbol } = caltopoStyle(name);
  const team = position.team?.trim();
  return {
    type: 'Feature',
    id: `${name}-marker`,
    properties: {
      title: name,
      comments: team ? `Last Known Position (${team})` : 'Last Known Position',
      marker_id: name,
      'marker-color': color,
      'marker-symbol': symbol,
      'marker-size': 'medium',
    },
    geometry: {
      type: 'Point',
      coordinates: [roundCoord(position.longitude), roundCoord(position.latitude)],
    },
  };
}

export function buildCaltopoTrack(
  name: string,
  points: readonly [number, number][],
): CaltopoFeature & { geometry: { type: 'LineString' } } {
  const { color } = caltopoStyle(name);
  // A LineString needs two points; a first fix draws as a zero-length line.
  const coordinates: [number, number][] =
    points.length === 1 && points[0] ? [points[0], points[0]] : [...points];
  return {
    type: 'Feature',
    id: `${name}-track`,
    properties: {
      title: `${name} Track`,
      label: name,
      stroke: color,
      'stroke-width': 3,
    },
    geometry: { type: 'LineString', coordinates },
  };
}

/** CalTopo's local API takes `application/x-www-form-urlencoded` `json=<feature>`. */
export function caltopoFormBody(feature: CaltopoFeature): string {
  return new URLSearchParams({ json: JSON.stringify(feature) }).toString();
}

export function caltopoFeatureUrl(
  settings: Pick<AprsCaltopoSettings, 'host' | 'port' | 'mapId'>,
  featureClass: string,
  featureId: string,
): string {
  // An IPv6 literal needs brackets in a URL. Strip any the operator pasted
  // first, so `::1` and `[::1]` both give `http://[::1]:port`.
  const raw = settings.host.trim();
  const bare = raw.startsWith('[') && raw.endsWith(']') ? raw.slice(1, -1) : raw;
  const host = bare.includes(':') ? `[${bare}]` : bare;
  return (
    `http://${host}:${settings.port}/api/v1/map/${encodeURIComponent(settings.mapId)}` +
    `/${featureClass}/${encodeURIComponent(featureId)}`
  );
}

const defaultFetch: CaltopoFetch = (url, init) => fetch(url, init);

/** Text for an error's cause: its message, its code, or its inner errors. */
function causeText(cause: unknown): string | undefined {
  // Node's connect with several addresses (localhost is ::1 and 127.0.0.1)
  // fails with an AggregateError whose own message is empty.
  if (cause instanceof AggregateError) {
    const parts = cause.errors.map(causeText).filter((part): part is string => Boolean(part));
    if (parts.length > 0) return [...new Set(parts)].join(', ');
  }
  if (cause instanceof Error) {
    if (cause.message) return cause.message;
    if ('code' in cause && typeof cause.code === 'string') return cause.code;
  }
  return undefined;
}

/**
 * What to show for a failed post. `fetch` rejects with a bare "fetch failed"
 * and keeps the reason (connection refused, host not found) in `cause`, so the
 * cause is appended. A request that ran out of time says so.
 */
export function caltopoErrorMessage(err: unknown): string {
  if (err instanceof Error && err.name === 'TimeoutError') {
    return `no answer within ${REQUEST_TIMEOUT_MS / 1000} s`;
  }
  if (!(err instanceof Error)) return String(err);
  const cause = causeText(err.cause);
  if (cause && !err.message.includes(cause)) {
    return err.message ? `${err.message}: ${cause}` : cause;
  }
  return err.message;
}

/** A queued marker and who to tell if it is discarded before it is posted. */
interface PendingPost {
  marker: CaltopoFeature;
  onDropped: (() => void)[];
}

export class CaltopoDesktopSink extends EventEmitter {
  private settings: AprsCaltopoSettings | null = null;
  /** feature name -> [lon, lat] breadcrumb, oldest first. */
  private readonly tracks = new Map<string, [number, number][]>();
  /**
   * Newest unsent marker per feature name. A burst of fixes while a post is in
   * flight coalesces to one post of the latest position and full track.
   */
  private readonly pending = new Map<string, PendingPost>();
  /** Serializes posts so a slow request cannot land after a newer one. */
  private chain: Promise<void> = Promise.resolve();
  private emitted = 0;
  private reachable = false;
  private lastError: string | undefined;

  constructor(private readonly fetchImpl: CaltopoFetch = defaultFetch) {
    super();
  }

  get running(): boolean {
    return this.settings !== null;
  }

  /**
   * 1 once CalTopo Desktop has accepted a post, 0 before that or after a post
   * it did not accept at all. A rejected track after an accepted marker keeps 1.
   */
  get clientCount(): number {
    return this.running && this.reachable ? 1 : 0;
  }

  get emittedCount(): number {
    return this.emitted;
  }

  get error(): string | undefined {
    return this.lastError;
  }

  start(settings: AprsCaltopoSettings): void {
    if (!isCaltopoMapId(settings.mapId.trim())) {
      throw new Error(
        'CalTopo Desktop needs the map ID from the map URL (letters, digits, - or _).',
      );
    }
    this.dropPending('restarted');
    this.settings = { ...settings, mapId: settings.mapId.trim() };
    this.tracks.clear();
    this.reachable = false;
    this.lastError = undefined;
    this.emit('log', `CalTopo Desktop output to map ${this.settings.mapId}`);
  }

  /** Stops posting. Features already on the map are left for the operator. */
  stop(): void {
    this.settings = null;
    this.dropPending('stopped');
    this.reachable = false;
  }

  /**
   * Queue a position for CalTopo. Returns false when the output is off. The
   * HTTP result arrives later through status and the `error` event.
   *
   * `onDropped` runs if this fix is discarded before it is posted (the output
   * was stopped or restarted while it waited), so the caller can stop claiming
   * it went to CalTopo. A fix coalesced into a newer post is not dropped: its
   * point is on the track that is posted.
   */
  send(position: CaltopoPosition, onDropped?: () => void): boolean {
    const settings = this.settings;
    if (!settings) return false;

    const name = caltopoFeatureName(position.callsign);
    const marker = buildCaltopoMarker(name, position);
    const track = this.tracks.get(name) ?? [];
    const point = marker.geometry.coordinates;
    const lastPoint = track.at(-1);
    if (lastPoint?.[0] !== point[0] || lastPoint[1] !== point[1]) {
      track.push(point);
      if (track.length > CALTOPO_MAX_TRACK_POINTS) track.shift();
    }
    this.tracks.set(name, track);

    const queued = this.pending.get(name);
    if (queued) {
      queued.marker = marker;
      if (onDropped) queued.onDropped.push(onDropped);
    } else {
      this.pending.set(name, { marker, onDropped: onDropped ? [onDropped] : [] });
      this.chain = this.chain.then(() => this.postLatest(settings, name));
    }
    return true;
  }

  /** Discard every queued fix and tell each sender it never left the machine. */
  private dropPending(reason: 'stopped' | 'restarted'): void {
    if (this.pending.size === 0) return;
    const names = [...this.pending.keys()];
    const callbacks = [...this.pending.values()].flatMap((post) => post.onDropped);
    this.pending.clear();
    this.emit('log', `CalTopo Desktop ${reason}; dropped queued position for ${names.join(', ')}`);
    for (const callback of callbacks) callback();
  }

  /** Resolves once every queued post has settled. */
  flush(): Promise<void> {
    return this.chain;
  }

  private async postLatest(settings: AprsCaltopoSettings, name: string): Promise<void> {
    const queued = this.pending.get(name);
    this.pending.delete(name);
    // Already dropped by stop() or start(), which cleared the queue.
    if (!queued) return;
    // Settings replaced without going through start() or stop(): drop it too.
    if (this.settings !== settings) {
      for (const callback of queued.onDropped) callback();
      return;
    }
    const { marker } = queued;
    const line = buildCaltopoTrack(name, this.tracks.get(name) ?? []);

    const wasReachable = this.reachable;
    const hadError = this.lastError;
    const hadEmitted = this.emitted;
    let markerLanded = false;
    try {
      await this.request(settings, 'Marker', marker);
      // The marker is the position; count the beacon as soon as it lands.
      markerLanded = true;
      this.emitted += 1;
      await this.request(settings, settings.trackClass, line);
      this.reachable = true;
      this.lastError = undefined;
    } catch (err) {
      // catch-no-log-ok: re-emitted as 'error', which the bridge logs
      const message = caltopoErrorMessage(err);
      // A rejected track after an accepted marker still means CalTopo answered.
      this.reachable = markerLanded;
      this.lastError = message;
      this.emit('error', new Error(`CalTopo Desktop: ${message}`));
    }
    if (
      wasReachable !== this.reachable ||
      hadError !== this.lastError ||
      hadEmitted !== this.emitted
    ) {
      this.emit('statusChanged');
    }
  }

  private async request(
    settings: AprsCaltopoSettings,
    featureClass: string,
    feature: CaltopoFeature,
  ): Promise<void> {
    const url = caltopoFeatureUrl(settings, featureClass, feature.id);
    const response = await this.fetchImpl(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: caltopoFormBody(feature),
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
    if (!response.ok) {
      throw new Error(`${featureClass} ${feature.id} rejected with HTTP ${response.status}`);
    }
  }
}
