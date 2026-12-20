import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { axe } from 'vitest-axe';

import { DEFAULT_APRS_SETTINGS, IDLE_APRS_STATUS } from '@/shared/aprs-types';

import { hydrateAxeThemeColors } from '../lib/a11yTestHelpers';

const saveSettings = vi.fn(() => Promise.resolve());

vi.mock('../hooks/useAprsBridge', () => ({
  useAprsBridge: () => ({
    status: IDLE_APRS_STATUS,
    settings: DEFAULT_APRS_SETTINGS,
    roster: [],
    recent: [],
    error: null,
    busy: false,
    start: vi.fn(),
    stop: vi.fn(),
    saveSettings,
    upsertClient: vi.fn(),
    removeClient: vi.fn(),
    sendTestBeacon: vi.fn(),
  }),
}));

const { AprsBridgePanel } = await import('./AprsBridgePanel');

describe('AprsBridgePanel CalTopo Desktop output', () => {
  beforeEach(() => {
    saveSettings.mockClear();
  });

  it('defaults to off with the Shape track type', () => {
    render(<AprsBridgePanel />);
    expect(screen.getByRole('checkbox', { name: 'Send to CalTopo Desktop' })).not.toBeChecked();
    expect(screen.getByRole('combobox', { name: 'Track type' })).toHaveValue('Shape');
    expect(screen.getByText('CalTopo Desktop')).toBeInTheDocument();
  });

  it('saves the map ID on blur and the toggle at once', async () => {
    render(<AprsBridgePanel />);
    const mapId = screen.getByRole('textbox', { name: 'Map ID' });
    fireEvent.change(mapId, { target: { value: ' BQ4 ' } });
    await act(async () => {
      fireEvent.blur(mapId);
      await Promise.resolve();
    });
    expect(saveSettings).toHaveBeenLastCalledWith(
      expect.objectContaining({
        caltopo: expect.objectContaining({ mapId: 'BQ4', enabled: false }) as unknown,
      }),
    );

    await act(async () => {
      fireEvent.click(screen.getByRole('checkbox', { name: 'Send to CalTopo Desktop' }));
      await Promise.resolve();
    });
    expect(saveSettings).toHaveBeenLastCalledWith(
      expect.objectContaining({
        // The mocked hook does not store saves, so only the toggle is asserted.
        caltopo: expect.objectContaining({ enabled: true }) as unknown,
      }),
    );
  });

  it('saves a track type change at once', async () => {
    render(<AprsBridgePanel />);
    await act(async () => {
      fireEvent.change(screen.getByRole('combobox', { name: 'Track type' }), {
        target: { value: 'Track' },
      });
      await Promise.resolve();
    });
    expect(saveSettings).toHaveBeenLastCalledWith(
      expect.objectContaining({
        caltopo: expect.objectContaining({ trackClass: 'Track' }) as unknown,
      }),
    );
  });

  it('flags a map ID CalTopo cannot use and does not save it', async () => {
    const { container } = render(<AprsBridgePanel />);
    const mapId = screen.getByRole('textbox', { name: 'Map ID' });
    expect(mapId).toHaveAttribute('aria-invalid', 'false');
    expect(screen.queryByRole('alert')).toBeNull();

    fireEvent.change(mapId, { target: { value: 'AB C' } });
    expect(mapId).toHaveAttribute('aria-invalid', 'true');
    const hint = screen.getByRole('alert');
    expect(hint).toHaveTextContent(/letters, digits, - and _/);
    expect(mapId).toHaveAttribute('aria-describedby', hint.id);
    hydrateAxeThemeColors(container);
    expect(await axe(container)).toHaveNoViolations();

    await act(async () => {
      fireEvent.blur(mapId);
      await Promise.resolve();
    });
    expect(saveSettings).not.toHaveBeenCalled();
  });

  function caltopoPortField(): HTMLInputElement {
    const section = screen
      .getByRole('heading', { name: 'CalTopo Desktop output' })
      .closest('section');
    if (!section) throw new Error('CalTopo section not found');
    return within(section).getByRole('spinbutton', { name: 'Port' });
  }

  it('lets the port be cleared and retyped, saving it on blur', async () => {
    render(<AprsBridgePanel />);
    const port = caltopoPortField();
    expect(port).toHaveValue(8080);

    // Clearing used to snap straight back to 8080, so "8090" became "80808090".
    fireEvent.change(port, { target: { value: '' } });
    expect(port).toHaveValue(null);
    fireEvent.change(port, { target: { value: '8090' } });
    expect(port).toHaveValue(8090);
    expect(saveSettings).not.toHaveBeenCalled();

    await act(async () => {
      fireEvent.blur(port);
      await Promise.resolve();
    });
    expect(saveSettings).toHaveBeenLastCalledWith(
      expect.objectContaining({
        caltopo: expect.objectContaining({ port: 8090 }) as unknown,
      }),
    );
  });

  it.each(['', '0', '70000'])('reverts an invalid port %j on blur without saving', async (text) => {
    render(<AprsBridgePanel />);
    const port = caltopoPortField();
    fireEvent.change(port, { target: { value: text } });
    await act(async () => {
      fireEvent.blur(port);
      await Promise.resolve();
    });
    expect(saveSettings).not.toHaveBeenCalled();
    expect(port).toHaveValue(8080);
  });

  it('has no axe violations', async () => {
    const { container } = render(<AprsBridgePanel />);
    hydrateAxeThemeColors(container);
    expect(await axe(container)).toHaveNoViolations();
  });
});
