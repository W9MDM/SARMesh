// @vitest-environment jsdom
/**
 * End-to-end capture test for the TAK feed, run the way an operator uses it:
 * a real TLS server, a real TLS client, and the exact bytes the client gets.
 *
 * Every event the client receives is cut from the byte stream at `</event>`
 * (as a TAK stream reader does) and parsed on its own by a strict XML parser.
 * Each one must parse, keep its <detail> block, and carry a stale time later
 * than its time. Both feeds are driven the way index.ts drives them:
 * RF saves through offerNodeToTak (db:saveNode) and MQTT nodes through
 * takServerManager.onNodeUpdate (mqttManager 'nodeUpdate').
 *
 * "Only send listed units" is on (the default), with the tracker list wired
 * in as index.ts wires it. Units that are not listed, or listed but switched
 * off, must never reach the client. Each listed unit must arrive as ATAK
 * needs it to list the unit in Contacts (ATAK-CIV
 * ContactListDetailHandler.toMarkerMetadata: an `a-f` type, a uid, a
 * callsign and a contact endpoint), under its list callsign even though its
 * radio has another name, as the standard team icon (`a-f-G-U-C`) with the
 * team color and role set for it on the list.
 */
import fs from 'fs';
import type { AddressInfo } from 'net';
import os from 'os';
import path from 'path';
import tls from 'tls';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

const userData = fs.mkdtempSync(path.join(os.tmpdir(), 'sarmesh-tak-e2e-'));

vi.mock('electron', () => ({
  app: { getPath: () => userData },
}));

vi.mock('./log-service', async () => {
  const { sanitizeLogMessage } = await import('./sanitize-log-message');
  return { sanitizeLogMessage };
});

import type { AprsTrackedClient } from '../shared/aprs-types';
import type { TakChatToMesh } from '../shared/tak-types';
import { offerMessageToTak } from './tak/tak-chat-feed';
import { offerNodeToTak } from './tak/tak-node-feed';
import { TakServerManager } from './tak-server-manager';

const MIN = 60_000;
const HOUR = 60 * MIN;
const TEAM1 = 1111;
const TEAM2 = 2222;
const MQTT1 = 3333;
/** A public MQTT node heard on the broker but not on the tracker list. */
const PUBLIC_MQTT = 4444;
/** A radio on the tracker list but switched off there. */
const OFF_UNIT = 5555;

/** The tracker list, as the APRS roster holds it. */
function listedUnit(
  nodeId: number,
  callsign: string,
  trackerType: AprsTrackedClient['trackerType'],
  extra: Partial<AprsTrackedClient> = {},
): AprsTrackedClient {
  return {
    nodeId,
    callsign,
    trackerType,
    symbolTable: '/',
    symbolCode: '[',
    enabled: true,
    ...extra,
  };
}
const ROSTER: AprsTrackedClient[] = [
  // No TAK color or role set: the defaults apply.
  listedUnit(TEAM1, 'TEAM1', 'ground-team'),
  listedUnit(TEAM2, 'TEAM2', 'k9-team', { takColor: 'Red', takRole: 'K9' }),
  listedUnit(MQTT1, 'E247', 'utv', { takColor: 'Orange', takRole: 'Team Lead' }),
  listedUnit(OFF_UNIT, 'OFF1', 'vehicle', { enabled: false }),
];

/** What each listed unit must look like on a TAK map, keyed by list callsign. */
const EXPECTED: Record<string, { color: string; role: string; radioName: string }> = {
  TEAM1: { color: 'Cyan', role: 'Team Member', radioName: 'Ab12' },
  TEAM2: { color: 'Red', role: 'K9', radioName: 'K9x2' },
  E247: { color: 'Orange', role: 'Team Lead', radioName: 'utv7' },
};

/** A WinTAK 5.8 keepalive, as captured from a live session. */
const WINTAK_PING =
  '<?xml version="1.0"?>' +
  '<event version="2.0" uid="S-1-5-21-1-ping" type="t-x-c-t" access="Undefined"' +
  ' time="2026-11-29T20:39:00.621Z" start="2026-11-29T20:39:00.621Z"' +
  ' stale="2026-11-29T20:39:10.621Z" how="m-g">' +
  '<point lat="0.00000000" lon="0.00000000" hae="0.00000000" ce="9999999" le="9999999" />' +
  '<detail/></event>';

// jsdom's DOMParser is a strict XML parser for 'application/xml'.
const xml = new DOMParser();

interface ParsedEvent {
  raw: string;
  uid: string;
  type: string;
  time: number;
  stale: number;
  how: string;
  hasDetail: boolean;
  callsign: string | null;
  endpoint: string | null;
  groupName: string | null;
  groupRole: string | null;
}

/** Cuts a byte stream into events at `</event>`, as a TAK stream reader does. */
function splitEvents(stream: string): string[] {
  const events: string[] = [];
  let rest = stream;
  for (let end = rest.indexOf('</event>'); end >= 0; end = rest.indexOf('</event>')) {
    events.push(rest.slice(0, end + '</event>'.length));
    rest = rest.slice(end + '</event>'.length);
  }
  return events;
}

