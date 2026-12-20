import { randomUUID } from 'crypto';
import { app } from 'electron';
import { EventEmitter } from 'events';
import fs from 'fs';
import path from 'path';
import tls from 'tls';

import type { MeshNode } from '../renderer/lib/types';
import type { AprsTrackedClient } from '../shared/aprs-types';
import {
  isValidTakStaleMinutes,
  parseTakChatChannel,
  resolveTakOnlyListedUnits,
  resolveTakStaleMinutes,
  TAK_SETTINGS_DEFAULT,
  TAK_STALE_MINUTES_MAX,
  TAK_STALE_MINUTES_MIN,
  TAK_TEAM_COLOR_DEFAULT,
  TAK_TEAM_ROLE_DEFAULT,
  type TakChatChannel,
  type TakChatResult,
  type TakChatToMesh,
  type TAKClientInfo,
  type TakListedUnit,
  type TakMeshChannelMessage,
  type TakMeshDirectMessage,
  type TAKServerStatus,
  type TAKSettings,
} from '../shared/tak-types';
import { MS_PER_MINUTE, MS_PER_SECOND } from '../shared/timeConstants';
import { sanitizeLogMessage } from './log-service';
import { type CertBundle, loadOrGenerateCerts, regenerateCerts } from './tak/certificate-manager';
import { meshNodeToCot } from './tak/cot-converter';
import { generateDataPackage } from './tak/data-package';
import {
  ALL_CHAT_ROOMS,
  buildGeoChat,
  type GeoChatIn,
  parseGeoChat,
  parseSelfReport,
  takeCotEvents,
} from './tak/geochat';

interface ConnectedClient {
  socket: tls.TLSSocket;
  info: TAKClientInfo;
  buffer: string;
  idleTimer: ReturnType<typeof setTimeout> | null;
  /** The TAK user's own uid and callsign, once the client has reported them. */
  uid?: string;
  callsign?: string;
}

/** A TAK chat handed to the app window, waiting for its send result. */
interface PendingTakChat {
  /** The unit a direct message went to; missing for an All Chat Rooms chat. */
  nodeId?: number;
  senderUid: string;
  senderCallsign: string;
  timer: ReturnType<typeof setTimeout>;
}

/** A TAK user a unit's reply goes back to. */
interface TakChatPeer {
  uid: string;
  callsign: string;
}

/** TAK uid of a unit, as sent in its position and Contacts events. */
const MESH_UID_RE = /^MESH-(\d{1,10})$/;
/** How long a chat waits for its send result before it is forgotten. */
const TAK_CHAT_PENDING_MS = 10 * MS_PER_MINUTE;
/** A direct message older than this when saved (history, a late sync) is not sent to TAK. */
export const TAK_REPLY_MAX_AGE_MS = 10 * MS_PER_MINUTE;
/** Start of the text of a status chat SARMesh sends to a TAK user. */
export const TAK_CHAT_STATUS_PREFIX = '[SARMesh] ';
/** Sender of status chats about All Chat Rooms chats, which no unit sent. */
const TAK_STATUS_SENDER_UID = 'SARMesh-TAK-Server';
const TAK_STATUS_SENDER_CALLSIGN = 'SARMesh';

const NODE_CACHE_MAX_SIZE = 2000;
/** Most units whose reply recipient (the TAK user who last wrote to them) is kept. */
export const TAK_CHAT_PEERS_MAX = NODE_CACHE_MAX_SIZE;
/** Local ATAK/iTAK connections; cap prevents unbounded TLS client growth. */
const MAX_TAK_CLIENTS = 16;
/** Disconnect idle clients after 24h without inbound data. */
const TAK_CLIENT_IDLE_MS = 24 * 60 * 60 * 1000;

