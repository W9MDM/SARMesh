import { ipcMain } from 'electron';

import {
  isValidTakStaleMinutes,
  parseTakChatChannel,
  TAK_STALE_MINUTES_MAX,
  TAK_STALE_MINUTES_MIN,
  type TakChatResult,
  type TAKServerStatus,
  type TAKSettings,
} from '../../shared/tak-types';
import { sanitizeLogMessage } from '../log-service';
import type { TakServerManager } from '../tak-server-manager';
import { assertIpcSender } from '../validate-ipc-sender';

export interface TakIpcDeps {
  idleTakStatus: TAKServerStatus;
  ensureTakServerManager: () => Promise<TakServerManager>;
  getTakServerManager: () => TakServerManager | null;
  validateTakSettings: (settings: unknown) => asserts settings is TAKSettings;
}

/** A node number this app may own: a whole number, not 0 and not the broadcast address. */
function isTakSelfNodeId(n: unknown): n is number {
  return typeof n === 'number' && Number.isInteger(n) && n > 0 && n < 0xffffffff;
}

/** Register TAK server IPC handlers (`tak:*`). */
export function registerTakIpcHandlers(deps: TakIpcDeps): void {
  const { idleTakStatus, ensureTakServerManager, getTakServerManager } = deps;
  const validateTakSettings: (settings: unknown) => asserts settings is TAKSettings =
    deps.validateTakSettings;

  ipcMain.handle('tak:start', async (event, settings: unknown) => {
    assertIpcSender(event, 'tak:start');
    try {
      console.debug('[IPC] tak:start');
      validateTakSettings(settings);
      const m = await ensureTakServerManager();
      await m.start(settings);
    } catch (err) {
      console.error(
        '[IPC] tak:start failed:',
        sanitizeLogMessage(err instanceof Error ? err.message : String(err)),
      );
      throw err;
    }
  });

  ipcMain.handle('tak:stop', (event) => {
    assertIpcSender(event, 'tak:stop');
    console.debug('[IPC] tak:stop');
    getTakServerManager()?.stop();
  });

  ipcMain.handle('tak:getStatus', (event) => {
    assertIpcSender(event, 'tak:getStatus');
    return getTakServerManager()?.getStatus() ?? idleTakStatus;
  });

  ipcMain.handle('tak:getSettings', async (event) => {
    assertIpcSender(event, 'tak:getSettings');
    const m = await ensureTakServerManager();
    const saved = m.getSavedSettings();
    if (!saved) return null;
    try {
      validateTakSettings(saved);
      return saved;
    } catch (err) {
      console.warn(
        '[IPC] tak:getSettings: saved settings invalid, using defaults:',
        sanitizeLogMessage(err instanceof Error ? err.message : String(err)),
      );
      return null;
    }
  });

  ipcMain.handle('tak:setStaleMinutes', async (event, minutes: unknown) => {
    assertIpcSender(event, 'tak:setStaleMinutes');
    try {
      if (!isValidTakStaleMinutes(minutes)) {
        throw new Error(
          `tak:setStaleMinutes: minutes must be an integer ${TAK_STALE_MINUTES_MIN}-${TAK_STALE_MINUTES_MAX}`,
        );
      }
      console.debug('[IPC] tak:setStaleMinutes', minutes);
      const m = await ensureTakServerManager();
      m.setStaleMinutes(minutes);
    } catch (err) {
      console.error(
        '[IPC] tak:setStaleMinutes failed:',
        sanitizeLogMessage(err instanceof Error ? err.message : String(err)),
      );
      throw err;
    }
  });

  /**
   * Sets the Meshtastic channels TAK chats go out on: `dm` for chats to one
   * unit, `group` for All Chat Rooms chats. Null turns that kind of chat off.
   */
  ipcMain.handle('tak:setChatChannels', async (event, channels: unknown) => {
    assertIpcSender(event, 'tak:setChatChannels');
    try {
      if (!channels || typeof channels !== 'object') {
        throw new Error('tak:setChatChannels: channels must be an object');
      }
      const c = channels as Record<string, unknown>;
      const dm = parseTakChatChannel(c.dm);
      const group = parseTakChatChannel(c.group);
      if ((c.dm != null && !dm) || (c.group != null && !group)) {
        throw new Error(
          'tak:setChatChannels: each channel must be null or a channel 0-7 with a name',
        );
      }
      console.debug(
        `[IPC] tak:setChatChannels dm=${dm ? dm.index : 'off'} group=${group ? group.index : 'off'}`,
      );
      const m = await ensureTakServerManager();
      m.setChatChannels(dm, group);
    } catch (err) {
      console.error(
        '[IPC] tak:setChatChannels failed:',
        sanitizeLogMessage(err instanceof Error ? err.message : String(err)),
      );
      throw err;
    }
  });

  ipcMain.handle('tak:getConnectedClients', (event) => {
    assertIpcSender(event, 'tak:getConnectedClients');
    return getTakServerManager()?.getConnectedClients() ?? [];
  });

  ipcMain.handle('tak:generateDataPackage', async (event) => {
    assertIpcSender(event, 'tak:generateDataPackage');
    try {
      console.debug('[IPC] tak:generateDataPackage');
      const m = await ensureTakServerManager();
      await m.generateDataPackage();
    } catch (err) {
      console.error(
        '[IPC] tak:generateDataPackage failed:',
        sanitizeLogMessage(err instanceof Error ? err.message : String(err)),
      );
      throw err;
    }
  });

  ipcMain.handle('tak:regenerateCertificates', async (event) => {
    assertIpcSender(event, 'tak:regenerateCertificates');
    try {
      console.debug('[IPC] tak:regenerateCertificates');
      const m = await ensureTakServerManager();
      await m.regenerateCertificates();
    } catch (err) {
      console.error(
        '[IPC] tak:regenerateCertificates failed:',
        sanitizeLogMessage(err instanceof Error ? err.message : String(err)),
      );
      throw err;
    }
  });

  ipcMain.handle('tak:pushNodeUpdate', async (event, node: unknown) => {
    assertIpcSender(event, 'tak:pushNodeUpdate');
    try {
      if (!node || typeof node !== 'object')
        throw new Error('tak:pushNodeUpdate: node must be object');
      const n = node as Record<string, unknown>;
      const nodeId = Number(n.node_id);
      if (!Number.isFinite(nodeId) || nodeId <= 0)
        throw new Error('tak:pushNodeUpdate: invalid node_id');
      const m = await ensureTakServerManager();
      if (!m.getStatus().running) {
        console.debug('[IPC] tak:pushNodeUpdate: TAK server not running, skipping');
        return;
      }
      m.onNodeUpdate(n as Parameters<TakServerManager['onNodeUpdate']>[0]);
    } catch (err) {
      console.error(
        '[IPC] tak:pushNodeUpdate failed:',
        sanitizeLogMessage(err instanceof Error ? err.message : String(err)),
      );
      throw err;
    }
  });

  /**
   * The window can send TAK chats over Meshtastic; `selfNodeIds` are this
   * app's own node numbers (radio, MQTT), so a direct message to one of them
   * from a listed unit is sent on to TAK as a reply.
   */
  ipcMain.handle('tak:setChatBridge', async (event, selfNodeIds: unknown) => {
    assertIpcSender(event, 'tak:setChatBridge');
    try {
      if (!Array.isArray(selfNodeIds) || selfNodeIds.length > 8) {
        throw new Error('tak:setChatBridge: selfNodeIds must be an array of up to 8 node numbers');
      }
      // Reject the call rather than drop bad entries: an all-invalid list
      // would otherwise clear this app's own node numbers, and every unit
      // reply would then be ignored with no error anywhere.
      if (!selfNodeIds.every(isTakSelfNodeId)) {
        throw new Error(
          'tak:setChatBridge: each selfNodeId must be a whole node number from 1 to 4294967294',
        );
      }
      const m = await ensureTakServerManager();
      m.setChatBridge(selfNodeIds);
    } catch (err) {
      console.error(
        '[IPC] tak:setChatBridge failed:',
        sanitizeLogMessage(err instanceof Error ? err.message : String(err)),
      );
      throw err;
    }
  });

  /** How a TAK chat the window sent over Meshtastic ended. */
  ipcMain.handle('tak:chatResult', (event, result: unknown) => {
    assertIpcSender(event, 'tak:chatResult');
    if (!result || typeof result !== 'object') {
      throw new Error('tak:chatResult: result must be an object');
    }
    const r = result as Record<string, unknown>;
    if (typeof r.requestId !== 'string' || r.requestId.length > 64 || typeof r.ok !== 'boolean') {
      throw new Error('tak:chatResult: invalid result');
    }
    const clean: TakChatResult = {
      requestId: r.requestId,
      ok: r.ok,
      ...(typeof r.error === 'string' ? { error: r.error.slice(0, 200) } : {}),
    };
    getTakServerManager()?.onChatResult(clean);
  });
}
