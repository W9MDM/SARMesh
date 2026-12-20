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
  /**
   * When true, only units on the APRS tracker list (and enabled there) are
   * sent to TAK clients; every other RF or MQTT node is kept off the map.
   * Optional so older settings still load; missing means
   * TAK_ONLY_LISTED_UNITS_DEFAULT.
   */
  onlyListedUnits?: boolean;
}

/** Default: send only listed units, so public MQTT nodes stay off TAK maps. */
export const TAK_ONLY_LISTED_UNITS_DEFAULT = true;

/** The listed-units setting to use: the saved value when set, else the default. */
export function resolveTakOnlyListedUnits(value: unknown): boolean {
  return typeof value === 'boolean' ? value : TAK_ONLY_LISTED_UNITS_DEFAULT;
}

/**
 * ATAK's 14 standard team colors, the names a CoT `<__group name>` takes.
 * Source: Meshtastic TAK integration docs ("one of the 14 standard TAK team
 * colors") and the ATAK palette in Meshtastic's TAKPacket SDK.
 */
export const TAK_TEAM_COLORS = [
  'White',
  'Yellow',
  'Orange',
  'Magenta',
  'Red',
  'Maroon',
  'Purple',
  'Dark Blue',
  'Blue',
  'Cyan',
  'Teal',
  'Green',
  'Dark Green',
  'Brown',
] as const;
export type TakTeamColor = (typeof TAK_TEAM_COLORS)[number];
export const TAK_TEAM_COLOR_DEFAULT: TakTeamColor = 'Cyan';

/** ATAK team roles, the values a CoT `<__group role>` takes. */
export const TAK_TEAM_ROLES = [
  'Team Member',
  'Team Lead',
  'HQ',
  'Sniper',
  'Medic',
  'Forward Observer',
  'RTO',
  'K9',
] as const;
export type TakTeamRole = (typeof TAK_TEAM_ROLES)[number];
export const TAK_TEAM_ROLE_DEFAULT: TakTeamRole = 'Team Member';

export function isTakTeamColor(value: unknown): value is TakTeamColor {
  return typeof value === 'string' && (TAK_TEAM_COLORS as readonly string[]).includes(value);
}

export function isTakTeamRole(value: unknown): value is TakTeamRole {
  return typeof value === 'string' && (TAK_TEAM_ROLES as readonly string[]).includes(value);
}

/**
 * CoT type sent for every unit: a friendly ground team member, the type TAK
 * users send for themselves. With a team (`<__group>`), ATAK draws it as the
 * team-colored role icon (ATAK-CIV Icon2525cIconAdapter.adapt2525cMarkerIcon).
 */
export const TAK_TEAM_MEMBER_COT_TYPE = 'a-f-G-U-C';

/**
 * Contact endpoint for a unit reached through this server. ATAK lists a unit
 * in Contacts only when its `<contact>` has an endpoint
 * (ATAK-CIV ContactListDetailHandler.toMarkerMetadata); this is ATAK's value
 * for contacts relayed by a TAK server (ContactUtil.TAK_SERVER_CONNECTION_STRING).
 */
export const TAK_SERVER_CONTACT_ENDPOINT = '*:-1:stcp';

/** A unit on the tracker list, as it appears on TAK maps and in Contacts. */
export interface TakListedUnit {
  /** The callsign from the tracker list. */
  callsign: string;
  color: TakTeamColor;
  role: TakTeamRole;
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

/**
 * A chat a TAK client sent to a listed unit, handed to the app window to send
 * over Meshtastic as a direct message to that unit's node.
 */
export interface TakChatToMesh {
  /** Matches the TakChatResult the window sends back. */
  requestId: string;
  /** The unit's Meshtastic node number. */
  nodeId: number;
  /** The TAK user's callsign, put in front of the text on the mesh. */
  senderCallsign: string;
  text: string;
}

/** How a TakChatToMesh send ended. */
export interface TakChatResult {
  requestId: string;
  /** True when every part was acked on the link that carried it. */
  ok: boolean;
  /** Why it was not sent or not delivered. */
  error?: string;
}

/** A Meshtastic text message offered to TAK as a possible reply from a unit. */
export interface TakMeshDirectMessage {
  senderId: number;
  /** The node it was addressed to; a direct message to this app's own node is a reply. */
  to: number;
  text: string;
  /** When it was received, in ms. */
  timestamp: number;
}
