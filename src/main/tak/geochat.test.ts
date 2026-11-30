import { describe, expect, it } from 'vitest';

import {
  ALL_CHAT_ROOMS,
  buildGeoChat,
  cotEventType,
  parseGeoChat,
  parseSelfReport,
  takeCotEvents,
  unescapeXml,
} from './geochat';

/** A one-to-one chat as ATAK-CIV GeoChatService sends it. */
const ATAK_CHAT =
  '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
  '<event version="2.0" uid="GeoChat.ANDROID-1.MESH-1111.m1" type="b-t-f"' +
  ' time="2026-11-30T03:00:00Z" start="2026-11-30T03:00:00Z" stale="2026-12-01T03:00:00Z" how="h-g-i-g-o">' +
  '<point lat="41.5" lon="-87.1" hae="9999999.0" ce="9999999.0" le="9999999.0"/>' +
  '<detail><__chat parent="RootContactGroup" groupOwner="false" messageId="m1"' +
  ' chatroom="TEAM1" id="MESH-1111" senderCallsign="CP &amp; Ops">' +
  '<chatgrp uid0="ANDROID-1" uid1="MESH-1111" id="MESH-1111"/></__chat>' +
  '<link uid="ANDROID-1" type="a-f-G-U-C" relation="p-p"/>' +
  '<remarks source="BAO.F.ATAK.ANDROID-1" to="MESH-1111" time="2026-11-30T03:00:00Z">' +
  'Hold at &lt;CP&gt; &amp; wait &#x2713;&#233;</remarks>' +
  '<__serverdestination destinations="0.0.0.0:4242:tcp:ANDROID-1"/></detail></event>';

describe('parseGeoChat', () => {
  it('reads sender, recipient and text from an ATAK one-to-one chat', () => {
    expect(parseGeoChat(ATAK_CHAT)).toEqual({
      senderUid: 'ANDROID-1',
      senderCallsign: 'CP & Ops',
      recipientUid: 'MESH-1111',
      text: 'Hold at <CP> & wait ✓é',
    });
  });

  it('falls back to chatgrp uid1 when remarks has no "to"', () => {
    const chat = parseGeoChat(ATAK_CHAT.replace(' to="MESH-1111"', ''));
    expect(chat?.recipientUid).toBe('MESH-1111');
  });

  it('falls back to the link uid for the sender and to the uid for the callsign', () => {
    const chat = parseGeoChat(
      ATAK_CHAT.replace(' uid0="ANDROID-1"', '').replace(' senderCallsign="CP &amp; Ops"', ''),
    );
    expect(chat?.senderUid).toBe('ANDROID-1');
    expect(chat?.senderCallsign).toBe('ANDROID-1');
  });

  it('reads text held in CDATA as is', () => {
    const chat = parseGeoChat(
      ATAK_CHAT.replace(/>Hold at[^<]*</, '><![CDATA[raw <text> & more]]><'),
    );
    expect(chat?.text).toBe('raw <text> & more');
  });

  it('ignores events that are not chats or lack a sender, recipient or text', () => {
    expect(parseGeoChat(ATAK_CHAT.replace('type="b-t-f"', 'type="a-f-G-U-C"'))).toBeNull();
    expect(parseGeoChat(ATAK_CHAT.replace(/>Hold at[^<]*</, '><'))).toBeNull();
    expect(
      parseGeoChat('<event type="b-t-f"><detail><remarks>no sender</remarks></detail></event>'),
    ).toBeNull();
    expect(parseGeoChat('<<<garbage>>></event>')).toBeNull();
  });

  it('cuts overlong text', () => {
    const long = 'x'.repeat(10_000);
    const chat = parseGeoChat(ATAK_CHAT.replace(/>Hold at[^<]*</, `>${long}<`));
    expect(chat?.text).toHaveLength(4000);
  });
});

describe('parseSelfReport', () => {
  it("reads a TAK client's uid and callsign from its position report", () => {
    const sa =
      '<event version="2.0" uid="S-1-5-21-CP" type="a-f-G-U-C" how="h-e">' +
      '<detail><contact callsign="CP-SMITH" endpoint="*:-1:stcp"/></detail></event>';
    expect(parseSelfReport(sa)).toEqual({ uid: 'S-1-5-21-CP', callsign: 'CP-SMITH' });
  });

  it('ignores chats, pings and events with no callsign', () => {
    expect(parseSelfReport(ATAK_CHAT)).toBeNull();
    expect(parseSelfReport('<event uid="p" type="t-x-c-t"><detail/></event>')).toBeNull();
    expect(parseSelfReport('<event uid="u" type="a-f-G"><detail/></event>')).toBeNull();
  });
});

describe('buildGeoChat', () => {
  const base = {
    senderUid: 'MESH-1111',
    senderCallsign: 'TEAM1',
    recipientUid: 'S-1-5-21-CP',
    recipientCallsign: 'CP-SMITH',
    text: 'At <staging> & "ready"',
    messageId: 'abc',
    now: Date.parse('2026-11-30T03:00:00Z'),
  };

  it('builds a chat that reads back to the same sender, recipient and text', () => {
    const event = buildGeoChat(base);
    expect(event.startsWith('<?xml version="1.0" encoding="UTF-8"?><event ')).toBe(true);
    expect(cotEventType(event)).toBe('b-t-f');
    expect(parseGeoChat(event)).toEqual({
      senderUid: 'MESH-1111',
      senderCallsign: 'TEAM1',
      recipientUid: 'S-1-5-21-CP',
      text: 'At <staging> & "ready"',
    });
    expect(event).toContain('uid="GeoChat.MESH-1111.S-1-5-21-CP.abc"');
    expect(event).toContain('<chatgrp uid0="MESH-1111" uid1="S-1-5-21-CP" id="S-1-5-21-CP"/>');
    expect(event).toContain('stale="2026-12-01T03:00:00.000Z"');
  });

  it('leaves "to" off a room chat', () => {
    const event = buildGeoChat({
      ...base,
      recipientUid: ALL_CHAT_ROOMS,
      recipientCallsign: ALL_CHAT_ROOMS,
    });
    expect(event).not.toContain(' to="');
    expect(event).toContain('id="All Chat Rooms"');
  });

  it('drops characters XML does not allow', () => {
    const event = buildGeoChat({ ...base, text: 'a\u0000b\u0007c\nd' });
    expect(parseGeoChat(event)?.text).toBe('abc\nd');
  });
});

describe('takeCotEvents', () => {
  it('cuts whole events and keeps a partial one', () => {
    const a = '<event a></event>';
    const b = '<event b></event>';
    expect(takeCotEvents(`${a}${b}<event c>`)).toEqual({ events: [a, b], rest: '<event c>' });
    expect(takeCotEvents('')).toEqual({ events: [], rest: '' });
  });
});

describe('unescapeXml', () => {
  it('decodes named, decimal and hex references and leaves unknown ones', () => {
    expect(unescapeXml('&lt;&gt;&amp;&quot;&apos;&#65;&#x42;&bogus;')).toBe('<>&"\'AB&bogus;');
  });
});
