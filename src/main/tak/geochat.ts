import { MS_PER_DAY } from '../../shared/timeConstants';
import { escapeXml } from '../../shared/xmlEscape';

/**
 * TAK GeoChat (`b-t-f`), the chat event ATAK and WinTAK send and show.
 * Layout follows ATAK-CIV GeoChatService / ChatManagerMapComponent: a
 * `<__chat>` with the conversation id and sender callsign, a `<chatgrp>`
 * naming sender (uid0) and recipient (uid1), a `<link>` to the sender, and
 * the text in `<remarks>`.
 */
export const GEOCHAT_TYPE = 'b-t-f';
/** Conversation id ATAK uses for its shared room. */
export const ALL_CHAT_ROOMS = 'All Chat Rooms';
const GEOCHAT_STALE_MS = MS_PER_DAY;
/** Longest chat text read from a TAK client; longer text is cut. */
export const GEOCHAT_MAX_TEXT_CHARS = 4000;
/** Longest uid or callsign read from a TAK client. */
const GEOCHAT_MAX_ID_CHARS = 200;

/** One chat a TAK client sent. */
export interface GeoChatIn {
  /** Sender's TAK uid. */
  senderUid: string;
  senderCallsign: string;
  /** Recipient's TAK uid, or `All Chat Rooms` / a group id for room chats. */
  recipientUid: string;
  text: string;
}

const ENTITIES: Record<string, string> = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
};

/** Decodes the XML entities and character references in attribute or text content. */
export function unescapeXml(value: string): string {
  return value.replace(/&(#x[0-9a-fA-F]+|#[0-9]+|[a-zA-Z]+);/g, (whole, ref: string) => {
    if (ref.startsWith('#x') || ref.startsWith('#X')) {
      const cp = Number.parseInt(ref.slice(2), 16);
      return Number.isFinite(cp) && cp <= 0x10ffff ? String.fromCodePoint(cp) : whole;
    }
    if (ref.startsWith('#')) {
      const cp = Number.parseInt(ref.slice(1), 10);
      return Number.isFinite(cp) && cp <= 0x10ffff ? String.fromCodePoint(cp) : whole;
    }
    return ENTITIES[ref] ?? whole;
  });
}

/** Where the first `<tag` opening tag starts and ends, or null when absent. */
function findOpenTag(xml: string, tag: string): { start: number; end: number } | null {
  const open = `<${tag}`;
  for (let at = xml.indexOf(open); at >= 0; at = xml.indexOf(open, at + 1)) {
    const next = xml.charAt(at + open.length);
    if (next === '>' || next === '/' || /\s/.test(next)) {
      const end = xml.indexOf('>', at);
      return end < 0 ? null : { start: at, end };
    }
  }
  return null;
}

/** Attributes of the first `<tag ...>` in `xml`, decoded; null when the tag is absent. */
function tagAttributes(xml: string, tag: string): Record<string, string> | null {
  const found = findOpenTag(xml, tag);
  if (!found) return null;
  const body = xml.slice(found.start + tag.length + 1, found.end);
  const attrs: Record<string, string> = {};
  const attrRe = /([A-Za-z_:][\w.:-]*)\s*=\s*("([^"]*)"|'([^']*)')/g;
  for (let m = attrRe.exec(body); m; m = attrRe.exec(body)) {
    attrs[m[1]] = unescapeXml(m[3] ?? m[4] ?? '');
  }
  return attrs;
}

/** Text inside the first `<tag>...</tag>`, decoded (CDATA kept as is). */
function tagText(xml: string, tag: string): string | null {
  const found = findOpenTag(xml, tag);
  if (!found) return null;
  if (xml.charAt(found.end - 1) === '/') return '';
  const close = xml.indexOf(`</${tag}>`, found.end);
  if (close < 0) return null;
  const inner = xml.slice(found.end + 1, close);
  const cdata = /^\s*<!\[CDATA\[([\s\S]*?)\]\]>\s*$/.exec(inner);
  return cdata ? cdata[1] : unescapeXml(inner);
}

/** Drops characters XML 1.0 does not allow, which would make the event unparseable. */
function xmlSafe(value: string): string {
  // eslint-disable-next-line no-control-regex
  return value.replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\uFFFE\uFFFF]/g, '');
}

function clip(value: string | undefined | null, max: number): string {
  return (value ?? '').trim().slice(0, max);
}

/** The `type` of a CoT event, or null when it has none. */
export function cotEventType(eventXml: string): string | null {
  return tagAttributes(eventXml, 'event')?.type ?? null;
}

