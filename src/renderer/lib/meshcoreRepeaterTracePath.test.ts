import { describe, expect, it } from 'vitest';

import type { MeshCoreContactRaw } from './meshcore/meshcoreHookTypes';
import { meshcoreContactOutPathBytesForTrace } from './meshcoreRadioContactPath';
import {
  computeMeshcoreTracePrimeStrategy,
  evaluateMeshcorePingRouteAbort,
  MESHCORE_CLI_PREEMPT_TRACE_REASON,
  meshcoreDirectRepeaterRelayPubKeys,
  meshcoreIsUsableTraceStoredPath,
  meshcoreRadioContactPathLenSaysMultiHop,
  meshcoreRememberRadioContact,
  meshcoreShouldAbortMultiHopPingNoRoute,
  meshcoreStoredPathLooksLikeFullPubKey,
  meshcoreSynthesizeMultiHopTracePath,
  meshcoreSynthesizeOneHopTracePath,
  meshcoreTraceCancelledForCliPreempt,
  meshcoreTraceDirectRetryEligible,
  meshcoreTraceSegmentCount,
  planMeshcoreRepeaterTraceRoute,
  resolveMeshcoreTraceOutPathSeed,
} from './meshcoreRepeaterTracePath';
import { meshcoreTraceWireRequest } from './meshcoreTracePathMultiplex';
import { meshcoreTracePathLenToHops } from './meshcoreUtils';

function makePubKey(firstByte = 0xab): Uint8Array {
  const key = new Uint8Array(32);
  key[0] = firstByte;
  key[1] = 0xcd;
  return key;
}

describe('meshcoreStoredPathLooksLikeFullPubKey', () => {
  it('detects a 32-byte path that matches the destination pubkey', () => {
    const pubKey = makePubKey();
    expect(meshcoreStoredPathLooksLikeFullPubKey(new Uint8Array(pubKey), pubKey)).toBe(true);
  });

  it('returns false for hash route segments', () => {
    const pubKey = makePubKey();
    expect(meshcoreStoredPathLooksLikeFullPubKey(new Uint8Array([0x11, 0x22]), pubKey)).toBe(false);
  });
});

describe('meshcoreIsUsableTraceStoredPath', () => {
  const pubKey = makePubKey();

  it('allows 1-byte prefix for 0-hop', () => {
    expect(meshcoreIsUsableTraceStoredPath(new Uint8Array([0xab]), 0, pubKey)).toBe(true);
  });

  it('allows full pubkey only for 0-hop (direct-retry send path)', () => {
    expect(meshcoreIsUsableTraceStoredPath(new Uint8Array(pubKey), 0, pubKey)).toBe(true);
    expect(meshcoreIsUsableTraceStoredPath(new Uint8Array(pubKey), 1, pubKey)).toBe(false);
  });

  it('rejects 32-byte paths for multi-hop even when bytes differ from pubkey', () => {
    const oddPath = Uint8Array.from({ length: 32 }, (_, i) => i);
    expect(meshcoreIsUsableTraceStoredPath(oddPath, 1, pubKey)).toBe(false);
  });

  it('rejects path segments shorter than hop count + 1', () => {
    expect(meshcoreIsUsableTraceStoredPath(new Uint8Array([0x11, 0x22]), 1, pubKey)).toBe(true);
    expect(meshcoreIsUsableTraceStoredPath(new Uint8Array([0x11, 0x22]), 2, pubKey)).toBe(false);
    expect(meshcoreIsUsableTraceStoredPath(new Uint8Array([0x11, 0x22, 0x33]), 3, pubKey)).toBe(
      false,
    );
    expect(
      meshcoreIsUsableTraceStoredPath(new Uint8Array([0x11, 0x22, 0x33, 0x44]), 3, pubKey),
    ).toBe(true);
  });
});

