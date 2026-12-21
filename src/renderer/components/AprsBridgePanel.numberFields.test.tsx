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

function settingsField(name: string): HTMLInputElement {
  const section = screen.getByRole('heading', { name: 'Bridge settings' }).closest('section');
  if (!section) throw new Error('Bridge settings section not found');
  return within(section).getByRole('spinbutton', { name });
}

async function blur(field: HTMLInputElement): Promise<void> {
  await act(async () => {
    fireEvent.blur(field);
    await Promise.resolve();
  });
}

/** Each number field, its saved default, a new value and where it is saved. */
const FIELDS = [
  {
    label: 'Port',
    saved: DEFAULT_APRS_SETTINGS.localServer.port,
    typed: '14590',
    expected: { localServer: expect.objectContaining({ port: 14590 }) as unknown },
    invalid: ['', '0', '70000', '-5'],
  },
  {
    label: 'Minimum seconds between beacons',
    saved: DEFAULT_APRS_SETTINGS.minIntervalSeconds,
    typed: '45',
    expected: { minIntervalSeconds: 45 },
    invalid: ['', '-1', '2.5'],
  },
  {
    label: 'Drop fixes older than (seconds, 0 = never)',
    saved: DEFAULT_APRS_SETTINGS.maxAgeSeconds,
    typed: '1200',
    expected: { maxAgeSeconds: 1200 },
    invalid: ['', '-1', '2.5'],
  },
];

describe('AprsBridgePanel bridge number fields', () => {
  beforeEach(() => {
    saveSettings.mockClear();
  });

  it.each(FIELDS)(
    '$label can be cleared and retyped, and saves on blur',
    async ({ label, saved, typed, expected }) => {
      render(<AprsBridgePanel />);
      const field = settingsField(label);
      expect(field).toHaveValue(saved);

      // Clearing used to snap straight back to a number, so the field could
      // not be emptied to type a new value.
      fireEvent.change(field, { target: { value: '' } });
      expect(field).toHaveValue(null);
      fireEvent.change(field, { target: { value: typed } });
      expect(field).toHaveValue(Number(typed));
      expect(saveSettings).not.toHaveBeenCalled();

      await blur(field);
      expect(saveSettings).toHaveBeenLastCalledWith(expect.objectContaining(expected));
    },
  );

  it.each(FIELDS.flatMap((f) => f.invalid.map((text) => ({ ...f, text }))))(
    '$label reverts $text on blur without saving',
    async ({ label, saved, text }) => {
      render(<AprsBridgePanel />);
      const field = settingsField(label);
      fireEvent.change(field, { target: { value: text } });
      await blur(field);
      expect(saveSettings).not.toHaveBeenCalled();
      expect(field).toHaveValue(saved);
    },
  );

  it('saves 0 seconds, which turns the limit off', async () => {
    render(<AprsBridgePanel />);
    const field = settingsField('Minimum seconds between beacons');
    fireEvent.change(field, { target: { value: '0' } });
    await blur(field);
    expect(saveSettings).toHaveBeenLastCalledWith(
      expect.objectContaining({ minIntervalSeconds: 0 }),
    );
  });

  it('saves nothing when a field is focused and left unchanged', async () => {
    render(<AprsBridgePanel />);
    await blur(settingsField('Port'));
    expect(saveSettings).not.toHaveBeenCalled();
  });

  it('lays the four sink cards out two or four to a row', () => {
    render(<AprsBridgePanel />);
    const card = screen.getByText('CalTopo Desktop', { selector: 'span' }).closest('div');
    const grid = card?.parentElement?.parentElement;
    expect(grid?.children).toHaveLength(4);
    expect(grid?.className).toContain('sm:grid-cols-2');
    expect(grid?.className).toContain('xl:grid-cols-4');
    expect(grid?.className).not.toContain('grid-cols-3');
  });

  it('has no axe violations', async () => {
    const { container } = render(<AprsBridgePanel />);
    hydrateAxeThemeColors(container);
    expect(await axe(container)).toHaveNoViolations();
  });
});
