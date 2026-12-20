import { describe, expect, it } from 'vitest';

import {
  checkTakChatChannel,
  isTakChatToMesh,
  planTakChatParts,
  routeTakChat,
  takChatMeshText,
  TakChatResultTracker,
} from './takChatBridge';

describe('takChatMeshText', () => {
  it('puts the TAK callsign in front of the text', () => {
    expect(takChatMeshText('CP-SMITH', ' Hold position ')).toBe('CP-SMITH: Hold position');
  });

  it('flattens control characters in the callsign and caps its length', () => {
    expect(takChatMeshText('CP\nOPS', 'x')).toBe('CP OPS: x');
    expect(takChatMeshText('A'.repeat(40), 'x')).toBe(`${'A'.repeat(24)}: x`);
    expect(takChatMeshText('  ', 'x')).toBe('x');
  });
});

describe('planTakChatParts', () => {
  it('sends a short chat as one part', () => {
    expect(planTakChatParts('CP', 'Copy')).toEqual({ ok: true, parts: ['CP: Copy'] });
  });

  it('splits a long chat into numbered parts that each fit 228 bytes', () => {
    const plan = planTakChatParts('CP-SMITH', 'word '.repeat(100));
    expect(plan.ok).toBe(true);
    if (!plan.ok) return;
    expect(plan.parts.length).toBe(3);
    plan.parts.forEach((p, i) => {
      expect(p.startsWith(`[${i + 1}/3] `)).toBe(true);
      expect(new TextEncoder().encode(p).length).toBeLessThanOrEqual(228);
    });
    expect(plan.parts[0]).toContain('CP-SMITH: word');
  });

  it('refuses a chat over 9 parts or an empty one', () => {
    expect(planTakChatParts('CP', 'x'.repeat(228 * 10))).toEqual({
      ok: false,
      error: 'the message is too long (over 9 parts)',
    });
    expect(planTakChatParts('', '   ')).toEqual({ ok: false, error: 'the message is empty' });
  });
});

describe('routeTakChat', () => {
  it('sends a unit heard only over MQTT over MQTT alone', () => {
    expect(routeTakChat({ hasDevice: true, mqttConnected: true, unitMqttOnly: true })).toEqual({
      ok: true,
      mqttOnly: true,
      transport: 'mqtt',
    });
  });

  it('refuses an MQTT-only unit when MQTT is down, even with a radio', () => {
    expect(routeTakChat({ hasDevice: true, mqttConnected: false, unitMqttOnly: true })).toEqual({
      ok: false,
      error: 'MQTT is not connected (this unit is only heard over MQTT)',
    });
  });

  it('sends an RF unit over the radio, judged by the radio ack', () => {
    expect(routeTakChat({ hasDevice: true, mqttConnected: true, unitMqttOnly: false })).toEqual({
      ok: true,
      mqttOnly: false,
      transport: 'device',
    });
  });

  it('falls back to MQTT with no radio, and fails with neither', () => {
    expect(routeTakChat({ hasDevice: false, mqttConnected: true, unitMqttOnly: false })).toEqual({
      ok: true,
      mqttOnly: false,
      transport: 'mqtt',
    });
    expect(routeTakChat({ hasDevice: false, mqttConnected: false, unitMqttOnly: false })).toEqual({
      ok: false,
      error: 'the radio and MQTT are both offline',
    });
  });
});

describe('TakChatResultTracker', () => {
  it('reports delivered once every part is acked on the deciding link', () => {
    const t = new TakChatResultTracker();
    t.track('r1', 'device', [1, 2]);
    // MQTT uplink results do not decide a radio send.
    expect(t.onStatus({ tempId: 1, transport: 'mqtt', status: 'acked' })).toBeNull();
    expect(t.onStatus({ tempId: 1, transport: 'device', status: 'acked' })).toBeNull();
    expect(t.onStatus({ tempId: 2, transport: 'device', status: 'acked' })).toEqual({
      requestId: 'r1',
      ok: true,
    });
    expect(t.size).toBe(0);
  });

  it('reports failed on the first failed part, once', () => {
    const t = new TakChatResultTracker();
    t.track('r2', 'device', [3, 4]);
    expect(
      t.onStatus({ tempId: 3, transport: 'device', status: 'failed', error: 'MAX_RETRANSMIT' }),
    ).toEqual({ requestId: 'r2', ok: false, error: 'MAX_RETRANSMIT' });
    expect(t.onStatus({ tempId: 4, transport: 'device', status: 'acked' })).toBeNull();
    expect(t.size).toBe(0);
  });

  it('ignores other messages and forgets a timed-out chat', () => {
    const t = new TakChatResultTracker();
    expect(t.onStatus({ tempId: 9, transport: 'device', status: 'acked' })).toBeNull();
    t.track('r3', 'mqtt', [5]);
    t.forgetRequest('r3');
    expect(t.onStatus({ tempId: 5, transport: 'mqtt', status: 'acked' })).toBeNull();
  });
});

describe('isTakChatToMesh', () => {
  const channel = { index: 2, name: 'SAR' };
  it('accepts a well-formed DM request and rejects others', () => {
    const ok = {
      requestId: 'r',
      kind: 'dm',
      nodeId: 1111,
      channel,
      senderCallsign: 'CP',
      text: 'hi',
    };
    expect(isTakChatToMesh(ok)).toBe(true);
    expect(isTakChatToMesh({ ...ok, nodeId: 0 })).toBe(false);
    expect(isTakChatToMesh({ ...ok, nodeId: 1.5 })).toBe(false);
    expect(isTakChatToMesh({ ...ok, nodeId: 0xffffffff })).toBe(false);
    expect(isTakChatToMesh({ ...ok, text: 5 })).toBe(false);
    expect(isTakChatToMesh({ ...ok, kind: 'other' })).toBe(false);
    expect(isTakChatToMesh({ ...ok, channel: undefined })).toBe(false);
    expect(isTakChatToMesh({ ...ok, channel: { index: 8, name: 'x' } })).toBe(false);
    expect(isTakChatToMesh(null)).toBe(false);
  });

  it('accepts a group request only without a node', () => {
    const ok = { requestId: 'r', kind: 'group', channel, senderCallsign: 'CP', text: 'hi' };
    expect(isTakChatToMesh(ok)).toBe(true);
    expect(isTakChatToMesh({ ...ok, nodeId: 1111 })).toBe(false);
  });
});

describe('checkTakChatChannel', () => {
  const channels = [
    { index: 0, name: 'LongFast' },
    { index: 2, name: 'SAR' },
  ];
  it('passes when the channel is still on the radio under the same name', () => {
    expect(checkTakChatChannel({ index: 2, name: 'SAR' }, channels)).toEqual({ ok: true });
  });
  it('refuses a missing or renamed channel', () => {
    expect(checkTakChatChannel({ index: 1, name: 'Teams' }, channels)).toEqual({
      ok: false,
      error: 'channel 1 is not set up on the radio',
    });
    expect(checkTakChatChannel({ index: 0, name: 'SAR' }, channels)).toEqual({
      ok: false,
      error: "channel 0 has changed; choose it again in SARMesh's TAK tab",
    });
  });
});
