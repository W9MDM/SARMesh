export interface TAKSettings {
  enabled: boolean;
  port: number;
  serverName: string;
  requireClientCert: boolean;
  autoStart: boolean;
  /**
   * Minutes a node stays on TAK maps after it was last heard. Optional so
   * settings saved before this field existed still load; missing means
   * TAK_STALE_MINUTES_DEFAULT.
   */
  staleMinutes?: number;
}

/** Default stale window: 12 hours, so units parked in staging stay on the map. */
export const TAK_STALE_MINUTES_DEFAULT = 720;
export const TAK_STALE_MINUTES_MIN = 10;
export const TAK_STALE_MINUTES_MAX = 1440;

/** True when `value` is a whole number of minutes within the allowed range. */
export function isValidTakStaleMinutes(value: unknown): value is number {
  return (
    typeof value === 'number' &&
    Number.isInteger(value) &&
    value >= TAK_STALE_MINUTES_MIN &&
    value <= TAK_STALE_MINUTES_MAX
  );
}

/** The stale window to use: the saved value when valid, else the default. */
export function resolveTakStaleMinutes(value: unknown): number {
  return isValidTakStaleMinutes(value) ? value : TAK_STALE_MINUTES_DEFAULT;
}

export interface TAKServerStatus {
  running: boolean;
  port: number;
  clientCount: number;
  error?: string;
}

export interface TAKClientInfo {
  id: string;
  address: string;
  callsign?: string;
  connectedAt: number;
}
