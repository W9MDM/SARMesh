/**
 * `User` fields for an `AdminMessage.set_owner` write.
 *
 * `User.is_unmessagable` is an optional (explicit presence) field, and firmware
 * copies it from every set_owner: a write that leaves it out turns a radio's
 * is_unmessagable off. Infrastructure nodes commonly have it on, so an edit that
 * does not set it carries the radio's current value through.
 */
export interface MeshtasticOwnerFields {
  longName: string;
  shortName: string;
  isLicensed: boolean;
  isUnmessagable?: boolean;
}

export function meshtasticOwnerUserInit(
  owner: MeshtasticOwnerFields,
  current: { isUnmessagable?: boolean } | null | undefined,
): MeshtasticOwnerFields {
  const isUnmessagable = owner.isUnmessagable ?? current?.isUnmessagable;
  return {
    longName: owner.longName,
    shortName: owner.shortName,
    isLicensed: owner.isLicensed,
    ...(isUnmessagable !== undefined && { isUnmessagable }),
  };
}
