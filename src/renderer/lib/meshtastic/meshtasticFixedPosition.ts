/**
 * Fixed position for a Meshtastic radio.
 *
 * Firmware takes a fixed position only through `AdminMessage.set_fixed_position`,
 * which stores the position and turns `position.fixed_position` on in one step;
 * `remove_fixed_position` clears both. A `POSITION_APP` packet from the radio's own
 * client is not a substitute: with `fixed_position` on, firmware keeps only the time
 * from it and drops the coordinates.
 */
import { create, toBinary } from '@bufbuild/protobuf';
import { Admin } from '@meshtastic/protobufs';

/** `Position` fields for `set_fixed_position`, in the firmware's 1e-7 degree integers. */
export interface MeshtasticFixedPosition {
  latitudeI: number;
  longitudeI: number;
  altitude: number;
  time: number;
}

export function buildMeshtasticFixedPosition(
  latitude: number,
  longitude: number,
  altitude?: number,
  nowMs: number = Date.now(),
): MeshtasticFixedPosition {
  if (!Number.isFinite(latitude) || !Number.isFinite(longitude)) {
    throw new TypeError('fixed position needs finite latitude and longitude');
  }
  return {
    latitudeI: Math.round(latitude * 1e7),
    longitudeI: Math.round(longitude * 1e7),
    altitude: altitude !== undefined && Number.isFinite(altitude) ? Math.round(altitude) : 0,
    time: Math.floor(nowMs / 1000),
  };
}

/** `AdminMessage.set_fixed_position` for the given position. */
export function setFixedPositionAdminMessage(position: MeshtasticFixedPosition) {
  return create(Admin.AdminMessageSchema, {
    payloadVariant: { case: 'setFixedPosition', value: { ...position } },
  });
}

/** `AdminMessage.remove_fixed_position`. */
export function removeFixedPositionAdminMessage() {
  return create(Admin.AdminMessageSchema, {
    payloadVariant: { case: 'removeFixedPosition', value: true },
  });
}

/** Wire bytes for a local `set_fixed_position` (ADMIN_APP to self). */
export function encodeSetFixedPosition(position: MeshtasticFixedPosition): Uint8Array {
  return toBinary(Admin.AdminMessageSchema, setFixedPositionAdminMessage(position));
}

/** Wire bytes for a local `remove_fixed_position` (ADMIN_APP to self). */
export function encodeRemoveFixedPosition(): Uint8Array {
  return toBinary(Admin.AdminMessageSchema, removeFixedPositionAdminMessage());
}