describe('planMeshcoreRepeaterTraceRoute', () => {
  const pubKey = makePubKey();

  it('0-hop: uses 1-byte stored prefix and skips route prime', () => {
    const plan = planMeshcoreRepeaterTraceRoute({
      storedPath: new Uint8Array([0xab]),
      hopsAway: 0,
      pubKey,
      radioContactPathLen: 0,
    });
    expect(plan.needsRoutePrime).toBe(false);
    expect(plan.pathTooShort).toBe(true);
    expect(plan.outPathSeed).toEqual(new Uint8Array([0xab]));
  });

  it('0-hop: companion pathHashMode 2-byte used when radioContactPathLen is null', () => {
    const plan = planMeshcoreRepeaterTraceRoute({
      storedPath: undefined,
      hopsAway: 0,
      pubKey,
      radioContactPathLen: null,
      companionPathHashMode: 1,
    });
    expect(plan.outPathSeed).toEqual(pubKey.subarray(0, 2));
    expect(plan.outPathSeedHashSizeBytes).toBe(2);
  });

  it('sizes a stored multi-hop seed from the packed contact length (3-byte, signed int8)', () => {
    const stored = new Uint8Array([0x11, 0x12, 0x13, 0x21, 0x22, 0x23]);
    const plan = planMeshcoreRepeaterTraceRoute({
      storedPath: stored,
      hopsAway: 2,
      pubKey,
      radioContactPathLen: -126,
      companionPathHashMode: 2,
    });
    expect(plan.outPathSeed).toEqual(stored);
    expect(plan.outPathSeedHashSizeBytes).toBe(3);
  });

  it('keeps stored seeds 1-byte when the contact length is plain, whatever the companion mode', () => {
    const stored = new Uint8Array([0x11, 0x22, 0x33]);
    const plan = planMeshcoreRepeaterTraceRoute({
      storedPath: stored,
      hopsAway: 2,
      pubKey,
      radioContactPathLen: 2,
      companionPathHashMode: 2,
    });
    expect(plan.outPathSeedHashSizeBytes).toBe(1);
  });

  it('0-hop: packed contact outPathLen wins over companion pathHashMode', () => {
    const plan = planMeshcoreRepeaterTraceRoute({
      storedPath: undefined,
      hopsAway: 0,
      pubKey,
      radioContactPathLen: 64,
      companionPathHashMode: 0,
    });
    expect(plan.outPathSeed).toEqual(pubKey.subarray(0, 2));
  });

  it('packed outPathLen with hopCount>=1 is radio multi-hop', () => {
    // 0x41 = hopCount 1, 2-byte hashes
    const plan = planMeshcoreRepeaterTraceRoute({
      storedPath: undefined,
      hopsAway: 0,
      pubKey,
      radioContactPathLen: 0x41,
    });
    expect(plan.radioSaysMultiHop).toBe(true);
  });

  it('1-hop: rejects full pubkey in outPath map and requests route prime', () => {
    const plan = planMeshcoreRepeaterTraceRoute({
      storedPath: new Uint8Array(pubKey),
      hopsAway: 1,
      pubKey,
      radioContactPathLen: -1,
    });
    expect(plan.storedPath).toBeUndefined();
    expect(plan.needsRoutePrime).toBe(true);
    expect(plan.pathTooShort).toBe(true);
    expect(plan.uiSaysMultiHop).toBe(true);
    expect(plan.outPathSeed).toEqual(new Uint8Array([0xab]));
  });

  it('1-hop: uses 2-byte hash path from radio without priming', () => {
    const relayPath = new Uint8Array([0x11, 0x22]);
    const plan = planMeshcoreRepeaterTraceRoute({
      storedPath: relayPath,
      hopsAway: 1,
      pubKey,
      radioContactPathLen: 1,
    });
    expect(plan.needsRoutePrime).toBe(false);
    expect(plan.pathTooShort).toBe(false);
    expect(plan.outPathSeed).toEqual(relayPath);
  });

  it('1-hop: prefers path history when map holds invalid full pubkey and radio confirms route', () => {
    const historyPath = new Uint8Array([0xaa, 0xbb]);
    const plan = planMeshcoreRepeaterTraceRoute({
      storedPath: new Uint8Array(pubKey),
      hopsAway: 1,
      pubKey,
      radioContactPathLen: 1,
      pathFromHistory: historyPath,
    });
    expect(plan.storedPath).toEqual(historyPath);
    expect(plan.needsRoutePrime).toBe(false);
    expect(plan.outPathSeed).toEqual(historyPath);
  });

  it('1-hop: ignores path history when radio reports no outbound path', () => {
    const historyPath = new Uint8Array([0xaa, 0xbb]);
    const plan = planMeshcoreRepeaterTraceRoute({
      storedPath: undefined,
      hopsAway: 1,
      pubKey,
      radioContactPathLen: -1,
      pathFromHistory: historyPath,
    });
    expect(plan.storedPath).toBeUndefined();
    expect(plan.needsRoutePrime).toBe(true);
  });
});

