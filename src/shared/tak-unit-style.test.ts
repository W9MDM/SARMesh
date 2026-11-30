import { describe, expect, it } from 'vitest';

import {
  isTakTeamColor,
  isTakTeamRole,
  resolveTakOnlyListedUnits,
  TAK_ONLY_LISTED_UNITS_DEFAULT,
  TAK_TEAM_COLOR_DEFAULT,
  TAK_TEAM_COLORS,
  TAK_TEAM_ROLE_DEFAULT,
  TAK_TEAM_ROLES,
} from './tak-types';
import { TRACKER_TYPE_IDS, TRACKER_TYPES } from './tracker-types';

describe('TAK team colors and roles', () => {
  it("lists ATAK's 14 team colors, Cyan by default", () => {
    expect(TAK_TEAM_COLORS).toHaveLength(14);
    expect(new Set(TAK_TEAM_COLORS).size).toBe(14);
    expect(TAK_TEAM_COLOR_DEFAULT).toBe('Cyan');
    expect(isTakTeamColor('Dark Blue')).toBe(true);
    expect(isTakTeamColor('cyan')).toBe(false);
    expect(isTakTeamColor(undefined)).toBe(false);
  });

  it('lists the ATAK team roles, Team Member by default', () => {
    expect(TAK_TEAM_ROLES).toContain('Team Lead');
    expect(TAK_TEAM_ROLES).toContain('HQ');
    expect(TAK_TEAM_ROLES).toContain('Medic');
    expect(TAK_TEAM_ROLES).toContain('K9');
    expect(TAK_TEAM_ROLE_DEFAULT).toBe('Team Member');
    expect(isTakTeamRole('Medic')).toBe(true);
    expect(isTakTeamRole('Captain')).toBe(false);
  });
});

describe('only send listed units', () => {
  it('is on by default, including for settings saved before it existed', () => {
    expect(TAK_ONLY_LISTED_UNITS_DEFAULT).toBe(true);
    expect(resolveTakOnlyListedUnits(undefined)).toBe(true);
    expect(resolveTakOnlyListedUnits('false')).toBe(true);
  });

  it('keeps a saved choice', () => {
    expect(resolveTakOnlyListedUnits(false)).toBe(false);
    expect(resolveTakOnlyListedUnits(true)).toBe(true);
  });
});

describe('TAK marker for each tracker type', () => {
  /** Pinned to MITRE CoTtypes.xml v1.80 entries; a change here is deliberate. */
  const EXPECTED: Record<string, string> = {
    'ground-team': 'a-f-G-U-C',
    'k9-team': 'a-f-G-U-i-s-cwi',
    'hasty-team': 'a-f-G-U-C',
    utv: 'a-f-G-E-V-U',
    vehicle: 'a-f-G-E-V-C',
    truck: 'a-f-G-E-V-U-X',
    ambulance: 'a-f-G-E-V-m',
    helicopter: 'a-f-A-C-H',
    aircraft: 'a-f-A-C-F',
    boat: 'a-f-G-E-V-U-R',
    'command-post': 'a-f-G-I-i-e-icp',
    base: 'a-f-G-I',
    repeater: 'a-f-G-I-U-T-r',
  };

  it('gives every tracker type a friendly CoT type', () => {
    expect(Object.keys(EXPECTED).sort()).toEqual([...TRACKER_TYPE_IDS].sort());
    for (const type of TRACKER_TYPES) {
      expect(type.cotType, type.id).toBe(EXPECTED[type.id]);
      expect(type.cotType.startsWith('a-f-'), type.id).toBe(true);
    }
  });
});
