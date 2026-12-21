import type { MeshNode } from '../../renderer/lib/types';
import { normalizeLastHeardToUnixSec } from '../../shared/lastHeardUnits';
import {
  TAK_SERVER_CONTACT_ENDPOINT,
  TAK_STALE_MINUTES_DEFAULT,
  TAK_TEAM_COLOR_DEFAULT,
  TAK_TEAM_MEMBER_COT_TYPE,
  TAK_TEAM_ROLE_DEFAULT,
  type TakListedUnit,
} from '../../shared/tak-types';
import { MS_PER_MINUTE } from '../../shared/timeConstants';
import { escapeXml } from '../../shared/xmlEscape';

export interface CotOptions {
  /** How long a node stays on TAK maps after it was last heard. */
  staleMs?: number;
  /** Current time in ms; injectable for tests. */
  now?: number;
  /**
   * The node's entry on the tracker list. A listed unit is sent under its
   * list callsign, with its team color and role, and with a contact endpoint
   * so TAK clients list it in Contacts. Without one, the node is sent under
   * its radio short name as a Cyan team member, on the map only.
   */
  unit?: TakListedUnit;
  /**
   * False keeps a listed unit out of TAK Contacts (no contact endpoint) while
   * it stays on the map under its list callsign: used for SARMesh's own radio,
   * which cannot be chatted with.
   */
  inContacts?: boolean;
}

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
  const unit = options.unit;
  const callsign = escapeXml(unit?.callsign || node.short_name || String(node.node_id));
  const remarks = escapeXml(node.long_name || '');
  const battery = node.battery ?? 0;
  const color = escapeXml(unit?.color ?? TAK_TEAM_COLOR_DEFAULT);
  const role = escapeXml(unit?.role ?? TAK_TEAM_ROLE_DEFAULT);
  const endpoint =
    unit && options.inContacts !== false ? ` endpoint="${TAK_SERVER_CONTACT_ENDPOINT}"` : '';

  return (
    `<?xml version="1.0" encoding="UTF-8"?>` +
    `<event version="2.0" uid="${uid}" type="${TAK_TEAM_MEMBER_COT_TYPE}"` +
    ` time="${time}" start="${time}" stale="${stale}" how="m-g">` +
    `<point lat="${node.latitude}" lon="${node.longitude}"` +
    ` hae="${hae}" ce="9999999" le="9999999"/>` +
    `<detail>` +
    `<contact callsign="${callsign}"${endpoint}/>` +
    `<__group name="${color}" role="${role}"/>` +
    `<status battery="${battery}"/>` +
    `<remarks>${remarks}</remarks>` +
    `</detail>` +
    `</event>`
  );
}