describe('meshcoreTraceDirectRetryEligible', () => {
  it('allows direct retry for 0-hop short hash prefixes (1–3 bytes), not full pubkey', () => {
    expect(meshcoreTraceDirectRetryEligible(0, 1)).toBe(true);
    expect(meshcoreTraceDirectRetryEligible(0, 2)).toBe(true);
    expect(meshcoreTraceDirectRetryEligible(0, 3)).toBe(true);
    expect(meshcoreTraceDirectRetryEligible(0, 32)).toBe(false);
    expect(meshcoreTraceDirectRetryEligible(1, 1)).toBe(false);
  });
});

describe('meshcoreTraceCancelledForCliPreempt', () => {
  it('detects 0-hop CLI preempt cancel reasons', () => {
    expect(meshcoreTraceCancelledForCliPreempt(new Error(MESHCORE_CLI_PREEMPT_TRACE_REASON))).toBe(
      true,
    );
    expect(meshcoreTraceCancelledForCliPreempt(new Error('timeout'))).toBe(false);
    expect(meshcoreTraceCancelledForCliPreempt('0-hop CLI preempted stuck ping')).toBe(true);
  });
});

describe('meshcoreRadioContactPathLenSaysMultiHop', () => {
  it('treats plain last-byte-index 0 as direct and 1+ as multi-hop', () => {
    expect(meshcoreRadioContactPathLenSaysMultiHop(0)).toBe(false);
    expect(meshcoreRadioContactPathLenSaysMultiHop(1)).toBe(true);
    expect(meshcoreRadioContactPathLenSaysMultiHop(61)).toBe(true);
  });

  it('unpacks packed path_length bytes (64 = 0 hops / 2-byte hashes)', () => {
    expect(meshcoreRadioContactPathLenSaysMultiHop(64)).toBe(false);
    expect(meshcoreRadioContactPathLenSaysMultiHop(0x41)).toBe(true);
  });

  it('reads 3-byte packed lengths delivered as signed int8', () => {
    expect(meshcoreRadioContactPathLenSaysMultiHop(-126)).toBe(true);
    expect(meshcoreRadioContactPathLenSaysMultiHop(-128)).toBe(false);
    expect(meshcoreRadioContactPathLenSaysMultiHop(-1)).toBe(false);
  });
});

describe('meshcoreShouldAbortMultiHopPingNoRoute', () => {
  it('aborts when radio confirms multi-hop but path bytes are missing', () => {
    expect(meshcoreShouldAbortMultiHopPingNoRoute(true, 1, true, true)).toBe(true);
  });

  it('aborts for UI 1-hop without path when radio does not confirm multi-hop', () => {
    expect(meshcoreShouldAbortMultiHopPingNoRoute(true, 1, true, false)).toBe(true);
  });

  it('aborts for 2+ UI hops without path', () => {
    expect(meshcoreShouldAbortMultiHopPingNoRoute(true, 2, true, false)).toBe(true);
  });

  it('does not abort when a resolved path exists despite pathTooShort plan', () => {
    expect(meshcoreShouldAbortMultiHopPingNoRoute(true, 2, true, true, true)).toBe(false);
  });
});

describe('meshcoreSynthesizeOneHopTracePath', () => {
  it('builds [relayPrefix, destPrefix] from a direct repeater', () => {
    const relay = new Uint8Array(32);
    relay[0] = 0x06;
    const dest = new Uint8Array(32);
    dest[0] = 0x3d;
    expect(meshcoreSynthesizeOneHopTracePath(dest, [relay])).toEqual(new Uint8Array([0x06, 0x3d]));
  });
});

