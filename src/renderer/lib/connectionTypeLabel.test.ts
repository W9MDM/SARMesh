import { describe, expect, it } from 'vitest';

import { connectionTypeHeaderLabel } from './connectionTypeLabel';
import { MESHCORE_CAPABILITIES, MESHTASTIC_CAPABILITIES } from './radio/BaseRadioProvider';

describe('connectionTypeHeaderLabel', () => {
  it('names the MeshCore companion socket TCP, not HTTP', () => {
    expect(connectionTypeHeaderLabel('http', MESHCORE_CAPABILITIES.httpConnectionIsTcpSocket)).toBe(
      'TCP',
    );
  });

  it('keeps HTTP for a Meshtastic HTTP link', () => {
    expect(
      connectionTypeHeaderLabel('http', MESHTASTIC_CAPABILITIES.httpConnectionIsTcpSocket),
    ).toBe('HTTP');
  });

  it.each([
    ['ble', 'BLE'],
    ['serial', 'SERIAL'],
    ['tcp', 'TCP'],
  ] as const)('upper-cases %s as before', (type, label) => {
    expect(connectionTypeHeaderLabel(type, false)).toBe(label);
    expect(connectionTypeHeaderLabel(type, true)).toBe(label);
  });
});