/** Parses one event strictly; throws with the reason if it is not valid XML. */
function parseEvent(raw: string): ParsedEvent {
  const doc = xml.parseFromString(raw, 'application/xml');
  const error = doc.getElementsByTagName('parsererror')[0];
  if (error) throw new Error(`malformed CoT: ${error.textContent ?? ''}\n${JSON.stringify(raw)}`);
  const event = doc.documentElement;
  if (event.tagName !== 'event') throw new Error(`root is <${event.tagName}>, not <event>`);
  const detail = event.getElementsByTagName('detail')[0];
  return {
    raw,
    uid: event.getAttribute('uid') ?? '',
    type: event.getAttribute('type') ?? '',
    time: Date.parse(event.getAttribute('time') ?? ''),
    stale: Date.parse(event.getAttribute('stale') ?? ''),
    how: event.getAttribute('how') ?? '',
    hasDetail: detail !== undefined,
    callsign: event.getElementsByTagName('contact')[0]?.getAttribute('callsign') ?? null,
    endpoint: event.getElementsByTagName('contact')[0]?.getAttribute('endpoint') ?? null,
    groupName: event.getElementsByTagName('__group')[0]?.getAttribute('name') ?? null,
    groupRole: event.getElementsByTagName('__group')[0]?.getAttribute('role') ?? null,
  };
}

/** A connected TAK client that records every byte the server sends. */
class Client {
  readonly socket: tls.TLSSocket;
  bytes = '';
  private readonly ready: Promise<void>;

  constructor(port: number) {
    this.socket = tls.connect({ host: '127.0.0.1', port, rejectUnauthorized: false });
    this.socket.setEncoding('utf8');
    this.socket.on('data', (chunk: string) => {
      this.bytes += chunk;
    });
    this.ready = new Promise((resolve, reject) => {
      this.socket.once('secureConnect', () => {
        resolve();
      });
      this.socket.once('error', reject);
    });
  }

  async connected(): Promise<this> {
    await this.ready;
    return this;
  }

  /** Every event received so far, each parsed on its own. */
  events(): ParsedEvent[] {
    return splitEvents(this.bytes).map(parseEvent);
  }

  nodeEvents(nodeId: number): ParsedEvent[] {
    return this.events().filter((e) => e.uid === `MESH-${nodeId}`);
  }

  clear(): void {
    this.bytes = '';
  }

  close(): Promise<void> {
    return new Promise((resolve) => {
      this.socket.once('close', () => {
        resolve();
      });
      this.socket.end();
    });
  }
}

/** Waits until `check` passes or 3 s go by. */
async function until(check: () => void): Promise<void> {
  const deadline = Date.now() + 3000;
  for (;;) {
    try {
      check();
      return;
    } catch (err) {
      if (Date.now() > deadline) throw err;
      await new Promise((r) => setTimeout(r, 20));
    }
  }
}

/**
 * Every rule a TAK client needs from a SARMesh node event, ATAK's rule for
 * listing it in Contacts, and the team color and role the tracker list sets.
 */
function expectGoodNodeEvent(e: ParsedEvent, callsign: string): void {
  const style = EXPECTED[callsign];
  expect(e.raw.startsWith('<?xml')).toBe(true);
  // The standard team icon: a friendly ground team member.
  expect(e.type).toBe('a-f-G-U-C');
  expect(e.groupName).toBe(style.color);
  expect(e.groupRole).toBe(style.role);
  expect(e.how).toBe('m-g');
  expect(e.hasDetail).toBe(true);
  // Contacts: an a-f type, a uid, a callsign and an endpoint that parses as
  // host:port:protocol (ATAK's NetConnectString).
  expect(e.type.startsWith('a-f')).toBe(true);
  expect(e.uid).not.toBe('');
  expect(e.callsign).toBe(callsign);
  expect(e.endpoint).toBe('*:-1:stcp');
  expect(e.endpoint!.split(':')).toHaveLength(3);
  // The list callsign, never the radio's own name.
  expect(e.callsign).not.toBe(style.radioName);
  expect(Number.isFinite(e.time)).toBe(true);
  expect(e.stale).toBeGreaterThan(e.time);
}

/** An RF node as the renderer's saveNode sends it to db:saveNode. */
function rfNode(nodeId: number, name: string, lastHeardMs: number) {
  return {
    node_id: nodeId,
    short_name: name,
    long_name: `${name} via SARMesh`,
    latitude: 41.5416,
    longitude: -87.1281,
    altitude: 200,
    battery: 88,
    last_heard: Math.floor(lastHeardMs / 1000),
    source: 'rf',
  };
}

/** An MQTT node as mqttManager emits it on 'nodeUpdate' (last_heard in ms). */
function mqttNode(nodeId: number, name: string, lastHeardMs: number) {
  return {
    node_id: nodeId,
    short_name: name,
    long_name: `${name} on MQTT`,
    hw_model: 'TRACKER_T1000_E',
    last_heard: lastHeardMs,
    latitude: 41.379,
    longitude: -87.333,
    altitude: null as number | null,
  };
}

/** Drives the MQTT feed exactly as index.ts does. */
function feedMqtt(manager: TakServerManager, n: ReturnType<typeof mqttNode>): void {
  manager.onNodeUpdate({ ...n, altitude: n.altitude ?? undefined });
}