/**
 * Reads a GeoChat event. Returns null when the event is not a chat, or when
 * it lacks a sender, a recipient or any text.
 */
export function parseGeoChat(eventXml: string): GeoChatIn | null {
  if (cotEventType(eventXml) !== GEOCHAT_TYPE) return null;
  const chat = tagAttributes(eventXml, '__chat');
  const grp = tagAttributes(eventXml, 'chatgrp');
  const link = tagAttributes(eventXml, 'link');
  const remarks = tagAttributes(eventXml, 'remarks');

  const senderUid = clip(grp?.uid0 ?? link?.uid, GEOCHAT_MAX_ID_CHARS);
  // A one-to-one chat names its recipient on <remarks to=>; ATAK also puts it
  // in chatgrp uid1 and, from the sender's side, in __chat id.
  const recipientUid = clip(remarks?.to || grp?.uid1 || chat?.id, GEOCHAT_MAX_ID_CHARS);
  const senderCallsign = clip(chat?.senderCallsign, GEOCHAT_MAX_ID_CHARS) || senderUid;
  const text = clip(tagText(eventXml, 'remarks'), GEOCHAT_MAX_TEXT_CHARS);
  if (!senderUid || !recipientUid || !text) return null;
  return { senderUid, senderCallsign, recipientUid, text };
}

/** Uid and callsign a TAK client reports for itself in its own position events. */
export function parseSelfReport(eventXml: string): { uid: string; callsign: string } | null {
  const type = cotEventType(eventXml);
  if (!type?.startsWith('a-')) return null;
  const uid = clip(tagAttributes(eventXml, 'event')?.uid, GEOCHAT_MAX_ID_CHARS);
  const callsign = clip(tagAttributes(eventXml, 'contact')?.callsign, GEOCHAT_MAX_ID_CHARS);
  if (!uid || !callsign) return null;
  return { uid, callsign };
}

/** A chat to send to a TAK client. */
export interface GeoChatOut {
  senderUid: string;
  senderCallsign: string;
  /** Recipient uid, or `All Chat Rooms`. */
  recipientUid: string;
  /** Recipient callsign (the room name for `All Chat Rooms`). */
  recipientCallsign: string;
  text: string;
  /** Unique message id. */
  messageId: string;
  now?: number;
}

/**
 * Builds a GeoChat event addressed to one TAK user (or `All Chat Rooms`).
 * From the sender's side ATAK sets `__chat id` and `chatroom` to the
 * recipient; the receiving client then files it under the sender.
 */
export function buildGeoChat(msg: GeoChatOut): string {
  const now = msg.now ?? Date.now();
  const time = new Date(now).toISOString();
  const stale = new Date(now + GEOCHAT_STALE_MS).toISOString();
  const esc = (v: string): string => escapeXml(xmlSafe(v));
  const sender = esc(msg.senderUid);
  const recipient = esc(msg.recipientUid);
  const id = esc(msg.messageId);
  const room = msg.recipientUid === ALL_CHAT_ROOMS;
  return (
    `<?xml version="1.0" encoding="UTF-8"?>` +
    `<event version="2.0" uid="GeoChat.${sender}.${recipient}.${id}" type="${GEOCHAT_TYPE}"` +
    ` time="${time}" start="${time}" stale="${stale}" how="h-g-i-g-o">` +
    `<point lat="0.0" lon="0.0" hae="9999999.0" ce="9999999.0" le="9999999.0"/>` +
    `<detail>` +
    `<__chat parent="RootContactGroup" groupOwner="false" messageId="${id}"` +
    ` chatroom="${esc(msg.recipientCallsign)}" id="${recipient}"` +
    ` senderCallsign="${esc(msg.senderCallsign)}">` +
    `<chatgrp uid0="${sender}" uid1="${recipient}" id="${recipient}"/>` +
    `</__chat>` +
    `<link uid="${sender}" type="a-f-G-U-C" relation="p-p"/>` +
    `<remarks source="BAO.F.ATAK.${sender}"${room ? '' : ` to="${recipient}"`} time="${time}">` +
    `${esc(msg.text)}</remarks>` +
    `</detail>` +
    `</event>`
  );
}

/**
 * Cuts complete CoT events off the front of a receive buffer. Returns the
 * events and whatever partial event is left over.
 */
export function takeCotEvents(buffer: string): { events: string[]; rest: string } {
  const events: string[] = [];
  let rest = buffer;
  for (let end = rest.indexOf('</event>'); end >= 0; end = rest.indexOf('</event>')) {
    events.push(rest.slice(0, end + '</event>'.length));
    rest = rest.slice(end + '</event>'.length);
  }
  return { events, rest };
}
