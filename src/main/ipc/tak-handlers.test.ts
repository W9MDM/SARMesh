// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('electron', () => ({
  ipcMain: { handle: vi.fn() },
}));

vi.mock('../validate-ipc-sender', () => ({
  assertIpcSender: vi.fn(),
}));

import { assertIpcSender } from '../validate-ipc-sender';
import { registerTakIpcHandlers } from './tak-handlers';

describe('tak-handlers', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('registers tak channels with assertIpcSender', async () => {
    const { ipcMain } = await import('electron');
    const handle = vi.mocked(ipcMain.handle);
    const stop = vi.fn();
    registerTakIpcHandlers({
      idleTakStatus: { status: 'disconnected' } as never,
      ensureTakServerManager: vi.fn(),
      getTakServerManager: () => ({ stop }) as never,
      validateTakSettings: vi.fn(),
    });

    const channels = handle.mock.calls.map((c) => c[0]);
    expect(channels).toEqual(
      expect.arrayContaining([
        'tak:start',
        'tak:stop',
        'tak:getStatus',
        'tak:getSettings',
        'tak:setStaleMinutes',
        'tak:setChatChannels',
        'tak:getConnectedClients',
        'tak:generateDataPackage',
        'tak:regenerateCertificates',
        'tak:pushNodeUpdate',
        'tak:setChatBridge',
        'tak:chatResult',
      ]),
    );

    const stopHandler = handle.mock.calls.find((c) => c[0] === 'tak:stop')?.[1] as (
      event: unknown,
    ) => void;
    const event = {};
    stopHandler(event);
    expect(assertIpcSender).toHaveBeenCalledWith(event, 'tak:stop');
    expect(stop).toHaveBeenCalled();
  });

  it('passes chat results and the chat bridge to the TAK server, validated', async () => {
    const { ipcMain } = await import('electron');
    const handle = vi.mocked(ipcMain.handle);
    const onChatResult = vi.fn();
    const setChatBridge = vi.fn();
    const manager = { onChatResult, setChatBridge };
    registerTakIpcHandlers({
      idleTakStatus: { status: 'disconnected' } as never,
      ensureTakServerManager: vi.fn().mockResolvedValue(manager),
      getTakServerManager: () => manager as never,
      validateTakSettings: vi.fn(),
    });
    const handler = (channel: string) =>
      handle.mock.calls.find((c) => c[0] === channel)?.[1] as (
        event: unknown,
        arg: unknown,
      ) => unknown;
    const event = {};

    await handler('tak:setChatBridge')(event, [0x1234, 0x5678]);
    expect(assertIpcSender).toHaveBeenCalledWith(event, 'tak:setChatBridge');
    expect(setChatBridge).toHaveBeenCalledWith([0x1234, 0x5678]);
    // No node numbers yet (radio not connected) is a valid answer.
    await handler('tak:setChatBridge')(event, []);
    expect(setChatBridge).toHaveBeenLastCalledWith([]);
    setChatBridge.mockClear();
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      await expect(handler('tak:setChatBridge')(event, 'nope')).rejects.toThrow();
      // Any bad entry rejects the whole call; nothing is dropped silently,
      // so an all-invalid list cannot clear this app's own node numbers.
      for (const bad of [[0xffffffff], [0], [-5], ['x'], [1.5], [0x1234, 0xffffffff]]) {
        await expect(handler('tak:setChatBridge')(event, bad)).rejects.toThrow(
          'each selfNodeId must be a whole node number',
        );
      }
      expect(setChatBridge).not.toHaveBeenCalled();
      expect(error).toHaveBeenCalledWith('[IPC] tak:setChatBridge failed:', expect.any(String));
    } finally {
      error.mockRestore();
    }

    handler('tak:chatResult')(event, { requestId: 'r1', ok: false, error: 'x'.repeat(500) });
    expect(assertIpcSender).toHaveBeenCalledWith(event, 'tak:chatResult');
    expect(onChatResult).toHaveBeenCalledWith({
      requestId: 'r1',
      ok: false,
      error: 'x'.repeat(200),
    });
    expect(() => handler('tak:chatResult')(event, { requestId: 5, ok: true })).toThrow();
    expect(() => handler('tak:chatResult')(event, null)).toThrow();
  });

  it('passes chat channel choices to the TAK server, validated', async () => {
    const { ipcMain } = await import('electron');
    const handle = vi.mocked(ipcMain.handle);
    const setChatChannels = vi.fn();
    const manager = { setChatChannels };
    registerTakIpcHandlers({
      idleTakStatus: { status: 'disconnected' } as never,
      ensureTakServerManager: vi.fn().mockResolvedValue(manager),
      getTakServerManager: () => manager as never,
      validateTakSettings: vi.fn(),
    });
    const handler = handle.mock.calls.find((c) => c[0] === 'tak:setChatChannels')?.[1] as (
      event: unknown,
      arg: unknown,
    ) => Promise<unknown>;
    const event = {};
    vi.spyOn(console, 'error').mockImplementation(() => {});

    await handler(event, { dm: { index: 2, name: 'SAR', extra: 1 }, group: null });
    expect(assertIpcSender).toHaveBeenCalledWith(event, 'tak:setChatChannels');
    expect(setChatChannels).toHaveBeenCalledWith({ index: 2, name: 'SAR' }, null);

    await expect(handler(event, { dm: { index: 8, name: 'x' }, group: null })).rejects.toThrow();
    await expect(handler(event, { dm: null, group: { index: 1 } })).rejects.toThrow();
    await expect(handler(event, null)).rejects.toThrow();
    expect(setChatChannels).toHaveBeenCalledTimes(1);
  });
});