describe('TAK feed end to end (real TLS client, exact bytes)', () => {
  let manager: TakServerManager;
  let port: number;
  let roster: AprsTrackedClient[] = [...ROSTER];
  const clients: Client[] = [];

  async function connect(): Promise<Client> {
    const c = await new Client(port).connected();
    clients.push(c);
    await until(() => {
      expect(manager.getStatus().clientCount).toBe(clients.length);
    });
    return c;
  }

  beforeAll(async () => {
    manager = new TakServerManager();
    // As index.ts: the tracker list is read on every send.
    manager.setListedUnitsSource(() => roster);
    await manager.start({
      port: 0,
      serverName: 'sarmesh-test',
      requireClientCert: false,
      // A field setup: listed units only, kept on the map for 12 hours.
      // (The defaults, every node and 10 minutes, are covered elsewhere.)
      onlyListedUnits: true,
      staleMinutes: 720,
    } as Parameters<TakServerManager['start']>[0]);
    const server = (manager as unknown as { server: tls.Server }).server;
    port = (server.address() as AddressInfo).port;
  }, 60_000);

  afterEach(async () => {
    vi.useRealTimers();
    while (clients.length) await clients.pop()!.close();
    await until(() => {
      expect(manager.getStatus().clientCount).toBe(0);
    });
  });

  afterAll(() => {
    manager.stop();
    fs.rmSync(userData, { recursive: true, force: true });
  });

  it('delivers listed RF and MQTT units, every event parsing on its own', async () => {
    const client = await connect();
    const now = Date.now();
    offerNodeToTak(manager, rfNode(TEAM1, 'Ab12', now));
    offerNodeToTak(manager, rfNode(TEAM2, 'K9x2', now));
    feedMqtt(manager, mqttNode(MQTT1, 'utv7', now));
    feedMqtt(manager, mqttNode(PUBLIC_MQTT, 'PUB1', now));
    offerNodeToTak(manager, rfNode(OFF_UNIT, 'OFF1', now));
    // A second update for each, as each new packet produces.
    offerNodeToTak(manager, rfNode(TEAM1, 'Ab12', now));
    offerNodeToTak(manager, rfNode(TEAM2, 'K9x2', now));
    feedMqtt(manager, mqttNode(MQTT1, 'utv7', now));
    feedMqtt(manager, mqttNode(PUBLIC_MQTT, 'PUB1', now));
    offerNodeToTak(manager, rfNode(OFF_UNIT, 'OFF1', now));

    await until(() => {
      expect(splitEvents(client.bytes)).toHaveLength(6);
    });
    // Let any stray bytes arrive before checking nothing else was sent.
    await new Promise((r) => setTimeout(r, 200));
    expect(splitEvents(client.bytes)).toHaveLength(6);
    expect(client.nodeEvents(PUBLIC_MQTT)).toHaveLength(0);
    expect(client.nodeEvents(OFF_UNIT)).toHaveLength(0);
    expect(client.nodeEvents(TEAM1)).toHaveLength(2);
    expect(client.nodeEvents(TEAM2)).toHaveLength(2);
    expect(client.nodeEvents(MQTT1)).toHaveLength(2);
    for (const e of client.nodeEvents(TEAM1)) expectGoodNodeEvent(e, 'TEAM1');
    for (const e of client.nodeEvents(TEAM2)) expectGoodNodeEvent(e, 'TEAM2');
    for (const e of client.nodeEvents(MQTT1)) expectGoodNodeEvent(e, 'E247');
  });

  it('gives a reconnecting client every cached unit, each parsing on its own', async () => {
    const first = await connect();
    await first.close();
    clients.pop();
    await until(() => {
      expect(manager.getStatus().clientCount).toBe(0);
    });

    const again = await connect();
    await until(() => {
      expect(again.nodeEvents(TEAM1)).toHaveLength(1);
      expect(again.nodeEvents(TEAM2)).toHaveLength(1);
      expect(again.nodeEvents(MQTT1)).toHaveLength(1);
    });
    expectGoodNodeEvent(again.nodeEvents(TEAM1)[0], 'TEAM1');
    expectGoodNodeEvent(again.nodeEvents(TEAM2)[0], 'TEAM2');
    expectGoodNodeEvent(again.nodeEvents(MQTT1)[0], 'E247');
    expect(again.nodeEvents(PUBLIC_MQTT)).toHaveLength(0);
    expect(again.nodeEvents(OFF_UNIT)).toHaveLength(0);
  });

  it('keeps a connected client current with the 60 s resend', async () => {
    const client = await connect();
    await until(() => {
      expect(splitEvents(client.bytes)).toHaveLength(3);
    });
    client.clear();
    manager.resendAllNodes(); // what the 60 s timer calls
    await until(() => {
      expect(splitEvents(client.bytes)).toHaveLength(3);
    });
    expectGoodNodeEvent(client.nodeEvents(TEAM1)[0], 'TEAM1');
    expectGoodNodeEvent(client.nodeEvents(TEAM2)[0], 'TEAM2');
    expectGoodNodeEvent(client.nodeEvents(MQTT1)[0], 'E247');
    expect(client.nodeEvents(PUBLIC_MQTT)).toHaveLength(0);
    expect(client.nodeEvents(OFF_UNIT)).toHaveLength(0);
  });

  it('applies a changed callsign, color or role from the tracker list on the next send', async () => {
    const client = await connect();
    await until(() => {
      expect(client.nodeEvents(TEAM1)).toHaveLength(1);
    });
    client.clear();
    roster = roster.map((u) =>
      u.nodeId === TEAM1
        ? { ...u, callsign: 'MEDIC1', takColor: 'Dark Blue', takRole: 'Medic' }
        : u,
    );
    manager.resendAllNodes(); // what the 60 s timer calls
    await until(() => {
      expect(client.nodeEvents(TEAM1)).toHaveLength(1);
    });
    const e = client.nodeEvents(TEAM1)[0];
    expect(e.type).toBe('a-f-G-U-C');
    expect(e.callsign).toBe('MEDIC1');
    expect(e.endpoint).toBe('*:-1:stcp');
    expect(e.groupName).toBe('Dark Blue');
    expect(e.groupRole).toBe('Medic');
    roster = [...ROSTER];
  });

  it('stops sending a unit taken off the tracker list', async () => {
    const client = await connect();
    await until(() => {
      expect(client.nodeEvents(TEAM2)).toHaveLength(1);
    });
    client.clear();
    roster = ROSTER.filter((u) => u.nodeId !== TEAM2);
    manager.resendAllNodes();
    offerNodeToTak(manager, rfNode(TEAM2, 'K9x2', Date.now()));
    await until(() => {
      expect(client.nodeEvents(TEAM1)).toHaveLength(1);
    });
    await new Promise((r) => setTimeout(r, 200));
    expect(client.nodeEvents(TEAM2)).toHaveLength(0);
    roster = [...ROSTER];
  });

  it('keeps a parked unit that is still heard on the map past the stale setting', async () => {
    const start = Date.now();
    manager.setStaleMinutes(10);
    const client = await connect();
    // Parked for 3 hours, still sending a packet every 15 minutes.
    vi.useFakeTimers({ toFake: ['Date'] });
    for (let t = 0; t <= 3 * HOUR; t += 15 * MIN) {
      vi.setSystemTime(start + t);
      offerNodeToTak(manager, rfNode(TEAM1, 'Ab12', start + t));
    }
    vi.useRealTimers();
    await until(() => {
      expect(client.nodeEvents(TEAM1).length).toBeGreaterThanOrEqual(13);
    });
    const last = client.nodeEvents(TEAM1).at(-1)!;
    expectGoodNodeEvent(last, 'TEAM1');
    expect(last.stale).toBe(Math.floor((start + 3 * HOUR) / 1000) * 1000 + 10 * MIN);
  });

  it('drops a unit no longer heard once the stale setting runs out', async () => {
    const start = Date.now();
    manager.setStaleMinutes(10);
    const client = await connect();
    await until(() => {
      expect(client.nodeEvents(TEAM2).length).toBeGreaterThanOrEqual(1);
    });
    client.clear();
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(start + 11 * MIN);
    manager.resendAllNodes();
    vi.useRealTimers();
    // Let any bytes arrive, then confirm TEAM2 was not sent past its stale.
    await new Promise((r) => setTimeout(r, 200));
    expect(client.nodeEvents(TEAM2)).toHaveLength(0);
  });

  it('applies a new stale setting to connected clients at once', async () => {
    const now = Date.now();
    offerNodeToTak(manager, rfNode(TEAM2, 'K9x2', now));
    const client = await connect();
    await until(() => {
      expect(client.nodeEvents(TEAM2).length).toBeGreaterThanOrEqual(1);
    });
    client.clear();
    manager.setStaleMinutes(480);
    await until(() => {
      expect(client.nodeEvents(TEAM2)).toHaveLength(1);
    });
    const e = client.nodeEvents(TEAM2)[0];
    expectGoodNodeEvent(e, 'TEAM2');
    expect(e.stale).toBe(Math.floor(now / 1000) * 1000 + 480 * MIN);
  });

  it('answers a WinTAK ping with a pong that parses on its own', async () => {
    const client = await connect();
    await until(() => {
      expect(splitEvents(client.bytes).length).toBeGreaterThanOrEqual(1);
    });
    client.clear();
    client.socket.write(WINTAK_PING);
    await until(() => {
      expect(client.events().some((e) => e.type === 't-x-c-t-r')).toBe(true);
    });
    const pong = client.events().find((e) => e.type === 't-x-c-t-r')!;
    expect(pong.hasDetail).toBe(true);
    expect(pong.stale).toBeGreaterThan(pong.time);
  });

  it('sends nothing between events that would break the next one', async () => {
    const client = await connect();
    offerNodeToTak(manager, rfNode(TEAM1, 'Ab12', Date.now()));
    client.socket.write(WINTAK_PING);
    await until(() => {
      expect(splitEvents(client.bytes).length).toBeGreaterThanOrEqual(4);
    });
    // Every event must start exactly at its XML declaration.
    for (const e of splitEvents(client.bytes)) expect(e.startsWith('<?xml')).toBe(true);
  });
});

