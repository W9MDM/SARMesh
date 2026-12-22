import { describe, expect, it } from 'vitest';

import type { MeshNode } from '../types';
import { meshcoreNodeGettersFor } from './meshcoreNodeGetters';

function node(id: number, longName: string): MeshNode {
  return { node_id: id, long_name: longName } as MeshNode;
}

describe('meshcoreNodeGettersFor', () => {
  it('returns the node map it was built from', () => {
    const nodes = new Map([[0x1a2b, node(0x1a2b, 'Alpha')]]);
    expect(meshcoreNodeGettersFor(nodes).getNodes()).toBe(nodes);
  });

  it('labels a known node by long name and an unknown one by upper-case hex id', () => {
    const g = meshcoreNodeGettersFor(new Map([[0x1a2b, node(0x1a2b, 'Alpha')]]));
    expect(g.getFullNodeLabel(0x1a2b)).toBe('Alpha');
    expect(g.getPickerStyleNodeLabel(0x1a2b)).toBe('Alpha');
    expect(g.getFullNodeLabel(0xbeef)).toBe('BEEF');
    expect(g.getPickerStyleNodeLabel(0xbeef)).toBe('BEEF');
  });

  it('gives new function identities for a new node map, so label consumers re-render', () => {
    const a = meshcoreNodeGettersFor(new Map());
    const b = meshcoreNodeGettersFor(new Map());
    expect(b.getFullNodeLabel).not.toBe(a.getFullNodeLabel);
    expect(b.getNodes).not.toBe(a.getNodes);
  });
});
