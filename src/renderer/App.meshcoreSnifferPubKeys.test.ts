/**
 * Source contract: the MeshCore Sniffer resolves path hops with the same keys as node detail and
 * the Repeaters panel. App used to read only public_key_hex, which MeshCore nodes never carry, so
 * every 1-byte hop fell back to the node_id fold and could name the wrong repeater.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

const TEST_DIR = import.meta.dirname ?? __dirname;
const SOURCE = readFileSync(join(TEST_DIR, 'App.tsx'), 'utf-8');

describe('App MeshCore Sniffer path-hash keys (regression)', () => {
  it('builds the Sniffer key map with buildMeshcorePathResolutionFromNodes', () => {
    const start = SOURCE.indexOf('const meshcoreSnifferPubKeyByNodeId = useMemo(');
    expect(start).toBeGreaterThan(-1);
    const end = SOURCE.indexOf('}, [meshcoreUiNodes', start);
    expect(end).toBeGreaterThan(start);
    const block = SOURCE.slice(start, end);
    expect(block).toContain('buildMeshcorePathResolutionFromNodes(meshcoreUiNodes).pubKeyByNodeId');
    expect(block).not.toMatch(/node\.public_key_hex/);
  });
});
