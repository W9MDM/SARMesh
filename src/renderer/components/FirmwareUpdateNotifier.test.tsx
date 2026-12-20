import { render, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { clearFirmwareReleaseCache, type FirmwareCheckResult } from '@/renderer/lib/firmwareCheck';
import {
  MESHCORE_CAPABILITIES,
  MESHTASTIC_CAPABILITIES,
  RETICULUM_CAPABILITIES,
} from '@/renderer/lib/radio/BaseRadioProvider';
import type { DeviceState, MeshProtocol } from '@/renderer/lib/types';

import { FirmwareUpdateNotifier } from './FirmwareUpdateNotifier';
import { ToastProvider } from './Toast';

const CAPABILITIES = {
  meshtastic: MESHTASTIC_CAPABILITIES,
  meshcore: MESHCORE_CAPABILITIES,
  reticulum: RETICULUM_CAPABILITIES,
};

function states(meshtastic: Partial<DeviceState>): Record<MeshProtocol, DeviceState> {
  const idle: DeviceState = { status: 'disconnected', myNodeNum: 0, connectionType: null };
  return {
    meshtastic: { ...idle, ...meshtastic },
    meshcore: idle,
    reticulum: idle,
  };
}

function renderNotifier(
  deviceStateByProtocol: Record<MeshProtocol, DeviceState>,
  onResult: (r: FirmwareCheckResult) => void,
) {
  return (
    <ToastProvider>
      <FirmwareUpdateNotifier
        deviceStateByProtocol={deviceStateByProtocol}
        capabilitiesByProtocol={CAPABILITIES}
        activeProtocol="meshtastic"
        onResult={onResult}
      />
    </ToastProvider>
  );
}

describe('FirmwareUpdateNotifier', () => {
  let fetchMock: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    clearFirmwareReleaseCache();
    fetchMock = vi.fn(() =>
      Promise.resolve({
        ok: true,
        status: 200,
        json: () =>
          Promise.resolve({
            tag_name: 'v2.7.26.54e0d8d',
            html_url: 'https://github.com/meshtastic/firmware/releases/tag/v2.7.26.54e0d8d',
          }),
      }),
    );
    vi.stubGlobal('fetch', fetchMock);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    clearFirmwareReleaseCache();
  });

  it('checks once per connection, not on every battery or last-data update', async () => {
    const onResult = vi.fn();
    const configured = { status: 'configured' as const, myNodeNum: 1, firmwareVersion: '2.7.26' };
    const { rerender } = render(renderNotifier(states(configured), onResult));
    await waitFor(() => {
      expect(onResult).toHaveBeenCalledWith(expect.objectContaining({ phase: 'up-to-date' }));
    });

    // Firmware sends own DeviceMetrics every minute; each one is a new state object.
    for (let pct = 90; pct > 80; pct -= 1) {
      rerender(
        renderNotifier(
          states({ ...configured, batteryPercent: pct, lastDataReceived: Date.now() }),
          onResult,
        ),
      );
    }
    await Promise.resolve();

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(
      onResult.mock.calls.filter(([r]) => (r as FirmwareCheckResult).phase === 'checking'),
    ).toHaveLength(1);
  });

  it('reuses the cached answer after a reconnect instead of asking GitHub again', async () => {
    const onResult = vi.fn();
    const configured = { status: 'configured' as const, myNodeNum: 1, firmwareVersion: '2.7.26' };
    const { rerender } = render(renderNotifier(states(configured), onResult));
    await waitFor(() => {
      expect(onResult).toHaveBeenCalledWith(expect.objectContaining({ phase: 'up-to-date' }));
    });

    rerender(renderNotifier(states({ status: 'disconnected' }), onResult));
    onResult.mockClear();
    rerender(renderNotifier(states(configured), onResult));
    await waitFor(() => {
      expect(onResult).toHaveBeenCalledWith(expect.objectContaining({ phase: 'up-to-date' }));
    });

    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('checks again when the radio reports a different firmware version', async () => {
    const onResult = vi.fn();
    const { rerender } = render(
      renderNotifier(
        states({ status: 'configured', myNodeNum: 1, firmwareVersion: '2.7.15' }),
        onResult,
      ),
    );
    await waitFor(() => {
      expect(onResult).toHaveBeenCalledWith(expect.objectContaining({ phase: 'update-available' }));
    });
    onResult.mockClear();
    rerender(
      renderNotifier(
        states({ status: 'configured', myNodeNum: 1, firmwareVersion: '2.7.26' }),
        onResult,
      ),
    );
    await waitFor(() => {
      expect(onResult).toHaveBeenCalledWith(expect.objectContaining({ phase: 'up-to-date' }));
    });
    // The verdict is recomputed for the new version; the release answer is cached.
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});