/** Keepalive ping a TAK client sends; the server answers with `t-x-c-t-r`. */
const TAK_PING_RE = /<event\b[^>]*\btype\s*=\s*["']t-x-c-t["']/g;
const TAK_PONG_STALE_MS = 20 * MS_PER_SECOND;
/**
 * How often every cached node is re-sent to connected clients. Keeps parked
 * units on the map and restores a marker a TAK user deleted by hand.
 */
export const TAK_RESEND_INTERVAL_MS = MS_PER_MINUTE;

/** Number of complete `t-x-c-t` ping events in a run of received CoT. */
export function countTakPings(cot: string): number {
  return cot.match(TAK_PING_RE)?.length ?? 0;
}

/** CoT pong (`t-x-c-t-r`), the reply TAK servers send to a client ping. */
export function buildTakPong(now: Date = new Date()): string {
  const time = now.toISOString();
  const stale = new Date(now.getTime() + TAK_PONG_STALE_MS).toISOString();
  return (
    `<?xml version="1.0" encoding="UTF-8"?>` +
    `<event version="2.0" uid="takPong" type="t-x-c-t-r" how="h-g-i-g-o" ` +
    `time="${time}" start="${time}" stale="${stale}">` +
    `<point lat="0.0" lon="0.0" hae="0.0" ce="9999999.0" le="9999999.0"/>` +
    `<detail/></event>`
  );
}

export class TakServerManager extends EventEmitter {
  private server: tls.Server | null = null;
  private clients = new Map<string, ConnectedClient>();
  private settings: TAKSettings | null = null;
  private nodeCache = new Map<number, MeshNode>();
  private certBundle: CertBundle | null = null;
  private _status: TAKServerStatus = { running: false, port: 8089, clientCount: 0 };
  private staleMinutes = resolveTakStaleMinutes(undefined);
  private resendTimer: ReturnType<typeof setInterval> | null = null;
  private onlyListedUnits = resolveTakOnlyListedUnits(undefined);
  private listedUnitsSource: () => readonly AprsTrackedClient[] = () => [];
  /** True once the app window has said it can send TAK chats over Meshtastic. */
  private chatBridgeReady = false;
  /** This app's own Meshtastic node numbers (radio and MQTT); replies are addressed to one. */
  private selfNodeIds = new Set<number>();
  private pendingChats = new Map<string, PendingTakChat>();
  /** For each unit, the TAK user who last sent it a chat. */
  private lastChatPeer = new Map<number, TakChatPeer>();
  /** Channel a TAK chat to one unit goes out on (as a DM); null: not chosen. */
  private chatDmChannel: TakChatChannel | null = null;
  /** Channel an All Chat Rooms chat goes out on (as a broadcast); null: not chosen. */
  private chatGroupChannel: TakChatChannel | null = null;

  private get staleMs(): number {
    return this.staleMinutes * MS_PER_MINUTE;
  }

  private get settingsPath(): string {
    return path.join(app.getPath('userData'), 'tak-settings.json');
  }

  getStatus(): TAKServerStatus {
    return { ...this._status };
  }

  getConnectedClients(): TAKClientInfo[] {
    return Array.from(this.clients.values()).map((c) => ({ ...c.info }));
  }

  async start(settings: TAKSettings): Promise<void> {
    if (this.server) {
      this.stop();
    }

    this.staleMinutes = resolveTakStaleMinutes(settings.staleMinutes);
    this.onlyListedUnits = resolveTakOnlyListedUnits(settings.onlyListedUnits);
    this.chatDmChannel = parseTakChatChannel(settings.chatDmChannel);
    this.chatGroupChannel = parseTakChatChannel(settings.chatGroupChannel);
    this.settings = {
      ...settings,
      staleMinutes: this.staleMinutes,
      onlyListedUnits: this.onlyListedUnits,
      chatDmChannel: this.chatDmChannel,
      chatGroupChannel: this.chatGroupChannel,
    };
    fs.writeFileSync(this.settingsPath, JSON.stringify(this.settings, null, 2));

    try {
      this.certBundle = await loadOrGenerateCerts(settings.serverName);
    } catch (err) {
      const msg = `Certificate generation failed: ${String(err)}`;
      this._status = { running: false, port: settings.port, clientCount: 0, error: msg };
      this.emit('status', this.getStatus());
      throw new Error(msg);
    }

    const serverOptions: tls.TlsOptions = {
      cert: this.certBundle.serverCert,
      key: this.certBundle.serverKey,
      ca: this.certBundle.caCert,
      requestCert: settings.requireClientCert,
      rejectUnauthorized: settings.requireClientCert,
    };

    this.server = tls.createServer(serverOptions, (socket) => {
      this._handleClient(socket);
    });

    this.server.on('error', (err) => {
      const msg = `Server error: ${String(err)}`;
      const safe = sanitizeLogMessage(msg);
      console.error('[TakServer]', safe);
      this._status = { running: false, port: settings.port, clientCount: 0, error: safe };
      this.emit('status', this.getStatus());
      this.emit('error', safe);
    });

    await new Promise<void>((resolve, reject) => {
      this.server!.listen(settings.port, () => {
        this._status = { running: true, port: settings.port, clientCount: 0 };
        this.startResendTimer();
        this.emit('status', this.getStatus());
        console.debug(`[TakServer] Listening on port ${settings.port}`);
        resolve();
      });
      this.server!.once('error', reject);
    });
  }

  stop(): void {
    if (!this.server) return;
    this.stopResendTimer();

    for (const [id, client] of this.clients) {
      this.clearClientIdleTimer(client);
      try {
        client.socket.destroy();
      } catch {
        // catch-no-log-ok: socket may already be closed; destroy error is expected during shutdown
      }
      this.clients.delete(id);
    }

    for (const pending of this.pendingChats.values()) clearTimeout(pending.timer);
    this.pendingChats.clear();

    this.server.close();
    this.server = null;
    this._status = { running: false, port: this.settings?.port ?? 8089, clientCount: 0 };
    this.emit('status', this.getStatus());
    console.debug('[TakServer] Stopped');
  }

  /**
   * Settings last used to start the server, or the saved settings file when
   * the server has not been started this session. Null when neither exists or
   * the file cannot be read.
   */
  getSavedSettings(): TAKSettings | null {
    if (this.settings) return { ...this.settings };
    try {
      if (!fs.existsSync(this.settingsPath)) return null;
      const raw: unknown = JSON.parse(fs.readFileSync(this.settingsPath, 'utf-8'));
      return raw && typeof raw === 'object' ? (raw as TAKSettings) : null;
    } catch (err) {
      console.warn(
        '[TakServer] Could not read saved settings:',
        sanitizeLogMessage(err instanceof Error ? err.message : String(err)),
      );
      return null;
    }
  }

  /**
   * Changes how long nodes stay on TAK maps after they were last heard. Takes
   * effect at once for connected clients, without restarting the server, and
   * is saved with the other TAK settings.
   */
  setStaleMinutes(minutes: number): void {
    if (!isValidTakStaleMinutes(minutes)) {
      throw new Error(
        `TAK stale time must be a whole number of minutes, ${TAK_STALE_MINUTES_MIN}-${TAK_STALE_MINUTES_MAX}`,
      );
    }
    this.staleMinutes = minutes;
    if (this.settings) this.settings = { ...this.settings, staleMinutes: minutes };
    this.saveSettingsChange({ staleMinutes: minutes });
    this.resendAllNodes();
  }

  getStaleMinutes(): number {
    return this.staleMinutes;
  }

  /**
   * Sets the channels TAK chats go out on: `dm` for a chat to one unit (sent
   * as a direct message), `group` for an All Chat Rooms chat (sent as a public
   * broadcast). Null turns that kind of chat off. Takes effect at once and is
   * saved with the other TAK settings.
   */
  setChatChannels(dm: TakChatChannel | null, group: TakChatChannel | null): void {
    this.chatDmChannel = dm ? parseTakChatChannel(dm) : null;
    this.chatGroupChannel = group ? parseTakChatChannel(group) : null;
    const update = { chatDmChannel: this.chatDmChannel, chatGroupChannel: this.chatGroupChannel };
    if (this.settings) this.settings = { ...this.settings, ...update };
    this.saveSettingsChange(update);
  }

  /**
   * Writes `change` into the settings file. On a fresh install, before the
   * server was ever started, there is no file yet: the change is saved on top
   * of TAK_SETTINGS_DEFAULT, so it survives a restart and the file still
   * loads as whole settings (port, server name and the rest).
   */
  private saveSettingsChange(change: Partial<TAKSettings>): void {
    const saved = this.getSavedSettings();
    fs.writeFileSync(
      this.settingsPath,
      JSON.stringify({ ...TAK_SETTINGS_DEFAULT, ...saved, ...change }, null, 2),
    );
  }

  getChatChannels(): { dm: TakChatChannel | null; group: TakChatChannel | null } {
    return { dm: this.chatDmChannel, group: this.chatGroupChannel };
  }

  private startResendTimer(): void {
    this.stopResendTimer();
    this.resendTimer = setInterval(() => {
      this.resendAllNodes();
    }, TAK_RESEND_INTERVAL_MS);
    this.resendTimer.unref?.();
  }

  private stopResendTimer(): void {
    if (this.resendTimer) {
      clearInterval(this.resendTimer);
      this.resendTimer = null;
    }
  }

  /**
   * CoT for every cached node that has a position and is not yet stale.
   * Events are written back to back with nothing between them: each starts
   * with an XML declaration, and a byte before it (such as a newline) makes
   * the event malformed XML, which WinTAK keeps as a bare point with no
   * detail and stale = time.
   */
  private currentCotEvents(): string[] {
    const units = this.listedUnitsById();
    const events: string[] = [];
    for (const node of this.nodeCache.values()) {
      const cot = this.cotFor(node, units);
      if (cot) events.push(cot);
    }
    return events;
  }

  /**
   * Where the tracker list (the APRS roster) comes from. Each unit on it is
   * sent under its list callsign with its own team color and role, as a TAK
   * contact; when "only listed units" is on, nodes not on it are never sent.
   */
  setListedUnitsSource(source: () => readonly AprsTrackedClient[]): void {
    this.listedUnitsSource = source;
  }

  private listedUnitsById(): Map<number, AprsTrackedClient> {
    const units = new Map<number, AprsTrackedClient>();
    let list: readonly AprsTrackedClient[] = [];
    try {
      list = this.listedUnitsSource();
    } catch (err) {
      console.warn('[TakServer] Could not read the tracker list:', sanitizeLogMessage(String(err)));
    }
    for (const unit of list) units.set(unit.nodeId, unit);
    return units;
  }

  /**
   * CoT for one node, or null when it must not be sent: no position, stale,
   * or (with "only listed units" on) not on the tracker list or disabled there.
   */
  private cotFor(node: MeshNode, units: Map<number, AprsTrackedClient>): string | null {
    const entry = units.get(node.node_id);
    const listed = entry?.enabled ? entry : undefined;
    if (this.onlyListedUnits && !listed) return null;
    const unit: TakListedUnit | undefined = listed
      ? {
          callsign: listed.callsign,
          color: listed.takColor ?? TAK_TEAM_COLOR_DEFAULT,
          role: listed.takRole ?? TAK_TEAM_ROLE_DEFAULT,
        }
      : undefined;
    return meshNodeToCot(node, {
      staleMs: this.staleMs,
      unit,
      // SARMesh's own radio stays on the map but out of Contacts: it cannot be chatted with.
      inContacts: !this.selfNodeIds.has(node.node_id),
    });
  }

  /** Re-sends every cached node to every connected client. */
  resendAllNodes(): void {
    if (this.clients.size === 0) return;
    const events = this.currentCotEvents();
    if (events.length === 0) return;
    const data = events.join('');
    for (const [id, client] of this.clients) {
      try {
        client.socket.write(data);
      } catch (err) {
        console.warn(
          `[TakServer] Failed to resend nodes to client ${id}:`,
          sanitizeLogMessage(String(err)),
        );
      }
    }
  }

  private pruneNodeCache(): void {
    if (this.nodeCache.size <= NODE_CACHE_MAX_SIZE) return;
    const sorted = [...this.nodeCache.entries()].sort((a, b) => a[1].last_heard - b[1].last_heard);
    const toRemove = sorted.slice(0, this.nodeCache.size - NODE_CACHE_MAX_SIZE);
    for (const [id] of toRemove) this.nodeCache.delete(id);
  }

  onNodeUpdate(node: Partial<MeshNode> & { node_id: number }): void {
    const existing = this.nodeCache.get(node.node_id) ?? ({} as MeshNode);
    const merged = { ...existing, ...node };
    this.nodeCache.set(node.node_id, merged);
    this.pruneNodeCache();

    if (merged.latitude == null || merged.longitude == null) return;
    if (this.clients.size === 0) return;

    const cot = this.cotFor(merged, this.listedUnitsById());
    if (!cot) return;

    const data = cot;
    for (const [id, client] of this.clients) {
      try {
        client.socket.write(data);
      } catch (err) {
        console.warn(
          `[TakServer] Failed to write to client ${id}:`,
          sanitizeLogMessage(String(err)),
        );
      }
    }
  }

  async generateDataPackage(): Promise<string> {
    if (!this.certBundle || !this.settings) {
      throw new Error('TAK server must be started before generating a data package');
    }
    return generateDataPackage(this.certBundle, this.settings);
  }

  /**
   * Regenerates the TAK server's TLS certificate/key pair.
   *
   * Failure point: `regenerateCerts()` (crypto/fs failure) or the subsequent
   * `start()` (e.g. port bind failure) can throw after `stop()` has already
   * torn down the running server.
   * Fallback: on cert-gen failure, record an explicit error status instead of
   * leaving `{running:false}` unexplained; on restart failure after a
   * successful regen, retry once with the previous (still-valid) certificate
   * bundle so the server doesn't stay down solely because of the new pair.
   * Logging: failures are logged via `console.error`/`console.warn` with
   * sanitized messages before rethrowing, so the IPC caller/UI always learns
   * the concrete cause.
   */
  async regenerateCertificates(): Promise<void> {
    const serverName = this.settings?.serverName ?? 'sarmesh';
    const wasRunning = this._status.running;
    const previousCertBundle = this.certBundle;

    if (wasRunning) this.stop();

    let newCertBundle: CertBundle;
    try {
      newCertBundle = await regenerateCerts(serverName);
    } catch (err) {
      const msg = `Certificate regeneration failed: ${String(err)}`;
      console.error('[TakServer]', sanitizeLogMessage(msg));
      this._status = {
        running: false,
        port: this.settings?.port ?? this._status.port,
        clientCount: 0,
        error: msg,
      };
      this.emit('status', this.getStatus());
      throw err instanceof Error ? err : new Error(msg);
    }
    this.certBundle = newCertBundle;

    if (!wasRunning || !this.settings) return;

    try {
      await this.start(this.settings);
    } catch (startErr) {
      // start() already recorded a stopped+error status for this attempt.
      // Best-effort: fall back to the previous certificate bundle so a bad
      // new cert/key pair doesn't leave the server down when it was running
      // before regeneration was requested.
      if (previousCertBundle) {
        this.certBundle = previousCertBundle;
        try {
          await this.start(this.settings);
          console.warn(
            '[TakServer] Restart with regenerated certificates failed; restored previous certificate bundle and restarted',
          );
          return;
        } catch {
          // catch-no-log-ok: fallback restart failed too; start() already recorded status/error for this attempt
        }
      }
      throw startErr;
    }
  }

  private clearClientIdleTimer(client: ConnectedClient): void {
    if (client.idleTimer) {
      clearTimeout(client.idleTimer);
      client.idleTimer = null;
    }
  }

  private resetClientIdleTimer(id: string, client: ConnectedClient): void {
    this.clearClientIdleTimer(client);
    client.idleTimer = setTimeout(() => {
      console.debug(`[TakServer] Idle timeout disconnect: ${sanitizeLogMessage(id)}`);
      try {
        client.socket.destroy();
      } catch {
        // catch-no-log-ok: socket may already be closed
      }
    }, TAK_CLIENT_IDLE_MS);
  }

  private _handleClient(socket: tls.TLSSocket): void {
    const address = socket.remoteAddress ?? 'unknown';
    if (this.clients.size >= MAX_TAK_CLIENTS) {
      console.warn(
        `[TakServer] Client cap (${MAX_TAK_CLIENTS}) reached; rejecting ${sanitizeLogMessage(address)}`,
      );
      socket.destroy();
      return;
    }

    const id = randomUUID();
    const info: TAKClientInfo = { id, address, connectedAt: Date.now() };
    const client: ConnectedClient = { socket, info, buffer: '', idleTimer: null };
    this.clients.set(id, client);

    this._status = { ...this._status, clientCount: this.clients.size };
    this.emit('client-connected', { ...info });
    this.emit('status', this.getStatus());
    console.debug(`[TakServer] Client connected: ${address} (${id})`);

    // Flush cached node positions to new client
    for (const cot of this.currentCotEvents()) {
      try {
        socket.write(cot);
      } catch {
        // catch-no-log-ok: socket may close between connection and flush; not actionable
      }
    }

    this.resetClientIdleTimer(id, client);

    socket.on('data', (chunk: Buffer) => {
      this.resetClientIdleTimer(id, client);
      client.buffer += chunk.toString('utf-8');
      const { events, rest } = takeCotEvents(client.buffer);
      client.buffer = rest;
      for (const event of events) this.handleClientEvent(client, event);
      // Cap buffer to prevent unbounded growth from malformed data
      if (client.buffer.length > 64 * 1024) {
        client.buffer = '';
      }
    });

    socket.on('close', () => {
      this.clearClientIdleTimer(client);
      this.clients.delete(id);
      this._status = { ...this._status, clientCount: this.clients.size };
      this.emit('client-disconnected', id);
      this.emit('status', this.getStatus());
      console.debug(`[TakServer] Client disconnected: ${address} (${id})`);
    });

    socket.on('error', () => {
      console.warn(`[TakServer] Client socket error ${sanitizeLogMessage(id)}: socket error`);
    });
  }

  /**
   * One complete CoT event from a TAK client. Keepalive pings are answered
   * (ATAK/WinTAK drop and reconnect when their t-x-c-t pings go unanswered),
   * the client's own position report tells us its uid and callsign, and a
   * GeoChat to a listed unit is sent to that unit over Meshtastic. Anything
   * else is ignored.
   */
  private handleClientEvent(client: ConnectedClient, event: string): void {
    if (countTakPings(event) > 0) {
      try {
        client.socket.write(buildTakPong());
      } catch {
        // catch-no-log-ok: socket may close mid-reply; 'close' cleans up
      }
      return;
    }
    const self = parseSelfReport(event);
    if (self) {
      client.uid = self.uid;
      client.callsign = self.callsign;
      return;
    }
    const chat = parseGeoChat(event);
    if (chat) this.handleChatFromTak(client, chat);
  }

  /**
   * A chat from a TAK user. A one-to-one chat to a unit that is on the
   * tracker list and switched on there goes to the mesh as a direct message
   * on the DM channel chosen in the TAK tab; an All Chat Rooms chat goes out
   * as a public broadcast on the chosen group channel. Chats to other rooms,
   * groups or TAK users never go to the mesh. When a chat cannot be sent, the
   * sender gets a chat back saying why.
   */
  private handleChatFromTak(client: ConnectedClient, chat: GeoChatIn): void {
    client.uid ??= chat.senderUid;
    client.callsign ??= chat.senderCallsign;
    const peer: TakChatPeer = { uid: chat.senderUid, callsign: chat.senderCallsign };
    if (chat.recipientUid === ALL_CHAT_ROOMS) {
      this.handleGroupChatFromTak(chat, peer);
      return;
    }
    const match = MESH_UID_RE.exec(chat.recipientUid);
    if (!match) return;
    const nodeId = Number(match[1]);

    if (this.selfNodeIds.has(nodeId)) {
      console.debug(`[TakServer] Chat to SARMesh's own radio ${nodeId} not sent`);
      this.sendChatFromUnit(nodeId, "Not sent: this is SARMesh's own radio", peer);
      return;
    }
    const unit = this.listedUnitsById().get(nodeId);
    if (!unit?.enabled) {
      console.debug(`[TakServer] Chat to unlisted node ${nodeId} not sent`);
      this.sendChatFromUnit(nodeId, 'Not sent: this unit is not on the tracker list', peer);
      return;
    }
    const channel = this.chatDmChannel;
    if (!channel) {
      this.sendChatFromUnit(nodeId, "Not sent: no DM channel is chosen in SARMesh's TAK tab", peer);
      return;
    }
    if (!this.chatBridgeReady || this.listenerCount('chat-to-mesh') === 0) {
      this.sendChatFromUnit(nodeId, 'Not sent: the SARMesh window is not ready', peer);
      return;
    }
    // Only a chat that actually goes to the mesh makes this TAK user the
    // unit's reply recipient; a refused one must not redirect its replies.
    this.rememberChatPeer(nodeId, peer);
    const requestId = this.addPendingChat(peer, nodeId);
    const request: TakChatToMesh = {
      requestId,
      kind: 'dm',
      nodeId,
      channel,
      senderCallsign: chat.senderCallsign,
      text: chat.text,
    };
    console.debug(
      `[TakServer] DM to node ${nodeId} on channel ${channel.index} handed to the window (${requestId})`,
    );
    this.emit('chat-to-mesh', request);
  }

  /**
   * Records `peer` as the TAK user a unit's replies go back to, most recent
   * last. Evicts the oldest entries until the map is within
   * TAK_CHAT_PEERS_MAX, however far over the cap it got.
   */
  private rememberChatPeer(nodeId: number, peer: TakChatPeer): void {
    this.lastChatPeer.delete(nodeId);
    this.lastChatPeer.set(nodeId, peer);
    while (this.lastChatPeer.size > TAK_CHAT_PEERS_MAX) {
      const oldest = this.lastChatPeer.keys().next().value;
      if (oldest === undefined) break;
      this.lastChatPeer.delete(oldest);
    }
  }

  /** An All Chat Rooms chat: a public broadcast on the chosen group channel. */
  private handleGroupChatFromTak(chat: GeoChatIn, peer: TakChatPeer): void {
    const channel = this.chatGroupChannel;
    if (!channel) {
      this.sendStatusToRoom(
        "Not sent to the mesh: no group chat channel is chosen in SARMesh's TAK tab",
        peer,
      );
      return;
    }
    if (!this.chatBridgeReady || this.listenerCount('chat-to-mesh') === 0) {
      this.sendStatusToRoom('Not sent to the mesh: the SARMesh window is not ready', peer);
      return;
    }
    const requestId = this.addPendingChat(peer);
    const request: TakChatToMesh = {
      requestId,
      kind: 'group',
      channel,
      senderCallsign: chat.senderCallsign,
      text: chat.text,
    };
    console.debug(
      `[TakServer] Group chat broadcast on channel ${channel.index} handed to the window (${requestId})`,
    );
    this.emit('chat-to-mesh', request);
  }

  private addPendingChat(peer: TakChatPeer, nodeId?: number): string {
    const requestId = randomUUID();
    const timer = setTimeout(() => {
      this.pendingChats.delete(requestId);
    }, TAK_CHAT_PENDING_MS);
    timer.unref?.();
    this.pendingChats.set(requestId, {
      nodeId,
      senderUid: peer.uid,
      senderCallsign: peer.callsign,
      timer,
    });
    return requestId;
  }

  /**
   * The app window says it can send TAK chats, and which node numbers are
   * this app's own, so a direct message to one of them counts as a reply.
   */
  setChatBridge(selfNodeIds: readonly number[]): void {
    this.chatBridgeReady = true;
    const next = new Set(selfNodeIds.filter((n) => Number.isInteger(n) && n > 0));
    const changed =
      next.size !== this.selfNodeIds.size || [...next].some((n) => !this.selfNodeIds.has(n));
    this.selfNodeIds = next;
    // The own radio's Contacts entry depends on these ids; re-send so it updates.
    if (changed) this.resendAllNodes();
  }

  /**
   * How a chat handed to the window ended. A failure is told to the TAK user
   * who sent it, as a chat from the unit; a delivered chat shows only in
   * SARMesh's own chat.
   */
  onChatResult(result: TakChatResult): void {
    const pending = this.pendingChats.get(result.requestId);
    if (!pending) return;
    clearTimeout(pending.timer);
    this.pendingChats.delete(result.requestId);
    if (result.ok) return;
    const reason = result.error?.trim() || 'send failed';
    const peer: TakChatPeer = { uid: pending.senderUid, callsign: pending.senderCallsign };
    if (pending.nodeId === undefined) {
      console.debug(`[TakServer] Group chat failed: ${sanitizeLogMessage(reason)}`);
      this.sendStatusToRoom(`Not sent to the mesh: ${reason}`, peer);
      return;
    }
    console.debug(
      `[TakServer] Chat to node ${pending.nodeId} failed: ${sanitizeLogMessage(reason)}`,
    );
    this.sendChatFromUnit(pending.nodeId, `Not sent: ${reason}`, peer);
  }

  /**
   * A Meshtastic text message the app just saved. A direct message to this
   * app's own node, from a unit on the tracker list, sent in the last
   * TAK_REPLY_MAX_AGE_MS, goes to TAK as a chat from that unit: to the TAK
   * user who last sent the unit a chat, or to every connected TAK user when
   * no one has.
   */
  onMeshDirectMessage(msg: TakMeshDirectMessage, now: number = Date.now()): void {
    if (!this.selfNodeIds.has(msg.to)) return;
    if (this.selfNodeIds.has(msg.senderId)) return;
    if (!msg.text.trim()) return;
    if (now - msg.timestamp > TAK_REPLY_MAX_AGE_MS) return;
    if (!this.listedUnitsById().get(msg.senderId)?.enabled) return;
    this.deliverChatFromUnit(msg.senderId, msg.text, this.lastChatPeer.get(msg.senderId));
  }

  /**
   * A Meshtastic channel broadcast the app just saved. A broadcast on the
   * group chat channel chosen in the TAK tab, from a unit on the tracker list,
   * sent in the last TAK_REPLY_MAX_AGE_MS, goes to every connected TAK user's
   * All Chat Rooms as a chat from that unit. Broadcasts on other channels,
   * from unlisted nodes or from this app's own nodes never go to TAK.
   */
  onMeshChannelMessage(msg: TakMeshChannelMessage, now: number = Date.now()): void {
    if (msg.channel !== this.chatGroupChannel?.index) return;
    if (this.selfNodeIds.has(msg.senderId)) return;
    if (!msg.text.trim()) return;
    if (now - msg.timestamp > TAK_REPLY_MAX_AGE_MS) return;
    const unit = this.listedUnitsById().get(msg.senderId);
    if (!unit?.enabled) return;
    if (this.clients.size === 0) return;
    const event = buildGeoChat({
      senderUid: `MESH-${msg.senderId}`,
      senderCallsign: unit.callsign || String(msg.senderId),
      recipientUid: ALL_CHAT_ROOMS,
      recipientCallsign: ALL_CHAT_ROOMS,
      text: msg.text,
      messageId: randomUUID(),
      now,
    });
    for (const client of this.clients.values()) {
      try {
        client.socket.write(event);
      } catch (err) {
        console.warn(
          `[TakServer] Failed to send group chat to client ${client.info.id}:`,
          sanitizeLogMessage(String(err)),
        );
      }
    }
  }

  /** A status chat from SARMesh, shown in the TAK user's chat with the unit. */
  private sendChatFromUnit(nodeId: number, text: string, to: TakChatPeer): void {
    this.deliverChatFromUnit(nodeId, `${TAK_CHAT_STATUS_PREFIX}${text}`, to);
  }

  /**
   * A status chat from SARMesh in All Chat Rooms, sent only to the clients
   * the given TAK user is connected on (nothing when that user is gone).
   */
  private sendStatusToRoom(text: string, to: TakChatPeer): void {
    const now = Date.now();
    for (const client of this.clients.values()) {
      if (client.uid !== to.uid) continue;
      const event = buildGeoChat({
        senderUid: TAK_STATUS_SENDER_UID,
        senderCallsign: TAK_STATUS_SENDER_CALLSIGN,
        recipientUid: ALL_CHAT_ROOMS,
        recipientCallsign: ALL_CHAT_ROOMS,
        text: `${TAK_CHAT_STATUS_PREFIX}${text}`,
        messageId: randomUUID(),
        now,
      });
      try {
        client.socket.write(event);
      } catch (err) {
        console.warn(
          `[TakServer] Failed to send status chat to client ${client.info.id}:`,
          sanitizeLogMessage(String(err)),
        );
      }
    }
  }

  /**
   * Sends a chat from a unit to TAK. With `to`, it goes only to the clients
   * that user is connected on; if that user is not connected (or with no
   * `to`), it goes to every connected client, addressed to each client's own
   * user when known, else to All Chat Rooms.
   */
  private deliverChatFromUnit(nodeId: number, text: string, to?: TakChatPeer): void {
    if (this.clients.size === 0) return;
    const unit = this.listedUnitsById().get(nodeId);
    const senderUid = `MESH-${nodeId}`;
    const senderCallsign = unit?.callsign || String(nodeId);
    let targets = [...this.clients.values()].filter((c) => to && c.uid === to.uid);
    if (targets.length === 0) targets = [...this.clients.values()];
    const now = Date.now();
    for (const client of targets) {
      const recipient: TakChatPeer =
        client.uid && client.callsign
          ? { uid: client.uid, callsign: client.callsign }
          : { uid: ALL_CHAT_ROOMS, callsign: ALL_CHAT_ROOMS };
      const event = buildGeoChat({
        senderUid,
        senderCallsign,
        recipientUid: recipient.uid,
        recipientCallsign: recipient.callsign,
        text,
        messageId: randomUUID(),
        now,
      });
      try {
        client.socket.write(event);
      } catch (err) {
        console.warn(
          `[TakServer] Failed to send chat to client ${client.info.id}:`,
          sanitizeLogMessage(String(err)),
        );
      }
    }
  }
}
