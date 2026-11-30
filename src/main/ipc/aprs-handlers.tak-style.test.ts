// @vitest-environment node
import { describe, expect, it, vi } from 'vitest';

vi.mock('electron', () => ({
  ipcMain: { handle: vi.fn() },
}));

vi.mock('../validate-ipc-sender', () => ({
  assertIpcSender: vi.fn(),
}));

vi.mock('../log-service', async () => {
  const { sanitizeLogMessage } = await import('../sanitize-log-message');
  return { sanitizeLogMessage };
});

import { ipcMain } from 'electron';

import type { AprsTrackedClient } from '../../shared/aprs-types';
import type { AprsBridgeManager } from '../aprs-bridge-manager';
import { registerAprsIpcHandlers } from './aprs-handlers';

/** Calls the aprs:upsertTrackedClient handler and returns what it saved. */
function upsert(client: Record<string, unknown>): AprsTrackedClient {
  vi.mocked(ipcMain.handle).mockClear();
  const upsertTrackedClient = vi.fn((c: AprsTrackedClient) => [c]);
  registerAprsIpcHandlers({
    getAprsBridgeManager: () => ({ upsertTrackedClient }) as unknown as AprsBridgeManager,
  });
  const handler = vi
    .mocked(ipcMain.handle)
    .mock.calls.find(([channel]) => channel === 'aprs:upsertTrackedClient')?.[1] as (
    event: unknown,
    client: unknown,
  ) => unknown;
  handler({}, client);
  return upsertTrackedClient.mock.calls[0][0];
}

const BASE = {
  nodeId: 1111,
  callsign: 'TEAM1',
  trackerType: 'k9-team',
  symbolTable: '/',
  symbolCode: 'p',
  enabled: true,
};

describe('tracker list: TAK color and role', () => {
  it('keeps a TAK color and role from the list', () => {
    const saved = upsert({ ...BASE, takColor: 'Dark Green', takRole: 'K9' });
    expect(saved.takColor).toBe('Dark Green');
    expect(saved.takRole).toBe('K9');
  });

  it('drops an unknown color or role so the defaults apply, keeping the unit', () => {
    const saved = upsert({ ...BASE, takColor: 'Chartreuse', takRole: 'Captain' });
    expect(saved.callsign).toBe('TEAM1');
    expect(saved.takColor).toBeUndefined();
    expect(saved.takRole).toBeUndefined();
  });

  it('loads a list saved before TAK color and role existed', () => {
    const saved = upsert(BASE);
    expect(saved.takColor).toBeUndefined();
    expect(saved.takRole).toBeUndefined();
    expect(saved.trackerType).toBe('k9-team');
  });
});
