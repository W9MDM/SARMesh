import { create, fromBinary, toBinary } from '@bufbuild/protobuf';
import { Mesh } from '@meshtastic/protobufs';
import { describe, expect, it } from 'vitest';

import { meshtasticOwnerUserInit } from './meshtasticOwnerWrite';

const RENAME = { longName: 'Hebron Relay', shortName: 'HBR', isLicensed: false };

describe('meshtasticOwnerUserInit', () => {
  it("carries the radio's is_unmessagable through a rename", () => {
    const init = meshtasticOwnerUserInit(RENAME, { isUnmessagable: true });
    expect(init.isUnmessagable).toBe(true);

    // Present on the wire (field 9), so firmware keeps the flag instead of clearing it.
    const wire = toBinary(Mesh.UserSchema, create(Mesh.UserSchema, { ...init }));
    const user = fromBinary(Mesh.UserSchema, wire) as { isUnmessagable?: boolean };
    expect(user.isUnmessagable).toBe(true);
  });

  it('lets an explicit value win over the current one', () => {
    expect(
      meshtasticOwnerUserInit({ ...RENAME, isUnmessagable: false }, { isUnmessagable: true })
        .isUnmessagable,
    ).toBe(false);
  });

  it('omits the field when nothing is known, as before', () => {
    expect(meshtasticOwnerUserInit(RENAME, null)).not.toHaveProperty('isUnmessagable');
    expect(meshtasticOwnerUserInit(RENAME, {})).not.toHaveProperty('isUnmessagable');
  });
});
