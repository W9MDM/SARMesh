import {
  MESHCORE_PATH_HASH_MAX_HOPS,
  meshcoreNormalizeContactOutPathLen,
  meshcorePackPathLenByte,
  type MeshcorePathHashMode,
  meshcoreUnpackPathLenByte,
} from '@/shared/meshcorePathHash';
import { withTimeout } from '@/shared/withTimeout';

import type { MeshCoreContactRaw } from './meshcore/meshcoreHookTypes';
import { meshcoreContactOutPathBytesForTrace } from './meshcoreRadioContactPath';
import { meshcoreHashSizeForTraceSeed } from './meshcoreRepeaterTracePath';
import {
  MESHCORE_COORD_SCALE,
  meshcoreContactTypeFromHwModel,
  pubkeyToNodeId,
} from './meshcoreUtils';
import { MESHCORE_ROOM_LOGIN_PATH_SYNC_TIMEOUT_MS } from './timeConstants';
import type { MeshNode } from './types';

/** Companion connection surface needed to push a route before SendLogin. */
export interface MeshcoreRoomLoginPathSyncConn {
  getContacts(): Promise<MeshCoreContactRaw[]>;
  setContactPath(contact: MeshCoreContactRaw, path: number[]): Promise<void>;
  addOrUpdateContact?(
    publicKey: Uint8Array,
    type: number,
    flags: number,
    outPathLen: number,
    outPath: Uint8Array,
    advName: string,
    lastAdvert: number,
    advLat: number,
    advLon: number,
  ): Promise<void>;
  removeContact?(pubKey: Uint8Array): Promise<void>;
}

/**
 * Force companion `ContactInfo.sync_since = 0` so room login requests the ring-buffer catch-up.
 * Firmware only zeroes sync_since on *new* contacts; updates preserve the watermark.
 * Failure point: remove/re-add fails — caller continues login (may still get live posts).
 */
export async function resetMeshcoreRoomCompanionSyncSinceForCatchUp(
  conn: MeshcoreRoomLoginPathSyncConn,
  nodeId: number,
  pubKey: Uint8Array,
  signal?: AbortSignal,
): Promise<'reset' | 'skipped' | 'failed'> {
  const removeContact = conn.removeContact;
  const addOrUpdate = conn.addOrUpdateContact;
  if (!removeContact || !addOrUpdate) return 'skipped';
  if (signal?.aborted) return 'skipped';
  let contact: MeshCoreContactRaw | undefined;
  try {
    const contacts = await withTimeout(
      conn.getContacts(),
      MESHCORE_ROOM_LOGIN_PATH_SYNC_TIMEOUT_MS,
      'meshcoreRoomSyncSinceResetGetContacts',
    );
    contact = findRadioContact(contacts, nodeId);
  } catch {
    // catch-no-log-ok getContacts timeout/failure — caller treats 'failed' and continues login
    return 'failed';
  }
  if (!contact) return 'skipped';
  if (signal?.aborted) return 'skipped';
  const existing = contact;
  try {
    await withTimeout(
      removeContact.call(conn, pubKey),
      MESHCORE_ROOM_LOGIN_PATH_SYNC_TIMEOUT_MS,
      'meshcoreRoomSyncSinceResetRemove',
    );
  } catch (e: unknown) {
    console.warn(
      '[meshcoreRoomLoginPathSync] sync_since catch-up remove failed ' +
        (e instanceof Error ? e.message : String(e)),
    );
    return 'failed';
  }
  const addContact = (): Promise<void> =>
    withTimeout(
      addOrUpdate.call(
        conn,
        pubKey,
        existing.type,
        existing.flags,
        existing.outPathLen ?? 0,
        existing.outPath instanceof Uint8Array ? existing.outPath : new Uint8Array(64),
        existing.advName,
        existing.lastAdvert,
        existing.advLat,
        existing.advLon,
      ),
      MESHCORE_ROOM_LOGIN_PATH_SYNC_TIMEOUT_MS,
      'meshcoreRoomSyncSinceResetAdd',
    );
  // Once remove succeeds, always try to restore the contact (retry once). Do not abort
  // between remove and add — that would drop the room from the companion table.
  try {
    await addContact();
    return 'reset';
  } catch (e: unknown) {
    console.warn(
      '[meshcoreRoomLoginPathSync] sync_since catch-up add failed, retrying restore ' +
        (e instanceof Error ? e.message : String(e)),
    );
    try {
      await addContact();
      return 'reset';
    } catch (e2: unknown) {
      console.warn(
        '[meshcoreRoomLoginPathSync] sync_since catch-up restore failed; contact may be missing ' +
          (e2 instanceof Error ? e2.message : String(e2)),
      );
      return 'failed';
    }
  }
}

function packContactOutPath(path: Uint8Array): Uint8Array {
  const buf = new Uint8Array(64);
  buf.set(path.subarray(0, 64));
  return buf;
}

