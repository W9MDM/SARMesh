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
  resolveTakOnlyListedUnits,
  resolveTakStaleMinutes,
  TAK_STALE_MINUTES_MAX,
  TAK_STALE_MINUTES_MIN,
  TAK_TEAM_COLOR_DEFAULT,
  TAK_TEAM_ROLE_DEFAULT,
  type TAKClientInfo,
  type TAKServerStatus,
  type TAKSettings,
  type TakUnitStyle,
} from '../shared/tak-types';
import { getTrackerType } from '../shared/tracker-types';
import { sanitizeLogMessage } from './log-service';
import { type CertBundle, loadOrGenerateCerts, regenerateCerts } from './tak/certificate-manager';
import { meshNodeToCot } from './tak/cot-converter';
import { generateDataPackage } from './tak/data-package';

interface ConnectedClient {
  socket: tls.TLSSocket;
  info: TAKClientInfo;
  buffer: string;
  idleTimer: ReturnType<typeof setTimeout> | null;
}

const NODE_CACHE_MAX_SIZE = 2000;
/** Local ATAK/iTAK connections; cap prevents unbounded TLS client growth. */
const MAX_TAK_CLIENTS = 16;
/** Disconnect idle clients after 24h without inbound data. */
const TAK_CLIENT_IDLE_MS = 24 * 60 * 60 * 1000;

/** Keepalive ping a TAK client sends; the server answers with `t-x-c-t-r`. */
const TAK_PING_RE = /<event\b[^>]*\btype\s*=\s*["']t-x-c-t["']/g;
const TAK_PONG_STALE_MS = 20_000;
/**
 * How often every cached node is re-sent to connected clients. Keeps parked
 * units on the map and restores a marker a TAK user deleted by hand.
 */
export const TAK_RESEND_INTERVAL_MS = 60_000;
const MS_PER_MINUTE = 60_000;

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
    this.settings = {
      ...settings,
      staleMinutes: this.staleMinutes,
      onlyListedUnits: this.onlyListedUnits,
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
        `TAK stale time must be a whole number of minutes, ${TAK_STALE_MINUTES_MIN}–${TAK_STALE_MINUTES_MAX}`,
      );
    }
    this.staleMinutes = minutes;
    if (this.settings) this.settings = { ...this.settings, staleMinutes: minutes };
    const saved = this.getSavedSettings();
    if (saved) {
      fs.writeFileSync(
        this.settingsPath,
        JSON.stringify({ ...saved, staleMinutes: minutes }, null, 2),
      );
    }
    this.resendAllNodes();
  }

  getStaleMinutes(): number {
    return this.staleMinutes;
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
   * Where the tracker list (the APRS roster) comes from. Each unit on it can
   * carry its own TAK marker, team color and role, and when "only listed
   * units" is on, nodes that are not on it are never sent.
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
    const unit = units.get(node.node_id);
    if (this.onlyListedUnits && !unit?.enabled) return null;
    const style: TakUnitStyle | undefined = unit
      ? {
          cotType: getTrackerType(unit.trackerType).cotType,
          color: unit.takColor ?? TAK_TEAM_COLOR_DEFAULT,
          role: unit.takRole ?? TAK_TEAM_ROLE_DEFAULT,
        }
      : undefined;
    return meshNodeToCot(node, { staleMs: this.staleMs, style });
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
      // Discard fully-received CoT events (Phase 5: bidirectional processing),
      // but answer keepalive pings first: ATAK/WinTAK drop and reconnect when
      // their t-x-c-t pings go unanswered.
      const endIdx = client.buffer.lastIndexOf('</event>');
      if (endIdx >= 0) {
        const pings = countTakPings(client.buffer.slice(0, endIdx));
        for (let i = 0; i < pings; i++) {
          try {
            socket.write(buildTakPong());
          } catch {
            // catch-no-log-ok: socket may close mid-reply; 'close' cleans up
          }
        }
        client.buffer = client.buffer.slice(endIdx + 8);
      }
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
}
