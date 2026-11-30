import type { TakMeshDirectMessage } from '../../shared/tak-types';
import { sanitizeLogMessage } from '../sanitize-log-message';

/** The part of the TAK server manager the reply feed needs. */
export interface TakChatSink {
  onMeshDirectMessage(msg: TakMeshDirectMessage): void;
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
  const senderId = positiveInt(message.sender_id);
  const to = positiveInt(message.to);
  if (senderId === undefined || to === undefined || to === 0xffffffff) return null;
  if (message.viaStoreForward) return null;
  if (message.emoji != null && message.emoji !== 0) return null;
  const text = typeof message.payload === 'string' ? message.payload : '';
  if (!text.trim()) return null;
  const timestamp = typeof message.timestamp === 'number' ? message.timestamp : Number.NaN;
  if (!Number.isFinite(timestamp)) return null;
  return { senderId, to, text, timestamp };
}

/**
 * Offers a message just saved through db:saveMessage to the TAK server, so a
 * unit's direct-message reply reaches the TAK user. Only a newly inserted row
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
  const msg = buildTakMeshDirectMessage(message);
  if (!msg) return;
  try {
    sink.onMeshDirectMessage(msg);
  } catch (err) {
    console.warn(
      '[tak] reply to TAK failed:',
      sanitizeLogMessage(err instanceof Error ? err.message : String(err)),
    );
  }
}