describe('meshcoreDirectRepeaterRelayPubKeys', () => {
  it('returns pubkeys for 0-hop repeaters only', () => {
    const relayKey = new Uint8Array(32);
    relayKey[0] = 0x06;
    const nodes = new Map([
      [1, { hops_away: 0, hw_model: 'Repeater' }],
      [2, { hops_away: 1, hw_model: 'Repeater' }],
      [3, { hops_away: 0, hw_model: 'Room' }],
    ]);
    const pubKeys = new Map([
      [1, relayKey],
      [2, new Uint8Array(32)],
      [3, new Uint8Array(32)],
    ]);
    expect(meshcoreDirectRepeaterRelayPubKeys(nodes, pubKeys, 99)).toEqual([relayKey]);
  });
});

describe('computeMeshcoreTracePrimeStrategy', () => {
  it('returns passive for multi-hop missing path', () => {
    expect(
      computeMeshcoreTracePrimeStrategy({
        needsRoutePrime: true,
        pathTooShort: true,
        hopsAway: 2,
        hasUsableStoredPath: false,
        canSynthesizePath: false,
      }),
    ).toBe('passive');
  });

  it('returns passive for unknown hopsAway when path is missing', () => {
    expect(
      computeMeshcoreTracePrimeStrategy({
        needsRoutePrime: true,
        pathTooShort: true,
        hopsAway: null,
        hasUsableStoredPath: false,
        canSynthesizePath: false,
      }),
    ).toBe('passive');
  });

  it('still passive when synthesis is available but radio path is missing', () => {
    expect(
      computeMeshcoreTracePrimeStrategy({
        needsRoutePrime: true,
        pathTooShort: true,
        hopsAway: 1,
        hasUsableStoredPath: false,
        canSynthesizePath: true,
      }),
    ).toBe('passive');
  });
});

describe('meshcoreSynthesizeMultiHopTracePath', () => {
  it('composes 3-byte path for 2-hop when relay and 2-byte stored path exist', () => {
    const relayKey = new Uint8Array(32);
    relayKey[0] = 0x06;
    const dest = makePubKey(0x3d);
    const destId = 99;
    const nodes = new Map([[1, { hops_away: 0, hw_model: 'Repeater' }]]);
    const pubKeys = new Map([
      [1, relayKey],
      [destId, dest],
    ]);
    const pathByNode = new Map([[destId, new Uint8Array([0x11, 0x3d])]]);
    expect(
      meshcoreSynthesizeMultiHopTracePath({
        destPubKey: dest,
        hopsAway: 2,
        nodes,
        pubKeyByNodeId: pubKeys,
        excludeNodeId: destId,
        pathByNodeId: pathByNode,
      }),
    ).toEqual(new Uint8Array([0x06, 0x11, 0x3d]));
  });
});

describe('resolveMeshcoreTraceOutPathSeed', () => {
  it('returns synthesized path when plan is too short', () => {
    const relayKey = new Uint8Array(32);
    relayKey[0] = 0x06;
    const dest = makePubKey(0x3d);
    const destId = 42;
    const plan = planMeshcoreRepeaterTraceRoute({
      storedPath: undefined,
      hopsAway: 1,
      pubKey: dest,
      radioContactPathLen: null,
    });
    const nodes = new Map([[1, { hops_away: 0, hw_model: 'Repeater' }]]);
    const pubKeys = new Map([
      [1, relayKey],
      [destId, dest],
    ]);
    const resolved = resolveMeshcoreTraceOutPathSeed({
      tracePlan: plan,
      pubKey: dest,
      hopsAway: 1,
      nodeId: destId,
      nodes,
      pubKeyByNodeId: pubKeys,
      pathByNodeId: new Map(),
    });
    expect(resolved.composed).toBe(true);
    expect(resolved.outPath).toEqual(new Uint8Array([0x06, 0x3d]));
  });
});

describe('evaluateMeshcorePingRouteAbort', () => {
  it('aborts when flood priming is exhausted without composed path', () => {
    expect(
      evaluateMeshcorePingRouteAbort({
        floodPrimeExhausted: true,
        pathResolvedComposed: false,
        pathTooShort: false,
        hopsAway: 2,
        uiSaysMultiHop: false,
        radioSaysMultiHop: false,
        hasResolvedPath: false,
      }),
    ).toBe(true);
  });

  it('delegates to meshcoreShouldAbortMultiHopPingNoRoute when flood not exhausted', () => {
    expect(
      evaluateMeshcorePingRouteAbort({
        floodPrimeExhausted: false,
        pathResolvedComposed: false,
        pathTooShort: true,
        hopsAway: 2,
        uiSaysMultiHop: true,
        radioSaysMultiHop: false,
        hasResolvedPath: false,
      }),
    ).toBe(true);
  });
});

