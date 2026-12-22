import type { MeshNode } from '../types';

export interface MeshcoreNodeGetters {
  getNodes: () => Map<number, MeshNode>;
  getFullNodeLabel: (id: number) => string;
  getPickerStyleNodeLabel: (id: number) => string;
}

/**
 * Node getters for the MeshCore runtime, rebuilt (inside `useMemo`) whenever `nodes` changes, so
 * their identity still tracks the node map for consumers that render labels. Built at module level
 * so each closure captures only `nodes`; closures written inline in the runtime kept its whole
 * render alive and chained old renders together (docs/agents/renderer-hooks.md,
 * "Render-scope closure chains").
 */
export function meshcoreNodeGettersFor(nodes: Map<number, MeshNode>): MeshcoreNodeGetters {
  const label = (id: number): string => nodes.get(id)?.long_name ?? id.toString(16).toUpperCase();
  return {
    getNodes: () => nodes,
    getFullNodeLabel: label,
    getPickerStyleNodeLabel: label,
  };
}
