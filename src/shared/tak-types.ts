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
  /**
   * Meshtastic channel a TAK user's chat to one unit goes out on, as a direct
   * message. Null or missing: no channel chosen, and such chats are not sent.
   */
  chatDmChannel?: TakChatChannel | null;
  /**
   * Meshtastic channel a TAK user's All Chat Rooms chat goes out on, as a
   * public broadcast on that channel. Null or missing: not sent.
   */
  chatGroupChannel?: TakChatChannel | null;
}

/**
 * A Meshtastic channel chosen for TAK chats. The name is kept with the index
 * so a chat is refused, not sent on the wrong channel, when the radio's
 * channels are later reordered or renamed.
 */
export interface TakChatChannel {
  index: number;
  name: string;
}

/** Highest Meshtastic channel index (a radio has channels 0-7). */
export const TAK_CHAT_CHANNEL_MAX_INDEX = 7;
const TAK_CHAT_CHANNEL_MAX_NAME_CHARS = 64;

/**
 * A valid TakChatChannel copied from `value`, or null when `value` is null,
 * missing or invalid (index outside 0-7, or a name that is not a string).
 */
export function parseTakChatChannel(value: unknown): TakChatChannel | null {
  if (!value || typeof value !== 'object') return null;
  const v = value as Record<string, unknown>;
  const index = v.index;
  if (
    typeof index !== 'number' ||
    !Number.isInteger(index) ||
    index < 0 ||
    index > TAK_CHAT_CHANNEL_MAX_INDEX
  ) {
    return null;
  }
  if (typeof v.name !== 'string' || v.name.length > TAK_CHAT_CHANNEL_MAX_NAME_CHARS) return null;
  return { index, name: v.name };
}

/** True when `value` is null, undefined or a valid TakChatChannel. */
export function isValidTakChatChannelSetting(value: unknown): boolean {
  return value == null || parseTakChatChannel(value) !== null;
}

/**
 * Default: send every node, as SARMesh always has. Turning "Only send listed
 * units" on keeps public MQTT nodes off TAK maps.
 */
export const TAK_ONLY_LISTED_UNITS_DEFAULT = false;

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

/**
 * Default stale window: 10 minutes, as SARMesh always used. Raise it in the
 * TAK tab (up to 24 hours) to keep units parked in staging on the map.
 */
export const TAK_STALE_MINUTES_DEFAULT = 10;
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

/**
 * Settings for a fresh install, before anything was saved. Also the base a
 * settings file is completed from, so a file written before the server was
 * ever started still loads as a whole TAKSettings.
 */
export const TAK_SETTINGS_DEFAULT: Readonly<TAKSettings> = {
  enabled: false,
  port: 8089,
  serverName: 'sarmesh',
  requireClientCert: true,
  autoStart: false,
  staleMinutes: TAK_STALE_MINUTES_DEFAULT,
  onlyListedUnits: TAK_ONLY_LISTED_UNITS_DEFAULT,
  chatDmChannel: null,
  chatGroupChannel: null,
};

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
 * A chat a TAK client sent, handed to the app window to send over Meshtastic:
 * to a listed unit as a direct message (`dm`), or to All Chat Rooms as a
 * public broadcast (`group`), on the channel chosen for that kind of chat.
 */
export interface TakChatToMesh {
  /** Matches the TakChatResult the window sends back. */
  requestId: string;
  kind: 'dm' | 'group';
  /** The unit's Meshtastic node number; set only for `dm`. */
  nodeId?: number;
  /** The channel to send on, as chosen in the TAK tab. */
  channel: TakChatChannel;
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

/**
 * A Meshtastic channel broadcast offered to TAK: a listed unit's broadcast on
 * the group chat channel shows in TAK's All Chat Rooms.
 */
export interface TakMeshChannelMessage {
  senderId: number;
  /** Channel index it was heard on. */
  channel: number;
  text: string;
  /** When it was received, in ms. */
  timestamp: number;
}