/** Hash size of the radio contact's stored route, or null when its length is unset (-1 / 0xFF). */
function radioContactRouteHashSize(outPathLen: number | null | undefined): 1 | 2 | 3 | null {
  if (outPathLen == null || !Number.isFinite(outPathLen)) return null;
  const len = meshcoreNormalizeContactOutPathLen(outPathLen);
  if (len < 0) return null;
  return meshcoreUnpackPathLenByte(len).hashSizeBytes;
}

/**
 * `out_path_len` byte for a route pushed to the companion contact table. Firmware reads it packed
 * (low 6 bits = hops, top 2 bits = hash size minus 1), so 2-byte and 3-byte routes are always
 * written as `meshcorePackPathLenByte(bytes / hashSize, hashSize)`. The hash size comes from the
 * radio contact's own length when it has one, else from `routeHashSizeBytes`. 1-byte routes, and
 * bytes that are not a whole number of multi-byte hashes, keep the app's 1-byte form (bytes - 1).
 */
export function meshcoreRoomLoginRouteOutPathLen(
  path: Uint8Array,
  contactOutPathLen: number | null | undefined,
  routeHashSizeBytes?: 1 | 2 | 3,
): number {
  if (path.length === 0) return 0;
  const hashSizeBytes = radioContactRouteHashSize(contactOutPathLen) ?? routeHashSizeBytes ?? 1;
  if (hashSizeBytes > 1 && path.length % hashSizeBytes === 0) {
    const hops = path.length / hashSizeBytes;
    if (hops <= MESHCORE_PATH_HASH_MAX_HOPS[hashSizeBytes]) {
      return meshcorePackPathLenByte(hops, hashSizeBytes);
    }
  }
  return Math.max(0, path.length - 1);
}

async function pushRouteToRadioContact(
  conn: MeshcoreRoomLoginPathSyncConn,
  contact: MeshCoreContactRaw,
  pubKey: Uint8Array,
  path: Uint8Array,
  routeHashSizeBytes?: 1 | 2 | 3,
): Promise<void> {
  // Runtime evidence: setContactPath can hang 25s+ on BLE; addOrUpdateContact is reliable.
  if (conn.addOrUpdateContact) {
    const outPathLen = meshcoreRoomLoginRouteOutPathLen(
      path,
      contact.outPathLen,
      routeHashSizeBytes,
    );
    // Re-add with the radio contact's own type, flags and name: CMD_ADD_UPDATE_CONTACT overwrites
    // them, so a synthetic flags 0 would clear favourite / telemetry / remote-CLI bits.
    await conn.addOrUpdateContact(
      pubKey,
      contact.type,
      contact.flags,
      outPathLen,
      packContactOutPath(path),
      contact.advName,
      contact.lastAdvert,
      contact.advLat,
      contact.advLon,
    );
    return;
  }
  await conn.setContactPath(contact, Array.from(path));
}

/**
 * Route-sync options from what the runtime last saw for a room: its cached radio contact, and a
 * fallback route hash size (last packed contact length, else the companion path hash mode).
 */
export function meshcoreRoomLoginPathSyncOptionsFor(
  nodeId: number,
  radioContactByNode: ReadonlyMap<number, MeshCoreContactRaw>,
  lastRadioContactPathLen: number | null | undefined,
  companionPathHashMode: MeshcorePathHashMode | null | undefined,
): MeshcoreRoomLoginPathSyncOptions {
  return {
    cachedRadioContact: radioContactByNode.get(nodeId),
    routeHashSizeBytes: meshcoreHashSizeForTraceSeed(
      lastRadioContactPathLen ?? null,
      companionPathHashMode,
    ),
  };
}

export interface MeshcoreRoomLoginPathSyncResult {
  synced: boolean;
  pathByteLen: number;
  reason: 'direct' | 'no_path' | 'synced' | 'sync_failed';
  error?: string;
}

function findRadioContact(
  contacts: MeshCoreContactRaw[],
  nodeId: number,
): MeshCoreContactRaw | undefined {
  return contacts.find((c) => pubkeyToNodeId(c.publicKey) === nodeId);
}

/** Same trimming rules as hop inference when firmware reports outPathLen 0 but buffer has route bytes. */
function pathBytesFromRadioContact(contact: MeshCoreContactRaw): Uint8Array {
  return meshcoreContactOutPathBytesForTrace(contact);
}

function buildContactFromNode(
  pubKey: Uint8Array,
  node: Pick<MeshNode, 'long_name' | 'hw_model' | 'last_heard' | 'latitude' | 'longitude'>,
): MeshCoreContactRaw {
  const type = meshcoreContactTypeFromHwModel(node.hw_model) ?? 3;
  const lat =
    node.latitude != null && Number.isFinite(node.latitude)
      ? Math.round(node.latitude * MESHCORE_COORD_SCALE)
      : 0;
  const lon =
    node.longitude != null && Number.isFinite(node.longitude)
      ? Math.round(node.longitude * MESHCORE_COORD_SCALE)
      : 0;
  return {
    publicKey: pubKey,
    type,
    flags: 0,
    advName: node.long_name,
    lastAdvert: node.last_heard,
    advLat: lat,
    advLon: lon,
  };
}

