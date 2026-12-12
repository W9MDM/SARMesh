import { describe, expect, it } from 'vitest';

import { meshcoreNodeHash } from './meshcoreNodeHash';
import {
  meshcoreFirmwareSupportsMultibytePathHash,
  meshcoreNormalizeContactOutPathLen,
  meshcorePackPathLenByte,
  meshcorePathHashModeFromSize,
  meshcorePathHashSizeFromMode,
  meshcorePathHashSizeFromTraceFlags,
  meshcorePubkeyPathPrefix,
  meshcoreResolvePathSenderFromBytes,
  meshcoreSplitPathHashSegments,
  meshcoreTraceDataHashLayout,
  meshcoreUnpackPathLenByte,
} from './meshcorePathHash';

describe('meshcorePathHash', () => {
  it('maps mode to hash size bytes', () => {
    expect(meshcorePathHashSizeFromMode(0)).toBe(1);
    expect(meshcorePathHashSizeFromMode(1)).toBe(2);
    expect(meshcorePathHashSizeFromMode(2)).toBe(3);
    expect(meshcorePathHashModeFromSize(2)).toBe(1);
  });

  it('packs and unpacks path_length byte', () => {
    const packed = meshcorePackPathLenByte(5, 2);
    expect(packed).toBe(0x45);
    expect(meshcoreUnpackPathLenByte(packed)).toEqual({
      hopCount: 5,
      hashSizeBytes: 2,
      packed: 0x45,
    });
  });

  it('normalizes contact out_path_len read as signed int8', () => {
    expect(meshcoreNormalizeContactOutPathLen(5)).toBe(5);
    expect(meshcoreNormalizeContactOutPathLen(0x42)).toBe(0x42);
    expect(meshcoreNormalizeContactOutPathLen(-126)).toBe(0x82);
    expect(meshcoreNormalizeContactOutPathLen(-128)).toBe(0x80);
    expect(meshcoreNormalizeContactOutPathLen(-65)).toBe(0xbf);
    expect(meshcoreNormalizeContactOutPathLen(0xbf)).toBe(0xbf);
    // 0xFF (OUT_PATH_UNKNOWN) and reserved hash size 4 map to the app's "unset" value.
    expect(meshcoreNormalizeContactOutPathLen(-1)).toBe(-1);
    expect(meshcoreNormalizeContactOutPathLen(0xff)).toBe(-1);
    expect(meshcoreNormalizeContactOutPathLen(0xc1)).toBe(-1);
  });

  it('rejects hop counts above mode limit', () => {
    expect(() => meshcorePackPathLenByte(33, 2)).toThrow(/exceeds max 32/);
  });

  it('splits multibyte path segments', () => {
    const segs = meshcoreSplitPathHashSegments([0x01, 0x02, 0x03, 0x04], 2);
    expect(segs).toHaveLength(2);
    expect(Array.from(segs.at(0)!)).toEqual([0x01, 0x02]);
    expect(Array.from(segs.at(1)!)).toEqual([0x03, 0x04]);
  });

  it('derives trace layout from pathLen byte and flags', () => {
    const layout = meshcoreTraceDataHashLayout(10, 1);
    expect(layout).toEqual({
      hopCount: 5,
      hashSizeBytes: 2,
      hashByteLength: 10,
      snrByteLength: 6,
    });
    expect(meshcorePathHashSizeFromTraceFlags(1)).toBe(2);
  });

  it('decodes trace flags as 1 << (flags & 3) like firmware', () => {
    expect(meshcorePathHashSizeFromTraceFlags(0)).toBe(1);
    expect(meshcorePathHashSizeFromTraceFlags(2)).toBe(4);
    expect(meshcorePathHashSizeFromTraceFlags(3)).toBe(8);
    expect(meshcoreTraceDataHashLayout(8, 2)).toEqual({
      hopCount: 2,
      hashSizeBytes: 4,
      hashByteLength: 8,
      snrByteLength: 3,
    });
  });

  it('resolves 2-byte path sender from pubkey prefix', () => {
    const pubKey = Uint8Array.from({ length: 32 }, (_, i) => i);
    const nodeId = 42;
    const candidates = [{ node_id: nodeId, last_heard: 1000 }];
    const pubKeyMap = new Map([[nodeId, pubKey]]);
    const pathBytes = [0x00, 0x01];
    expect(meshcoreResolvePathSenderFromBytes(pathBytes, 2, candidates, pubKeyMap)).toBe(nodeId);
  });

  it('resolves 1-byte path hashes from the first pubkey byte, not the node_id fold', () => {
    const realId = 0x01020304;
    const decoyId = 0x9a000000;
    expect(meshcoreNodeHash(realId)).not.toBe(0x9a);
    expect(meshcoreNodeHash(decoyId)).toBe(0x9a);
    const realKey = Uint8Array.from({ length: 32 }, (_, i) => (i === 0 ? 0x9a : i));
    const decoyKey = Uint8Array.from({ length: 32 }, (_, i) => (i === 0 ? 0x11 : i));
    const candidates = [
      { node_id: realId, last_heard: 10 },
      { node_id: decoyId, last_heard: 9999 },
    ];
    const pubKeyMap = new Map([
      [realId, realKey],
      [decoyId, decoyKey],
    ]);
    expect(meshcoreResolvePathSenderFromBytes([0x9a], 1, candidates, pubKeyMap)).toBe(realId);
  });

  it('falls back to the node_id fold for 1-byte hashes when a pubkey is unknown', () => {
    const knownId = 0x01020304;
    const unknownId = 0x9a000000;
    const candidates = [
      { node_id: knownId, last_heard: 10 },
      { node_id: unknownId, last_heard: 20 },
    ];
    const pubKeyMap = new Map([[knownId, Uint8Array.from([0x55, 1, 2, 3])]]);
    expect(meshcoreResolvePathSenderFromBytes([0x9a], 1, candidates, pubKeyMap)).toBe(unknownId);
    expect(meshcoreResolvePathSenderFromBytes([0x55], 1, candidates, pubKeyMap)).toBe(knownId);
  });

  it('extracts pubkey path prefix', () => {
    const pubKey = Uint8Array.from([0xaa, 0xbb, 0xcc, 0xdd]);
    expect(Array.from(meshcorePubkeyPathPrefix(pubKey, 2))).toEqual([0xaa, 0xbb]);
  });

  it('detects firmware v1.14+ for multibyte paths', () => {
    expect(meshcoreFirmwareSupportsMultibytePathHash('1.14.0')).toBe(true);
    expect(meshcoreFirmwareSupportsMultibytePathHash('1.13.9')).toBe(false);
    expect(meshcoreFirmwareSupportsMultibytePathHash(undefined)).toBe(false);
  });
});