/**
 * WinTAK/ATAK chat over the same real TLS link. A TAK user's one-to-one chat
 * to a listed unit is handed to the app window (the 'chat-to-mesh' event
 * index.ts forwards) to go out over Meshtastic; a failed send comes back to
 * that user as a chat from the unit; and a unit's direct-message reply, saved
 * through db:saveMessage, reaches the user as a chat from the unit. Chats are
 * built as ATAK-CIV GeoChatService builds them.
 */
describe('TAK chat end to end (real TLS client, exact bytes)', () => {
  /** This app's own node number (the command post radio). */
  const SELF = 0x0abc1234;
  const WINTAK_UID = 'S-1-5-21-0000000001-CP';
  const WINTAK2_UID = 'ANDROID-00000000000002';
  /** Channels chosen in the TAK tab; channel 0 (LongFast) is never used. */
  const DM_CHANNEL = { index: 2, name: 'SAR' };
  const GROUP_CHANNEL = { index: 1, name: 'Teams' };

  let manager: TakServerManager;
  let port: number;
  const clients: Client[] = [];
  const requests: TakChatToMesh[] = [];

  /** A one-to-one chat as ATAK sends it (GeoChatService). */
  function geoChat(from: { uid: string; callsign: string }, toUid: string, text: string): string {
    const now = new Date().toISOString();
    const id = `msg-${Math.random().toString(36).slice(2)}`;
    const esc = (v: string) =>
      v.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
    const room = toUid === 'All Chat Rooms';
    return (
      `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
      `<event version="2.0" uid="GeoChat.${from.uid}.${toUid}.${id}" type="b-t-f"` +
      ` time="${now}" start="${now}" stale="${now}" how="h-g-i-g-o">` +
      `<point lat="41.5" lon="-87.1" hae="9999999.0" ce="9999999.0" le="9999999.0"/>` +
      `<detail><__chat parent="RootContactGroup" groupOwner="false" messageId="${id}"` +
      ` chatroom="${toUid}" id="${toUid}" senderCallsign="${esc(from.callsign)}">` +
      `<chatgrp uid0="${from.uid}" uid1="${toUid}" id="${toUid}"/></__chat>` +
      `<link uid="${from.uid}" type="a-f-G-U-C" relation="p-p"/>` +
      `<remarks source="BAO.F.ATAK.${from.uid}"${room ? '' : ` to="${toUid}"`} time="${now}">` +
      `${esc(text)}</remarks><__serverdestination destinations="0.0.0.0:4242:tcp:${from.uid}"/>` +
      `</detail></event>`
    );
  }

  /** A TAK client's own position report (its uid and callsign). */
  function selfReport(uid: string, callsign: string): string {
    const now = new Date().toISOString();
    return (
      `<?xml version="1.0" encoding="UTF-8"?>` +
      `<event version="2.0" uid="${uid}" type="a-f-G-U-C" time="${now}" start="${now}"` +
      ` stale="${now}" how="h-e"><point lat="41.5" lon="-87.1" hae="0" ce="9999999" le="9999999"/>` +
      `<detail><contact callsign="${callsign}" endpoint="*:-1:stcp"/>` +
      `<__group name="Cyan" role="HQ"/></detail></event>`
    );
  }

  interface ParsedChat {
    raw: string;
    uid: string;
    senderUid: string;
    recipientUid: string;
    senderCallsign: string;
    chatId: string;
    remarksTo: string | null;
    text: string;
    stale: number;
    time: number;
  }

  function parseChat(raw: string): ParsedChat {
    const doc = xml.parseFromString(raw, 'application/xml');
    const error = doc.getElementsByTagName('parsererror')[0];
    if (error) throw new Error(`malformed chat: ${error.textContent ?? ''}\n${raw}`);
    const event = doc.documentElement;
    const chat = event.getElementsByTagName('__chat')[0];
    const grp = event.getElementsByTagName('chatgrp')[0];
    const remarks = event.getElementsByTagName('remarks')[0];
    return {
      raw,
      uid: event.getAttribute('uid') ?? '',
      senderUid: grp.getAttribute('uid0') ?? '',
      recipientUid: grp.getAttribute('uid1') ?? '',
      senderCallsign: chat.getAttribute('senderCallsign') ?? '',
      chatId: chat.getAttribute('id') ?? '',
      remarksTo: remarks.getAttribute('to'),
      text: remarks.textContent ?? '',
      time: Date.parse(event.getAttribute('time') ?? ''),
      stale: Date.parse(event.getAttribute('stale') ?? ''),
    };
  }

  function chats(client: Client): ParsedChat[] {
    return splitEvents(client.bytes)
      .filter((e) => e.includes('type="b-t-f"'))
      .map(parseChat);
  }

  async function connect(uid?: string, callsign?: string): Promise<Client> {
    const c = await new Client(port).connected();
    clients.push(c);
    await until(() => {
      expect(manager.getStatus().clientCount).toBe(clients.length);
    });
    if (uid && callsign) c.socket.write(selfReport(uid, callsign));
    return c;
  }

  /** Waits for nothing more to arrive. */
  const settle = () => new Promise((r) => setTimeout(r, 200));

  beforeAll(async () => {
    // The feed tests above remove the settings folder when they finish.
    fs.mkdirSync(userData, { recursive: true });
    manager = new TakServerManager();
    manager.setListedUnitsSource(() => ROSTER);
    manager.on('chat-to-mesh', (r: TakChatToMesh) => requests.push(r));
    manager.setChatBridge([SELF]);
    await manager.start({
      port: 0,
      serverName: 'sarmesh-chat-test',
      requireClientCert: false,
      chatDmChannel: DM_CHANNEL,
      chatGroupChannel: GROUP_CHANNEL,
    } as Parameters<TakServerManager['start']>[0]);
    const server = (manager as unknown as { server: tls.Server }).server;
    port = (server.address() as AddressInfo).port;
  }, 60_000);

  afterEach(async () => {
    requests.length = 0;
    manager.setChatChannels(DM_CHANNEL, GROUP_CHANNEL);
    manager.setListedUnitsSource(() => ROSTER);
    while (clients.length) await clients.pop()!.close();
    await until(() => {
      expect(manager.getStatus().clientCount).toBe(0);
    });
  });

  afterAll(() => {
    manager.stop();
    fs.rmSync(userData, { recursive: true, force: true });
  });

  const CP = { uid: WINTAK_UID, callsign: 'CP-SMITH' };

  it('hands a chat to a listed unit to the window, once, with sender and text', async () => {
    const client = await connect(CP.uid, CP.callsign);
    client.socket.write(geoChat(CP, `MESH-${TEAM1}`, 'Move to grid 4 & hold <here>'));
    await until(() => {
      expect(requests).toHaveLength(1);
    });
    await settle();
    expect(requests).toHaveLength(1);
    expect(requests[0]).toMatchObject({
      kind: 'dm',
      nodeId: TEAM1,
      channel: DM_CHANNEL,
      senderCallsign: 'CP-SMITH',
      text: 'Move to grid 4 & hold <here>',
    });
    // A delivered chat is silent in TAK.
    manager.onChatResult({ requestId: requests[0].requestId, ok: true });
    await settle();
    expect(chats(client)).toHaveLength(0);
  });

  it('tells the TAK user, as a chat from the unit, when the send fails', async () => {
    const client = await connect(CP.uid, CP.callsign);
    client.socket.write(geoChat(CP, `MESH-${TEAM2}`, 'Status?'));
    await until(() => {
      expect(requests).toHaveLength(1);
    });
    manager.onChatResult({
      requestId: requests[0].requestId,
      ok: false,
      error: 'the radio and MQTT are both offline',
    });
    await until(() => {
      expect(chats(client)).toHaveLength(1);
    });
    const c = chats(client)[0];
    expect(c.raw.startsWith('<?xml')).toBe(true);
    expect(c.senderUid).toBe(`MESH-${TEAM2}`);
    expect(c.senderCallsign).toBe('TEAM2');
    expect(c.recipientUid).toBe(WINTAK_UID);
    expect(c.remarksTo).toBe(WINTAK_UID);
    expect(c.text).toBe('[SARMesh] Not sent: the radio and MQTT are both offline');
    expect(c.stale).toBeGreaterThan(c.time);
    // A second result for the same chat changes nothing.
    manager.onChatResult({ requestId: requests[0].requestId, ok: false, error: 'again' });
    await settle();
    expect(chats(client)).toHaveLength(1);
  });

  it('never sends a chat to an unlisted or switched-off unit, and says so', async () => {
    const client = await connect(CP.uid, CP.callsign);
    client.socket.write(geoChat(CP, `MESH-${PUBLIC_MQTT}`, 'hello'));
    client.socket.write(geoChat(CP, `MESH-${OFF_UNIT}`, 'hello'));
    await until(() => {
      expect(chats(client)).toHaveLength(2);
    });
    await settle();
    expect(requests).toHaveLength(0);
    for (const c of chats(client)) {
      expect(c.text).toBe('[SARMesh] Not sent: this unit is not on the tracker list');
      expect(c.recipientUid).toBe(WINTAK_UID);
    }
    expect(chats(client).map((c) => c.senderUid)).toEqual([
      `MESH-${PUBLIC_MQTT}`,
      `MESH-${OFF_UNIT}`,
    ]);
  });

  it('keeps chats to other TAK users and other rooms off the mesh', async () => {
    const client = await connect(CP.uid, CP.callsign);
    client.socket.write(geoChat(CP, WINTAK2_UID, 'hi'));
    client.socket.write(geoChat(CP, 'Cyan', 'team room'));
    client.socket.write(WINTAK_PING);
    await until(() => {
      expect(client.events().some((e) => e.type === 't-x-c-t-r')).toBe(true);
    });
    await settle();
    expect(requests).toHaveLength(0);
    expect(chats(client)).toHaveLength(0);
  });

  it('hands an All Chat Rooms chat to the window as a broadcast on the group channel', async () => {
    const client = await connect(CP.uid, CP.callsign);
    client.socket.write(geoChat(CP, 'All Chat Rooms', 'everyone check in'));
    await until(() => {
      expect(requests).toHaveLength(1);
    });
    await settle();
    expect(requests).toHaveLength(1);
    expect(requests[0]).toMatchObject({
      kind: 'group',
      channel: GROUP_CHANNEL,
      senderCallsign: 'CP-SMITH',
      text: 'everyone check in',
    });
    expect(requests[0].nodeId).toBeUndefined();
    manager.onChatResult({ requestId: requests[0].requestId, ok: false, error: 'no ack' });
    await until(() => {
      expect(chats(client)).toHaveLength(1);
    });
    const c = chats(client)[0];
    expect(c.senderCallsign).toBe('SARMesh');
    expect(c.recipientUid).toBe('All Chat Rooms');
    expect(c.remarksTo).toBeNull();
    expect(c.text).toBe('[SARMesh] Not sent to the mesh: no ack');
  });

  it('sends nothing to the mesh while a chat channel is Off, and says so', async () => {
    manager.setChatChannels(null, null);
    const client = await connect(CP.uid, CP.callsign);
    client.socket.write(geoChat(CP, `MESH-${TEAM1}`, 'Hold'));
    client.socket.write(geoChat(CP, 'All Chat Rooms', 'everyone check in'));
    await until(() => {
      expect(chats(client)).toHaveLength(2);
    });
    await settle();
    expect(requests).toHaveLength(0);
    expect(chats(client).map((c) => c.text)).toEqual([
      "[SARMesh] Not sent: no DM channel is chosen in SARMesh's TAK tab",
      "[SARMesh] Not sent to the mesh: no group chat channel is chosen in SARMesh's TAK tab",
    ]);
    // The choice is saved with the other TAK settings.
    const saved = JSON.parse(fs.readFileSync(path.join(userData, 'tak-settings.json'), 'utf-8'));
    expect(saved).toMatchObject({ chatDmChannel: null, chatGroupChannel: null, port: 0 });
  });

  it("keeps SARMesh's own radio out of Contacts and refuses chats to it", async () => {
    manager.setListedUnitsSource(() => [...ROSTER, listedUnit(SELF, 'CP', 'command-post')]);
    const client = await connect(CP.uid, CP.callsign);
    const now = Date.now();
    offerNodeToTak(manager, rfNode(SELF, 'Cp01', now));
    offerNodeToTak(manager, rfNode(TEAM1, 'Ab12', now));
    await until(() => {
      expect(client.nodeEvents(SELF)).toHaveLength(1);
      expect(client.nodeEvents(TEAM1)).toHaveLength(1);
    });
    // Still on the map under its list callsign, but with no Contacts endpoint.
    expect(client.nodeEvents(SELF)[0].callsign).toBe('CP');
    expect(client.nodeEvents(SELF)[0].endpoint).toBeNull();
    expect(client.nodeEvents(TEAM1)[0].endpoint).toBe('*:-1:stcp');

    client.socket.write(geoChat(CP, `MESH-${SELF}`, 'Hold'));
    await until(() => {
      expect(chats(client)).toHaveLength(1);
    });
    await settle();
    expect(requests).toHaveLength(0);
    expect(chats(client)[0].text).toBe("[SARMesh] Not sent: this is SARMesh's own radio");
  });

  it('says so when the SARMesh window cannot take the chat', async () => {
    const listeners = manager.listeners('chat-to-mesh');
    manager.removeAllListeners('chat-to-mesh');
    try {
      const client = await connect(CP.uid, CP.callsign);
      client.socket.write(geoChat(CP, `MESH-${TEAM1}`, 'anyone?'));
      await until(() => {
        expect(chats(client)).toHaveLength(1);
      });
      expect(chats(client)[0].text).toBe('[SARMesh] Not sent: the SARMesh window is not ready');
    } finally {
      for (const l of listeners) manager.on('chat-to-mesh', l as (r: TakChatToMesh) => void);
    }
  });

  it("sends a unit's reply to the TAK user who wrote to it, and no one else", async () => {
    const cp = await connect(CP.uid, CP.callsign);
    const other = await connect(WINTAK2_UID, 'BASE2');
    cp.socket.write(geoChat(CP, `MESH-${TEAM1}`, 'Report'));
    await until(() => {
      expect(requests).toHaveLength(1);
    });
    const now = Date.now();
    const reply = {
      sender_id: TEAM1,
      to: SELF,
      payload: 'At staging, 4 PAX <ok> & "fine"',
      timestamp: now,
    };
    offerMessageToTak(manager, reply, 1);
    // The same message saved again (heard over RF and MQTT) is not resent.
    offerMessageToTak(manager, reply, 0);
    await until(() => {
      expect(chats(cp)).toHaveLength(1);
    });
    await settle();
    expect(chats(cp)).toHaveLength(1);
    expect(chats(other)).toHaveLength(0);
    const c = chats(cp)[0];
    expect(c.senderUid).toBe(`MESH-${TEAM1}`);
    expect(c.senderCallsign).toBe('TEAM1');
    expect(c.recipientUid).toBe(WINTAK_UID);
    expect(c.chatId).toBe(WINTAK_UID);
    expect(c.text).toBe('At staging, 4 PAX <ok> & "fine"');
  });

  it("keeps a unit's replies with the TAK user whose chat went out, not one that was refused", async () => {
    const cp = await connect(CP.uid, CP.callsign);
    const base2 = await connect(WINTAK2_UID, 'BASE2');
    cp.socket.write(geoChat(CP, `MESH-${TEAM1}`, 'Report'));
    await until(() => {
      expect(requests).toHaveLength(1);
    });
    // BASE2's chat is refused (no DM channel chosen): it never reached the unit.
    manager.setChatChannels(null, GROUP_CHANNEL);
    base2.socket.write(geoChat({ uid: WINTAK2_UID, callsign: 'BASE2' }, `MESH-${TEAM1}`, 'Hi'));
    await until(() => {
      expect(chats(base2)).toHaveLength(1);
    });
    expect(chats(base2)[0].text).toBe(
      "[SARMesh] Not sent: no DM channel is chosen in SARMesh's TAK tab",
    );
    // The window not ready refuses it too.
    manager.setChatChannels(DM_CHANNEL, GROUP_CHANNEL);
    const listeners = manager.listeners('chat-to-mesh');
    manager.removeAllListeners('chat-to-mesh');
    try {
      base2.socket.write(geoChat({ uid: WINTAK2_UID, callsign: 'BASE2' }, `MESH-${TEAM1}`, 'Hi'));
      await until(() => {
        expect(chats(base2)).toHaveLength(2);
      });
    } finally {
      for (const l of listeners) manager.on('chat-to-mesh', l as (r: TakChatToMesh) => void);
    }
    expect(requests).toHaveLength(1);

    offerMessageToTak(
      manager,
      { sender_id: TEAM1, to: SELF, payload: 'Copy, at staging', timestamp: Date.now() },
      1,
    );
    await until(() => {
      expect(chats(cp)).toHaveLength(1);
    });
    await settle();
    expect(chats(cp)[0].text).toBe('Copy, at staging');
    expect(chats(cp)[0].recipientUid).toBe(WINTAK_UID);
    // BASE2 only has its two refusals, not the reply.
    expect(chats(base2)).toHaveLength(2);
  });

  it('sends a reply nobody asked for to every connected TAK user', async () => {
    const known = await connect(WINTAK2_UID, 'BASE2');
    const unknown = await connect();
    offerMessageToTak(
      manager,
      { sender_id: MQTT1, to: SELF, payload: 'E247 needs fuel', timestamp: Date.now() },
      1,
    );
    await until(() => {
      expect(chats(known)).toHaveLength(1);
      expect(chats(unknown)).toHaveLength(1);
    });
    expect(chats(known)[0].recipientUid).toBe(WINTAK2_UID);
    expect(chats(known)[0].senderCallsign).toBe('E247');
    // A client that has not said who it is gets it in All Chat Rooms.
    expect(chats(unknown)[0].recipientUid).toBe('All Chat Rooms');
    expect(chats(unknown)[0].remarksTo).toBeNull();
  });

  it('sends no chat for messages that are not fresh direct replies from a listed unit', async () => {
    const client = await connect(CP.uid, CP.callsign);
    const now = Date.now();
    const base = { sender_id: TEAM1, to: SELF, payload: 'x', timestamp: now };
    offerMessageToTak(manager, { ...base, to: undefined }, 1); // channel message
    offerMessageToTak(manager, { ...base, to: 0xffffffff }, 1); // broadcast
    offerMessageToTak(manager, { ...base, to: 0x0dead001 }, 1); // to another node
    offerMessageToTak(manager, { ...base, sender_id: PUBLIC_MQTT }, 1); // unlisted
    offerMessageToTak(manager, { ...base, sender_id: OFF_UNIT }, 1); // switched off
    offerMessageToTak(manager, { ...base, viaStoreForward: true }, 1); // history
    offerMessageToTak(manager, { ...base, timestamp: now - 11 * MIN }, 1); // old
    offerMessageToTak(manager, { ...base, emoji: 0x1f44d }, 1); // reaction
    offerMessageToTak(manager, { ...base, sender_id: SELF }, 1); // our own send
    client.socket.write(WINTAK_PING);
    await until(() => {
      expect(client.events().some((e) => e.type === 't-x-c-t-r')).toBe(true);
    });
    await settle();
    expect(chats(client)).toHaveLength(0);
  });

  it("shows a listed unit's broadcast on the group channel in every TAK user's All Chat Rooms", async () => {
    const cp = await connect(CP.uid, CP.callsign);
    const other = await connect(WINTAK2_UID, 'BASE2');
    offerMessageToTak(
      manager,
      {
        sender_id: TEAM2,
        channel: GROUP_CHANNEL.index,
        payload: 'copy, holding',
        timestamp: Date.now(),
      },
      1,
    );
    // The same broadcast saved again (heard over RF and MQTT) is not sent twice.
    offerMessageToTak(
      manager,
      {
        sender_id: TEAM2,
        channel: GROUP_CHANNEL.index,
        payload: 'copy, holding',
        timestamp: Date.now(),
      },
      0,
    );
    await until(() => {
      expect(chats(cp)).toHaveLength(1);
      expect(chats(other)).toHaveLength(1);
    });
    await settle();
    for (const client of [cp, other]) {
      expect(chats(client)).toHaveLength(1);
      const c = chats(client)[0];
      expect(c.raw.startsWith('<?xml')).toBe(true);
      expect(c.senderUid).toBe(`MESH-${TEAM2}`);
      expect(c.senderCallsign).toBe('TEAM2');
      expect(c.recipientUid).toBe('All Chat Rooms');
      expect(c.chatId).toBe('All Chat Rooms');
      expect(c.remarksTo).toBeNull();
      expect(c.text).toBe('copy, holding');
      expect(c.stale).toBeGreaterThan(c.time);
    }
  });

  it('keeps other broadcasts out of All Chat Rooms', async () => {
    const client = await connect(CP.uid, CP.callsign);
    const now = Date.now();
    const base = { sender_id: TEAM1, channel: GROUP_CHANNEL.index, payload: 'x', timestamp: now };
    offerMessageToTak(manager, { ...base, channel: 0 }, 1); // LongFast
    offerMessageToTak(manager, { ...base, channel: DM_CHANNEL.index }, 1); // another channel
    offerMessageToTak(manager, { ...base, sender_id: PUBLIC_MQTT }, 1); // unlisted
    offerMessageToTak(manager, { ...base, sender_id: OFF_UNIT }, 1); // switched off
    offerMessageToTak(manager, { ...base, sender_id: SELF }, 1); // our own broadcast
    offerMessageToTak(manager, { ...base, viaStoreForward: true }, 1); // history
    offerMessageToTak(manager, { ...base, timestamp: now - 11 * MIN }, 1); // old
    offerMessageToTak(manager, { ...base, emoji: 0x1f44d }, 1); // reaction
    client.socket.write(WINTAK_PING);
    await until(() => {
      expect(client.events().some((e) => e.type === 't-x-c-t-r')).toBe(true);
    });
    await settle();
    expect(chats(client)).toHaveLength(0);

    // With the group chat channel Off, nothing goes to All Chat Rooms.
    manager.setChatChannels(DM_CHANNEL, null);
    offerMessageToTak(manager, base, 1);
    await settle();
    expect(chats(client)).toHaveLength(0);
  });

  it('reads chats split across reads or packed together, and keeps answering pings', async () => {
    const client = await connect(CP.uid, CP.callsign);
    const one = geoChat(CP, `MESH-${TEAM1}`, 'part one');
    const two = geoChat(CP, `MESH-${TEAM2}`, 'part two');
    const cut = Math.floor(one.length / 2);
    client.socket.write(one.slice(0, cut));
    await settle();
    client.socket.write(one.slice(cut) + WINTAK_PING + two);
    await until(() => {
      expect(requests).toHaveLength(2);
      expect(client.events().some((e) => e.type === 't-x-c-t-r')).toBe(true);
    });
    expect(requests.map((r) => [r.nodeId, r.text])).toEqual([
      [TEAM1, 'part one'],
      [TEAM2, 'part two'],
    ]);
  });

  it('drops a malformed event without dropping the connection', async () => {
    const client = await connect(CP.uid, CP.callsign);
    client.socket.write('<event type="b-t-f"><detail><remarks>no sender</remarks></event>');
    client.socket.write('<<<garbage>>></event>');
    client.socket.write(WINTAK_PING);
    await until(() => {
      expect(client.events().some((e) => e.type === 't-x-c-t-r')).toBe(true);
    });
    await settle();
    expect(requests).toHaveLength(0);
    expect(manager.getStatus().clientCount).toBe(1);
  });
});