describe('meshcoreRememberRadioContact', () => {
  function contactWith(outPathLen: number | undefined, outPath: number[]): MeshCoreContactRaw {
    return {
      publicKey: makePubKey(0x5e),
      type: 2,
      advName: 'Rpt',
      lastAdvert: 0,
      advLat: 0,
      advLon: 0,
      flags: 0,
      outPathLen,
      outPath: new Uint8Array([...outPath, 0, 0, 0, 0]),
    };
  }

  /**
   * The ping fast path: contact sync stored the route, ping reuses it without getContacts and
   * plans from the remembered length alone.
   */
  function pingWireFor(contact: MeshCoreContactRaw) {
    const contactByNode = new Map<number, MeshCoreContactRaw>();
    const pathLenByNode = new Map<number, number>();
    meshcoreRememberRadioContact(7, contact, contactByNode, pathLenByNode);
    const storedPath = meshcoreContactOutPathBytesForTrace(contact);
    const tracePlan = planMeshcoreRepeaterTraceRoute({
      storedPath,
      hopsAway: 2,
      pubKey: contact.publicKey,
      radioContactPathLen: pathLenByNode.get(7) ?? null,
      companionPathHashMode: null,
    });
    const seed = resolveMeshcoreTraceOutPathSeed({
      tracePlan,
      pubKey: contact.publicKey,
      hopsAway: 2,
      nodeId: 7,
      nodes: new Map(),
      pubKeyByNodeId: new Map(),
      pathByNodeId: new Map(),
    });
    return meshcoreTraceWireRequest(seed.outPath, seed.hashSizeBytes);
  }

  it('records the contact and its outPathLen', () => {
    const contactByNode = new Map<number, MeshCoreContactRaw>();
    const pathLenByNode = new Map<number, number>();
    const contact = contactWith(0x42, [0xa1, 0xb0, 0xb0, 0xc4]);
    meshcoreRememberRadioContact(7, contact, contactByNode, pathLenByNode);
    expect(contactByNode.get(7)).toBe(contact);
    expect(pathLenByNode.get(7)).toBe(0x42);
  });

  it('keeps the last length when a contact arrives without one', () => {
    const contactByNode = new Map<number, MeshCoreContactRaw>();
    const pathLenByNode = new Map<number, number>([[7, 0x42]]);
    meshcoreRememberRadioContact(7, contactWith(undefined, []), contactByNode, pathLenByNode);
    expect(pathLenByNode.get(7)).toBe(0x42);
  });

  it('pings a stored 2-byte route on trace flags 1', () => {
    const wire = pingWireFor(contactWith(0x42, [0xa1, 0xb0, 0xb0, 0xc4]));
    expect(wire.flags).toBe(1);
    expect(Array.from(wire.path)).toEqual([0xa1, 0xb0, 0xb0, 0xc4]);
  });

  it('pings a stored 3-byte route as 2-byte prefixes on trace flags 1 (signed int8 length)', () => {
    const wire = pingWireFor(contactWith(-126, [0xa1, 0xb0, 0xf8, 0x8f, 0x19, 0xdc]));
    expect(wire.flags).toBe(1);
    expect(Array.from(wire.path)).toEqual([0xa1, 0xb0, 0x8f, 0x19]);
  });

  it('keeps a stored 1-byte route on trace flags 0', () => {
    const wire = pingWireFor(contactWith(2, [0xa1, 0xb0, 0xc4]));
    expect(wire.flags).toBe(0);
    expect(Array.from(wire.path)).toEqual([0xa1, 0xb0, 0xc4]);
  });
});

