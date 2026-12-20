import type { MeshNode } from '../../renderer/lib/types';
import { normalizeLastHeardToUnixSec } from '../../shared/lastHeardUnits';
import {
  TAK_STALE_MINUTES_DEFAULT,
  TAK_TEAM_COLOR_DEFAULT,
  TAK_TEAM_ROLE_DEFAULT,
  type TakUnitStyle,
} from '../../shared/tak-types';
import { escapeXml } from '../../shared/xmlEscape';

const MS_PER_MINUTE = 60 * 1000;

export interface CotOptions {
  /** How long a node stays on TAK maps after it was last heard. */
  staleMs?: number;
  /** Current time in ms; injectable for tests. */
  now?: number;
  /** Marker type, team color and role; defaults to a Cyan team member. */
  style?: TakUnitStyle;
}

/** How a unit is drawn when it has no style of its own. */
export const DEFAULT_TAK_UNIT_STYLE: TakUnitStyle = {
  cotType: 'a-f-G-U-C',
  color: TAK_TEAM_COLOR_DEFAULT,
  role: TAK_TEAM_ROLE_DEFAULT,
};

/**
 * When the node was last heard, in ms. Falls back to `now` when last_heard is
 * missing or in the future (clock skew), so a node is never stale on arrival.
 */
function lastHeardMs(node: MeshNode, now: number): number {
  const sec = normalizeLastHeardToUnixSec(node.last_heard);
  if (sec <= 0) return now;
  return Math.min(sec * 1000, now);
}

/**
 * Builds a CoT event for a node. The stale time counts from when the node was
 * last heard, not from when this event is sent, so a parked unit that keeps
 * reporting stays on the map. Returns null when the node has no position or
 * its stale time has already passed.
 */
export function meshNodeToCot(node: MeshNode, options: CotOptions = {}): string | null {
  if (node.latitude == null || node.longitude == null) return null;

  const now = options.now ?? Date.now();
  const staleMs = options.staleMs ?? TAK_STALE_MINUTES_DEFAULT * MS_PER_MINUTE;
  const staleAt = lastHeardMs(node, now) + staleMs;
  if (staleAt <= now) return null;

  const time = new Date(now).toISOString();
  const stale = new Date(staleAt).toISOString();
  const hae = node.altitude ?? 0;
  const uid = `MESH-${node.node_id}`;
  const callsign = escapeXml(node.short_name || String(node.node_id));
  const remarks = escapeXml(node.long_name || '');
  const battery = node.battery ?? 0;
  const style = options.style ?? DEFAULT_TAK_UNIT_STYLE;
  const type = escapeXml(style.cotType);
  const color = escapeXml(style.color);
  const role = escapeXml(style.role);

  return (
    `<?xml version="1.0" encoding="UTF-8"?>` +
    `<event version="2.0" uid="${uid}" type="${type}"` +
    ` time="${time}" start="${time}" stale="${stale}" how="m-g">` +
    `<point lat="${node.latitude}" lon="${node.longitude}"` +
    ` hae="${hae}" ce="9999999" le="9999999"/>` +
    `<detail>` +
    `<contact callsign="${callsign}"/>` +
    `<__group name="${color}" role="${role}"/>` +
    `<status battery="${battery}"/>` +
    `<remarks>${remarks}</remarks>` +
    `</detail>` +
    `</event>`
  );
}
