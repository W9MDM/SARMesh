import { describe, expect, it, vi } from 'vitest';

import { DEFAULT_APRS_SETTINGS } from '../../shared/aprs-types';

vi.mock('electron', () => ({ ipcMain: { handle: vi.fn() } }));

const handlers = await import('./aprs-handlers');
const validateAprsSettings: typeof handlers.validateAprsSettings = handlers.validateAprsSettings;

describe('validateAprsSettings: CalTopo Desktop block', () => {
  it('accepts the defaults and a configured map', () => {
    expect(() => {
      validateAprsSettings(DEFAULT_APRS_SETTINGS);
    }).not.toThrow();
    expect(() => {
      validateAprsSettings({
        ...DEFAULT_APRS_SETTINGS,
        caltopo: { ...DEFAULT_APRS_SETTINGS.caltopo, mapId: 'BQ4', trackClass: 'Track' },
      });
    }).not.toThrow();
  });

  it('rejects a missing block, a bad port and an unknown track class', () => {
    const missing: Partial<typeof DEFAULT_APRS_SETTINGS> = { ...DEFAULT_APRS_SETTINGS };
    delete missing.caltopo;
    expect(() => {
      validateAprsSettings(missing);
    }).toThrow(/expected an object/);
    expect(() => {
      validateAprsSettings({
        ...DEFAULT_APRS_SETTINGS,
        caltopo: { ...DEFAULT_APRS_SETTINGS.caltopo, port: 70000 },
      });
    }).toThrow(/caltopo\.port out of range/);
    expect(() => {
      validateAprsSettings({
        ...DEFAULT_APRS_SETTINGS,
        caltopo: { ...DEFAULT_APRS_SETTINGS.caltopo, trackClass: 'Polygon' },
      });
    }).toThrow(/trackClass/);
  });

  it.each(['', 'BQ4', 'map_2-B'])('accepts map ID %j (empty means not set up yet)', (mapId) => {
    expect(() => {
      validateAprsSettings({
        ...DEFAULT_APRS_SETTINGS,
        caltopo: { ...DEFAULT_APRS_SETTINGS.caltopo, mapId },
      });
    }).not.toThrow();
  });

  it.each(['BQ4 ', 'BQ4\n', 'AB C', 'a/b', 'x'.repeat(65)])(
    'rejects map ID %j at save, before it can fail at Start',
    (mapId) => {
      expect(() => {
        validateAprsSettings(
          { ...DEFAULT_APRS_SETTINGS, caltopo: { ...DEFAULT_APRS_SETTINGS.caltopo, mapId } },
          'aprs:saveSettings',
        );
      }).toThrow(/^aprs:saveSettings: caltopo\.mapId /);
    },
  );
});
