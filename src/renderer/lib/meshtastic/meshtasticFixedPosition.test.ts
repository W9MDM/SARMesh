import { fromBinary } from '@bufbuild/protobuf';
import { Admin } from '@meshtastic/protobufs';
import { describe, expect, it } from 'vitest';

import {
  buildMeshtasticFixedPosition,
  encodeRemoveFixedPosition,
  encodeSetFixedPosition,
} from './meshtasticFixedPosition';

describe('meshtastic fixed position', () => {
  it('encodes set_fixed_position as an admin message, not a POSITION_APP packet', () => {
    const position = buildMeshtasticFixedPosition(41.4931, -87.0583, 212.6, 1_765_000_000_000);
    const admin = fromBinary(Admin.AdminMessageSchema, encodeSetFixedPosition(position));

    if (admin.payloadVariant.case !== 'setFixedPosition') {
      throw new Error(`expected setFixedPosition, got ${String(admin.payloadVariant.case)}`);
    }
    expect(admin.payloadVariant.value).toMatchObject({
      latitudeI: 414_931_000,
      longitudeI: -870_583_000,
      altitude: 213,
      time: 1_765_000_000,
    });
  });

  it('encodes remove_fixed_position', () => {
    const admin = fromBinary(Admin.AdminMessageSchema, encodeRemoveFixedPosition());
    expect(admin.payloadVariant).toMatchObject({ case: 'removeFixedPosition', value: true });
  });

  it('defaults a missing or non-finite altitude to 0', () => {
    expect(buildMeshtasticFixedPosition(1, 2).altitude).toBe(0);
    expect(buildMeshtasticFixedPosition(1, 2, Number.NaN).altitude).toBe(0);
  });

  it('rejects non-finite coordinates instead of writing 0,0', () => {
    expect(() => buildMeshtasticFixedPosition(Number.NaN, 2)).toThrow(TypeError);
    expect(() => buildMeshtasticFixedPosition(1, Number.POSITIVE_INFINITY)).toThrow(TypeError);
  });
});
