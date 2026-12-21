import type { MeshDevice } from '@meshtastic/core';
import { describe, expect, it, vi } from 'vitest';

import {
  armMeshtasticLateConfigureRetryableSwallow,
  configureMeshtasticDeviceWithRetry,
  isMeshtasticConfigureRetryableError,
  MESHTASTIC_CONFIGURE_SUPERSEDE_POLL_MS,
  MESHTASTIC_CONFIGURE_SUPERSEDED_MESSAGE,
  resetMeshtasticLateConfigureRetryableSwallowForTests,
  shouldSwallowLateMeshtasticConfigureRetryableRejection,
} from './meshtasticConfigureRetry';

describe('configureMeshtasticDeviceWithRetry', () => {
  it('retries on Packet does not exist then succeeds', async () => {
    vi.useFakeTimers();
    const configure = vi
      .fn<MeshDevice['configure']>()
      .mockRejectedValueOnce(new Error('Packet does not exist'))
      .mockRejectedValueOnce(new Error('Packet does not exist'))
      .mockResolvedValue(0);
    const device = { configure } as unknown as MeshDevice;

    const promise = configureMeshtasticDeviceWithRetry(device, { logTag: 'test' });
    await vi.advanceTimersByTimeAsync(2000);
    await vi.advanceTimersByTimeAsync(4000);
    await promise;

    expect(configure).toHaveBeenCalledTimes(3);
    vi.useRealTimers();
  });

  it('does not retry non-retryable configure errors', async () => {
    const configure = vi.fn().mockRejectedValue(new Error('Permission denied'));
    const device = { configure } as unknown as MeshDevice;

    await expect(configureMeshtasticDeviceWithRetry(device)).rejects.toThrow('Permission denied');
    expect(configure).toHaveBeenCalledTimes(1);
  });

  it('rejects soon after isSuperseded turns true while configure never settles', async () => {
    vi.useFakeTimers();
    try {
      // The SDK clears its queue on a transport drop and configure() stays pending forever.
      const configure = vi.fn<MeshDevice['configure']>(() => new Promise<number>(() => {}));
      const device = { configure } as unknown as MeshDevice;
      let superseded = false;
      const promise = configureMeshtasticDeviceWithRetry(device, {
        isSuperseded: () => superseded,
      });
      const outcome = promise.then(
        () => 'resolved',
        (e: unknown) => (e instanceof Error ? e.message : String(e)),
      );
      await vi.advanceTimersByTimeAsync(5_000);
      superseded = true;
      await vi.advanceTimersByTimeAsync(MESHTASTIC_CONFIGURE_SUPERSEDE_POLL_MS);
      await expect(outcome).resolves.toBe(MESHTASTIC_CONFIGURE_SUPERSEDED_MESSAGE);
      expect(configure).toHaveBeenCalledTimes(1);
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });

  it('resolves normally and stops polling when configure completes', async () => {
    vi.useFakeTimers();
    try {
      const configure = vi.fn<MeshDevice['configure']>(
        () =>
          new Promise<number>((resolve) => {
            setTimeout(() => {
              resolve(0);
            }, 1_000);
          }),
      );
      const device = { configure } as unknown as MeshDevice;
      const isSuperseded = vi.fn(() => false);
      const promise = configureMeshtasticDeviceWithRetry(device, { isSuperseded });
      await vi.advanceTimersByTimeAsync(1_000);
      await expect(promise).resolves.toBeUndefined();
      expect(isSuperseded).toHaveBeenCalled();
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });

  it('does not start configure when already superseded', async () => {
    const configure = vi.fn<MeshDevice['configure']>().mockResolvedValue(0);
    const device = { configure } as unknown as MeshDevice;
    await expect(
      configureMeshtasticDeviceWithRetry(device, { isSuperseded: () => true }),
    ).rejects.toThrow(MESHTASTIC_CONFIGURE_SUPERSEDED_MESSAGE);
    expect(configure).not.toHaveBeenCalled();
  });

  it('isMeshtasticConfigureRetryableError matches SDK message', () => {
    expect(isMeshtasticConfigureRetryableError(new Error('Packet does not exist'))).toBe(true);
    expect(isMeshtasticConfigureRetryableError(new Error('other'))).toBe(false);
  });

  it('late-swallow window is off by default and active only after arm', () => {
    resetMeshtasticLateConfigureRetryableSwallowForTests();
    const err = new Error('Packet does not exist');
    expect(shouldSwallowLateMeshtasticConfigureRetryableRejection(err)).toBe(false);
    armMeshtasticLateConfigureRetryableSwallow(60_000);
    expect(shouldSwallowLateMeshtasticConfigureRetryableRejection(err)).toBe(true);
    expect(shouldSwallowLateMeshtasticConfigureRetryableRejection(new Error('other'))).toBe(false);
    resetMeshtasticLateConfigureRetryableSwallowForTests();
    expect(shouldSwallowLateMeshtasticConfigureRetryableRejection(err)).toBe(false);
  });
});