export interface MeshcoreRoomLoginPathSyncOptions {
  /**
   * Last radio contact seen for this room (from getContacts). Lets the fast path push the route
   * without another getContacts while keeping the contact's real type, flags and name.
   */
  cachedRadioContact?: MeshCoreContactRaw;
  /** Hash size of the route bytes when the radio contact's packed length does not say. */
  routeHashSizeBytes?: 1 | 2 | 3;
}

/**
 * Push a known multi-hop route to the companion contact table before SendLogin.
 * Failure point: radio contact has outPathLen 0 while UI shows hops — login never reaches the room.
 * Fallback: skip sync for direct (0-hop) rooms.
 */
export async function syncMeshcoreRoomContactPathBeforeLogin(
  conn: MeshcoreRoomLoginPathSyncConn,
  nodeId: number,
  pubKey: Uint8Array,
  node:
    | Pick<
        MeshNode,
        'long_name' | 'hw_model' | 'hops_away' | 'latitude' | 'longitude' | 'last_heard'
      >
    | undefined,
  outPathFromMap: Uint8Array | undefined,
  loginHopsAway: number,
  runSerialized?: <T>(fn: () => Promise<T>) => Promise<T>,
  options: MeshcoreRoomLoginPathSyncOptions = {},
): Promise<MeshcoreRoomLoginPathSyncResult> {
  const pushWithTimeout = async (
    contact: MeshCoreContactRaw,
    path: Uint8Array,
    label: string,
  ): Promise<void> => {
    const op = () =>
      pushRouteToRadioContact(conn, contact, pubKey, path, options.routeHashSizeBytes);
    if (runSerialized) {
      await withTimeout(runSerialized(op), MESHCORE_ROOM_LOGIN_PATH_SYNC_TIMEOUT_MS, label);
    } else {
      await withTimeout(op(), MESHCORE_ROOM_LOGIN_PATH_SYNC_TIMEOUT_MS, label);
    }
  };
  if (!Number.isFinite(loginHopsAway) || loginHopsAway <= 0) {
    return { synced: false, pathByteLen: 0, reason: 'direct' };
  }

  let path = outPathFromMap && outPathFromMap.length > 0 ? outPathFromMap : new Uint8Array(0);

  // Fast path only with a real radio contact: a synthetic one would overwrite its flags with 0.
  const cachedContact =
    options.cachedRadioContact && pubkeyToNodeId(options.cachedRadioContact.publicKey) === nodeId
      ? options.cachedRadioContact
      : undefined;
  if (path.length > 1 && cachedContact) {
    const contact = cachedContact;
    try {
      await pushWithTimeout(contact, path, 'meshcoreRoomLoginPathSyncFast');
      return { synced: true, pathByteLen: path.length, reason: 'synced' };
    } catch (e: unknown) {
      const error = e instanceof Error ? e.message : String(e);
      console.warn(`[meshcoreRoomLoginPathSync] fast path sync failed ${error}`);
    }
  }

  let contact: MeshCoreContactRaw | undefined;
  try {
    const contacts = await withTimeout(
      conn.getContacts(),
      MESHCORE_ROOM_LOGIN_PATH_SYNC_TIMEOUT_MS,
      'meshcoreRoomLoginPathSyncGetContacts',
    );
    contact = findRadioContact(contacts, nodeId);
    if (path.length === 0 && contact) {
      path = pathBytesFromRadioContact(contact);
    }
  } catch {
    // catch-no-log-ok getContacts timeout/failure — fall back to map/history path below
  }

  if (path.length <= 1 && loginHopsAway > 0) {
    return { synced: false, pathByteLen: path.length, reason: 'no_path' };
  }
  if (path.length === 0) {
    return { synced: false, pathByteLen: 0, reason: 'no_path' };
  }

  if (!contact && node) {
    try {
      const contacts = await withTimeout(
        conn.getContacts(),
        MESHCORE_ROOM_LOGIN_PATH_SYNC_TIMEOUT_MS,
        'meshcoreRoomLoginPathSyncGetContacts2',
      );
      contact =
        findRadioContact(contacts, nodeId) ?? cachedContact ?? buildContactFromNode(pubKey, node);
    } catch {
      // catch-no-log-ok second getContacts failed: cached or synthetic contact is enough to push path
      contact = cachedContact ?? buildContactFromNode(pubKey, node);
    }
  }

  if (!contact) {
    return { synced: false, pathByteLen: path.length, reason: 'no_path' };
  }

  try {
    await pushWithTimeout(contact, path, 'meshcoreRoomLoginPathSyncPush');
    return { synced: true, pathByteLen: path.length, reason: 'synced' };
  } catch (e: unknown) {
    console.warn(
      `[meshcoreRoomLoginPathSync] path push failed ${e instanceof Error ? e.message : String(e)}`,
    );
    const error = e instanceof Error ? e.message : String(e);
    return { synced: false, pathByteLen: path.length, reason: 'sync_failed', error };
  }
}
