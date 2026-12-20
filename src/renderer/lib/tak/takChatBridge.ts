import {
  parseTakChatChannel,
  type TakChatChannel,
  type TakChatResult,
  type TakChatToMesh,
} from '@/shared/tak-types';

import { splitChatMessage } from '../chatComposerLimits';
import type { StatusUpdateEvent, TransportName } from '../transport/types';

/** Longest WinTAK callsign put in front of a message on the mesh. */
export const TAK_CHAT_CALLSIGN_MAX_CHARS = 24;

/** The text a unit's radio shows: the TAK sender's callsign, then the message. */
export function takChatMeshText(senderCallsign: string, text: string): string {
  // Control characters (newlines included) would break the "CALLSIGN: " lead.
  const callsign = Array.from(senderCallsign.replace(/\p{Cc}/gu, ' ').trim())
    .slice(0, TAK_CHAT_CALLSIGN_MAX_CHARS)
    .join('');
  const body = text.trim();
  return callsign ? `${callsign}: ${body}` : body;
}

export type TakChatPartsPlan = { ok: true; parts: string[] } | { ok: false; error: string };

/**
 * Splits a TAK chat into the parts sent over Meshtastic, with SARMesh's own
 * chat splitter: one part when it fits, else up to 9 parts marked [i/N].
 */
export function planTakChatParts(senderCallsign: string, text: string): TakChatPartsPlan {
  const meshText = takChatMeshText(senderCallsign, text);
  if (!meshText) return { ok: false, error: 'the message is empty' };
  const split = splitChatMessage(meshText, 'meshtastic');
  if (split === null) return { ok: false, error: 'the message is too long (over 9 parts)' };
  return { ok: true, parts: split.length === 0 ? [meshText] : split };
}

/** How the bridge sees the Meshtastic links and the unit when a chat arrives. */
export interface TakChatLinkState {
  /** A radio is connected (BLE, serial or TCP). */
  hasDevice: boolean;
  mqttConnected: boolean;
  /** The unit has been heard only over MQTT this session. */
  unitMqttOnly: boolean;
}

export type TakChatRoute =
  { ok: true; mqttOnly: boolean; transport: TransportName } | { ok: false; error: string };

/**
 * Picks how a TAK chat goes out. A unit heard only over MQTT is sent over
 * SARMesh's MQTT link alone (its radio would not hear an RF send, and the
 * radio may not uplink it); any other unit goes the way SARMesh chat sends.
 * `transport` is the link whose result decides delivered or failed.
 */
export function routeTakChat(state: TakChatLinkState): TakChatRoute {
  if (state.unitMqttOnly) {
    if (!state.mqttConnected) {
      return { ok: false, error: 'MQTT is not connected (this unit is only heard over MQTT)' };
    }
    return { ok: true, mqttOnly: true, transport: 'mqtt' };
  }
  if (state.hasDevice) return { ok: true, mqttOnly: false, transport: 'device' };
  if (state.mqttConnected) return { ok: true, mqttOnly: false, transport: 'mqtt' };
  return { ok: false, error: 'the radio and MQTT are both offline' };
}

interface PendingChat {
  requestId: string;
  transport: TransportName;
  waiting: Set<number>;
}

/**
 * Follows the parts of each TAK chat through the send status events and
 * reports one result per chat: delivered once every part is acked on the
 * deciding link, failed as soon as any part fails there.
 */
export class TakChatResultTracker {
  private byTempId = new Map<number, PendingChat>();

  track(requestId: string, transport: TransportName, tempIds: readonly number[]): void {
    const pending: PendingChat = { requestId, transport, waiting: new Set(tempIds) };
    for (const id of tempIds) this.byTempId.set(id, pending);
  }

  /** Returns the chat's result when this event finishes it, else null. */
  onStatus(event: StatusUpdateEvent): TakChatResult | null {
    const pending = this.byTempId.get(event.tempId);
    if (pending === undefined) return null;
    if (event.transport !== pending.transport) return null;
    if (event.status === 'failed') {
      this.forget(pending);
      return { requestId: pending.requestId, ok: false, error: event.error || 'send failed' };
    }
    if (event.status !== 'acked') return null;
    pending.waiting.delete(event.tempId);
    this.byTempId.delete(event.tempId);
    if (pending.waiting.size > 0) return null;
    return { requestId: pending.requestId, ok: true };
  }

  /** Stops following a chat (it timed out); later status events for it are ignored. */
  forgetRequest(requestId: string): void {
    for (const [tempId, pending] of this.byTempId) {
      if (pending.requestId === requestId) this.byTempId.delete(tempId);
    }
  }

  get size(): number {
    return this.byTempId.size;
  }

  private forget(pending: PendingChat): void {
    for (const id of pending.waiting) this.byTempId.delete(id);
    pending.waiting.clear();
  }
}

/** Validates a chat request from the main process. */
export function isTakChatToMesh(value: unknown): value is TakChatToMesh {
  if (!value || typeof value !== 'object') return false;
  const v = value as Record<string, unknown>;
  if (
    typeof v.requestId !== 'string' ||
    typeof v.senderCallsign !== 'string' ||
    typeof v.text !== 'string' ||
    parseTakChatChannel(v.channel) === null
  ) {
    return false;
  }
  if (v.kind === 'group') return v.nodeId === undefined;
  return (
    v.kind === 'dm' &&
    typeof v.nodeId === 'number' &&
    Number.isInteger(v.nodeId) &&
    v.nodeId > 0 &&
    v.nodeId < 0xffffffff
  );
}

export type TakChatChannelCheck = { ok: true } | { ok: false; error: string };

/**
 * Checks the channel chosen in the TAK tab against the radio's channels now,
 * so a chat is refused rather than sent on the wrong channel after the
 * channels were changed.
 */
export function checkTakChatChannel(
  chosen: TakChatChannel,
  channels: readonly { index: number; name: string }[],
): TakChatChannelCheck {
  const current = channels.find((c) => c.index === chosen.index);
  if (!current) {
    return { ok: false, error: `channel ${chosen.index} is not set up on the radio` };
  }
  if (current.name !== chosen.name) {
    return {
      ok: false,
      error: `channel ${chosen.index} has changed; choose it again in SARMesh's TAK tab`,
    };
  }
  return { ok: true };
}
