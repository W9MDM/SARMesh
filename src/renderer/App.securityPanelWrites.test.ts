/**
 * Source contract: the Security tab's config writes must reach the ACTIVE protocol's runtime.
 * App used to pick MeshCore's actions whenever capabilities.hasSecurityPanel was true, and that
 * flag is true for Meshtastic too, so on Meshtastic Regenerate Keys / Apply Admin Keys / Apply
 * Settings called MeshCore's no-op setConfig/commitConfig: a success toast and no admin frame.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

import { protocolRecord, selectByProtocol } from './lib/appProtocolSelect';
import { MESHCORE_CAPABILITIES, MESHTASTIC_CAPABILITIES } from './lib/radio/BaseRadioProvider';

const TEST_DIR = import.meta.dirname ?? __dirname;
const SOURCE = readFileSync(join(TEST_DIR, 'App.tsx'), 'utf-8');

describe('App Security tab config writes (regression)', () => {
  it('keys the Security tab writes by protocol: Meshtastic first, MeshCore second', () => {
    expect(SOURCE).toMatch(
      /const securityConfigWritesByProtocol = useMemo\(\s*\(\) =>\s*protocolRecord\(\s*\{\s*setConfig: meshtasticPanelActions\.setConfig,\s*commitConfig: meshtasticPanelActions\.commitConfig,\s*\},\s*\{\s*setConfig: meshcorePanelActions\.setConfig,\s*commitConfig: meshcorePanelActions\.commitConfig,\s*\},\s*\)/,
    );
  });

  it('passes the active protocol entry to SecurityPanel', () => {
    const panel = /<SecurityPanel\b([\s\S]*?)\/>/.exec(SOURCE)?.[1] ?? '';
    expect(panel).toMatch(
      /onSetConfig=\{\s*selectByProtocol\(securityConfigWritesByProtocol, protocol\)\.setConfig\s*\}/,
    );
    expect(panel).toMatch(
      /onCommit=\{\s*selectByProtocol\(securityConfigWritesByProtocol, protocol\)\s*\.commitConfig\s*\}/,
    );
    // The config writes must not be wired straight to one protocol's actions. (MeshCore-only
    // key tools such as onSignData legitimately use meshcorePanelActions behind their own gate.)
    for (const propPattern of [/onSetConfig=\{([\s\S]*?)\}\n/, /onCommit=\{([\s\S]*?)\}\n/]) {
      const value = propPattern.exec(panel)?.[1] ?? '';
      expect(value).toContain('securityConfigWritesByProtocol');
      expect(value).not.toMatch(/meshcorePanelActions|meshtasticPanelActions/);
    }
  });

  it('never chooses between protocol actions on hasSecurityPanel (true for both LoRa stacks)', () => {
    expect(MESHTASTIC_CAPABILITIES.hasSecurityPanel).toBe(true);
    expect(MESHCORE_CAPABILITIES.hasSecurityPanel).toBe(true);
    expect(SOURCE).not.toMatch(/capabilities\.hasSecurityPanel\s*\?/);
  });

  it('selects each protocol its own writer', () => {
    const meshtastic = { setConfig: async () => {}, commitConfig: async () => {} };
    const meshcore = { setConfig: async () => {}, commitConfig: async () => {} };
    const map = protocolRecord(meshtastic, meshcore);
    expect(selectByProtocol(map, 'meshtastic')).toBe(meshtastic);
    expect(selectByProtocol(map, 'meshcore')).toBe(meshcore);
  });
});
