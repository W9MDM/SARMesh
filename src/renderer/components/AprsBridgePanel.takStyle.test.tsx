import { fireEvent, render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { axe } from 'vitest-axe';

import type { AprsTrackedClient } from '@/shared/aprs-types';
import { DEFAULT_APRS_SETTINGS, IDLE_APRS_STATUS } from '@/shared/aprs-types';
import { TAK_TEAM_COLORS, TAK_TEAM_ROLES } from '@/shared/tak-types';

import { hydrateAxeThemeColors } from '../lib/a11yTestHelpers';

const roster: AprsTrackedClient[] = [
  {
    nodeId: 0xa1b2c3d4,
    callsign: 'TEAM1',
    trackerType: 'ground-team',
    symbolTable: '/',
    symbolCode: '[',
    enabled: true,
  },
  {
    nodeId: 0x0000beef,
    callsign: 'K9UNIT',
    trackerType: 'k9-team',
    symbolTable: '/',
    symbolCode: 'p',
    enabled: true,
    takColor: 'Red',
    takRole: 'K9',
  },
];

const upsertClient = vi.fn();

vi.mock('../hooks/useAprsBridge', () => ({
  useAprsBridge: () => ({
    status: IDLE_APRS_STATUS,
    settings: DEFAULT_APRS_SETTINGS,
    roster,
    recent: [],
    error: null,
    busy: false,
    start: vi.fn(),
    stop: vi.fn(),
    saveSettings: vi.fn(),
    upsertClient,
    removeClient: vi.fn(),
    sendTestBeacon: vi.fn(),
  }),
}));

const { AprsBridgePanel } = await import('./AprsBridgePanel');

describe('AprsBridgePanel TAK color and role', () => {
  beforeEach(() => {
    upsertClient.mockClear();
  });

  it('shows each unit with its TAK color and role, defaults where none is set', () => {
    render(<AprsBridgePanel />);
    const colors = screen.getAllByRole('combobox', { name: 'TAK color' });
    const roles = screen.getAllByRole('combobox', { name: 'TAK role' });
    expect(colors.map((c) => (c as HTMLSelectElement).value)).toEqual(['Red', 'Cyan']);
    expect(roles.map((r) => (r as HTMLSelectElement).value)).toEqual(['K9', 'Team Member']);
    expect((colors[0] as HTMLSelectElement).options).toHaveLength(TAK_TEAM_COLORS.length);
    expect((roles[0] as HTMLSelectElement).options).toHaveLength(TAK_TEAM_ROLES.length);
  });

  it('saves a changed color and role to the unit', () => {
    render(<AprsBridgePanel />);
    const teamRow = 1; // rows are sorted by callsign: K9UNIT, then TEAM1
    fireEvent.change(screen.getAllByRole('combobox', { name: 'TAK color' })[teamRow], {
      target: { value: 'Dark Blue' },
    });
    expect(upsertClient).toHaveBeenLastCalledWith(
      expect.objectContaining({ callsign: 'TEAM1', takColor: 'Dark Blue' }),
    );
    fireEvent.change(screen.getAllByRole('combobox', { name: 'TAK role' })[teamRow], {
      target: { value: 'Medic' },
    });
    expect(upsertClient).toHaveBeenLastCalledWith(
      expect.objectContaining({ callsign: 'TEAM1', takRole: 'Medic' }),
    );
  });
});

describe('AprsBridgePanel roster row accessibility', () => {
  it('names every roster field for each unit', () => {
    render(<AprsBridgePanel />);
    expect(screen.getAllByRole('textbox', { name: 'Callsign' })).toHaveLength(roster.length);
    expect(screen.getAllByRole('textbox', { name: 'Team' })).toHaveLength(roster.length);
    expect(screen.getAllByRole('combobox', { name: 'Type' })).toHaveLength(roster.length);
    expect(screen.getAllByRole('checkbox', { name: 'On' })).toHaveLength(roster.length);
  });

  it('has no axe violations with units on the roster', async () => {
    const { container } = render(<AprsBridgePanel />);
    hydrateAxeThemeColors(container);
    expect(await axe(container)).toHaveNoViolations();
  });
});
