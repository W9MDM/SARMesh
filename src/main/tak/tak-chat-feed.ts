import type { TakMeshChannelMessage, TakMeshDirectMessage } from '../../shared/tak-types';
import { sanitizeLogMessage } from '../sanitize-log-message';

/** The part of the TAK server manager the reply feed needs. */
export interface TakChatSink {
  onMeshDirectMessage(msg: TakMeshDirectMessage): void;
  onMeshChannelMessage(msg: TakMeshChannelMessage): void;
}

const BROADCAST = 0xffffffff;

/** Sender, text and time shared by both kinds of candidate, or null. */
function readTextMessage(
  message: Record<string, unknown>,
): { senderId: number; text: string; timestamp: number } | null {
  const senderId = positiveInt(message.sender_id);
  if (senderId === undefined || senderId === BROADCAST) return null;
  if (message.viaStoreForward) return null;
  if (message.emoji != null && message.emoji !== 0) return null;
  const text = typeof message.payload === 'string' ? message.payload : '';
  if (!text.trim()) return null;
  const timestamp = typeof message.timestamp === 'number' ? message.timestamp : Number.NaN;
  if (!Number.isFinite(timestamp)) return null;
  return { senderId, text, timestamp };
}

function positiveInt(value: unknown): number | undefined {
  const n = typeof value === 'number' ? value : Number.NaN;
  return Number.isInteger(n) && n > 0 && n <= 0xffffffff ? n : undefined;
}

/**
 * Builds the TAK reply candidate for a message saved through db:saveMessage,
 * or null when it cannot be one: not a direct message, a reaction, history
 * fetched through Store & Forward, or missing its sender, text or time.
 */
export function buildTakMeshDirectMessage(
  message: Record<string, unknown>,
): TakMeshDirectMessage | null {
  const to = positiveInt(message.to);
  if (to === undefined || to === BROADCAST) return null;
  const base = readTextMessage(message);
  return base ? { senderId: base.senderId, to, text: base.text, timestamp: base.timestamp } : null;
}

/**
 * Builds the TAK group chat candidate for a channel broadcast saved through
 * db:saveMessage (no recipient, or the broadcast address), or null when it is
 * a direct message, a reaction, Store & Forward history, or is missing its
 * sender, channel, text or time.
 */
export function buildTakMeshChannelMessage(
  message: Record<string, unknown>,
): TakMeshChannelMessage | null {
  if (message.to != null && message.to !== BROADCAST) return null;
  const channel = message.channel;
  if (typeof channel !== 'number' || !Number.isInteger(channel) || channel < 0 || channel > 7) {
    return null;
  }
  const base = readTextMessage(message);
  return base ? { ...base, channel } : null;
}

/**
 * Offers a message just saved through db:saveMessage to the TAK server, so a
 * unit's direct-message reply reaches the TAK user, and a unit's broadcast on
 * the group chat channel reaches All Chat Rooms. Only a newly inserted row
 * (`changes === 1`) is offered, so a message saved twice (heard over RF and
 * MQTT, or reloaded) is sent to TAK once. Does nothing when the TAK server
 * was never started. Never throws.
 */
export function offerMessageToTak(
  sink: TakChatSink | null,
  message: Record<string, unknown>,
  changes: number,
): void {
  if (!sink || changes !== 1) return;
  try {
    const direct = buildTakMeshDirectMessage(message);
    if (direct) {
      sink.onMeshDirectMessage(direct);
      return;
    }
    const broadcast = buildTakMeshChannelMessage(message);
    if (broadcast) sink.onMeshChannelMessage(broadcast);
  } catch (err) {
    console.warn(
      '[tak] reply to TAK failed:',
      sanitizeLogMessage(err instanceof Error ? err.message : String(err)),
    );
  }
}