describe('meshcoreTraceSegmentCount', () => {
  // Keys from the virtual companion run: Rpt-Two-2B / Rpt-Three-3B reached via Rpt-Alpha
  // (a1dc..) and Rpt-Delta (7dd1.. / 6f29f8..); the destination's own prefix is 6a22.. / 5916...
  const dest3B = Uint8Array.from([0x6a, 0x22, 0x90, ...new Array<number>(29).fill(0x11)]);
  const zeroHop3B = Uint8Array.from([0x59, 0x16, 0xb8, ...new Array<number>(29).fill(0x22)]);

  function hopsAfterPing(opts: Parameters<typeof meshcoreTraceSegmentCount>[0]): number {
    return meshcoreTracePathLenToHops(meshcoreTraceSegmentCount(opts));
  }

  it('counts the relay-to-peer segment of a stored 3-byte route (2 relays -> 2 hops, not 1)', () => {
    const route = Uint8Array.from([0xa1, 0xdc, 0x0e, 0x6f, 0x29, 0xf8]);
    // Traced as 2-byte prefixes (flags 1): TraceData echoes 2 entries.
    expect(
      hopsAfterPing({ traceEntries: 2, tracedPath: route, hashSizeBytes: 3, destPubKey: dest3B }),
    ).toBe(2);
  });

  it('counts the relay-to-peer segment of a stored 2-byte route', () => {
    const route = Uint8Array.from([0xa1, 0xdc, 0x7d, 0xd1]);
    expect(
      hopsAfterPing({ traceEntries: 2, tracedPath: route, hashSizeBytes: 2, destPubKey: dest3B }),
    ).toBe(2);
    const oneRelay = Uint8Array.from([0xa1, 0xdc]);
    expect(
      hopsAfterPing({
        traceEntries: 1,
        tracedPath: oneRelay,
        hashSizeBytes: 2,
        destPubKey: dest3B,
      }),
    ).toBe(1);
  });

  it('keeps 0 hops for a 0-hop trace on the peer own 2 or 3-byte prefix', () => {
    expect(
      hopsAfterPing({
        traceEntries: 1,
        tracedPath: zeroHop3B.subarray(0, 3),
        hashSizeBytes: 3,
        destPubKey: zeroHop3B,
      }),
    ).toBe(0);
    expect(
      hopsAfterPing({
        traceEntries: 1,
        tracedPath: zeroHop3B.subarray(0, 2),
        hashSizeBytes: 2,
        destPubKey: zeroHop3B,
      }),
    ).toBe(0);
  });

  it('leaves 1-byte paths and the full-pubkey direct retry on the existing count', () => {
    // 1-byte contact slice keeps one slot past the relays: a1 7d 00 -> 2 hops.
    expect(
      hopsAfterPing({
        traceEntries: 3,
        tracedPath: Uint8Array.from([0xa1, 0x7d, 0x00]),
        hashSizeBytes: 1,
        destPubKey: dest3B,
      }),
    ).toBe(2);
    // Synthesized [relay, dest] 1-byte path -> 1 hop.
    expect(
      hopsAfterPing({
        traceEntries: 2,
        tracedPath: Uint8Array.from([0xa1, 0x6a]),
        hashSizeBytes: 1,
        destPubKey: dest3B,
      }),
    ).toBe(1);
    expect(
      hopsAfterPing({ traceEntries: 32, tracedPath: dest3B, hashSizeBytes: 1, destPubKey: dest3B }),
    ).toBe(31);
  });

  it('falls back to the reported entries for empty or ragged paths', () => {
    expect(
      meshcoreTraceSegmentCount({
        traceEntries: 0,
        tracedPath: Uint8Array.from([0xa1, 0xdc]),
        hashSizeBytes: 2,
        destPubKey: dest3B,
      }),
    ).toBe(0);
    expect(
      meshcoreTraceSegmentCount({
        traceEntries: 2,
        tracedPath: Uint8Array.from([0xa1, 0xdc, 0x7d]),
        hashSizeBytes: 2,
        destPubKey: dest3B,
      }),
    ).toBe(2);
    expect(
      meshcoreTraceSegmentCount({
        traceEntries: Number.NaN,
        tracedPath: Uint8Array.from([0xa1, 0xdc]),
        hashSizeBytes: 2,
        destPubKey: dest3B,
      }),
    ).toBe(0);
  });
});
