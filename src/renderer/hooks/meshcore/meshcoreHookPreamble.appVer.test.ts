import { Constants } from '@liamcottle/meshcore.js';
import { describe, expect, it } from 'vitest';

import { MESHCORE_DEVICE_QUERY_APP_VER } from './meshcoreHookPreamble';

describe('MESHCORE_DEVICE_QUERY_APP_VER', () => {
  it('matches the version meshcore.js sends from onConnected, so initConn never downgrades it', () => {
    expect(MESHCORE_DEVICE_QUERY_APP_VER).toBe(Constants.SupportedCompanionProtocolVersion);
  });

  it('is at least 3, so firmware sends the V3 message frames that carry SNR', () => {
    expect(MESHCORE_DEVICE_QUERY_APP_VER).toBeGreaterThanOrEqual(3);
  });
});
