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
