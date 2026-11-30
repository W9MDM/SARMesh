import { describe, expect, it } from 'vitest';

import {
  isTakTeamColor,
  isTakTeamRole,
  resolveTakOnlyListedUnits,
  TAK_ONLY_LISTED_UNITS_DEFAULT,
  TAK_SERVER_CONTACT_ENDPOINT,
  TAK_TEAM_COLOR_DEFAULT,
  TAK_TEAM_COLORS,
  TAK_TEAM_MEMBER_COT_TYPE,
  TAK_TEAM_ROLE_DEFAULT,
  TAK_TEAM_ROLES,
} from './tak-types';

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
  it('is off by default (every node is sent), including for settings saved before it existed', () => {
    expect(TAK_ONLY_LISTED_UNITS_DEFAULT).toBe(false);
    expect(resolveTakOnlyListedUnits(undefined)).toBe(false);
    expect(resolveTakOnlyListedUnits('true')).toBe(false);
  });

  it('keeps a saved choice', () => {
    expect(resolveTakOnlyListedUnits(false)).toBe(false);
    expect(resolveTakOnlyListedUnits(true)).toBe(true);
  });
});

describe('TAK constants', () => {
  it('sends every unit as a friendly ground team member', () => {
    expect(TAK_TEAM_MEMBER_COT_TYPE).toBe('a-f-G-U-C');
  });

  it("uses ATAK's endpoint for contacts relayed by a TAK server", () => {
    expect(TAK_SERVER_CONTACT_ENDPOINT).toBe('*:-1:stcp');
  });
});
