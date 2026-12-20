// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';

import { extractUseCallbackBody, loadRuntimeSource } from '../lib/sourceContractTestHelpers';

const SOURCE = loadRuntimeSource('useMeshcoreRuntime.ts');

describe('useMeshcoreRuntime remembers each contact path length on contact sync', () => {
  it('records contact and outPathLen together in buildNodesFromContacts', () => {
    const body = extractUseCallbackBody(SOURCE, 'buildNodesFromContacts');
    expect(body).toMatch(
      /meshcoreRememberRadioContact\(\s*node\.node_id,\s*contact,\s*radioContactByNodeRef\.current,\s*radioContactPathLenByNodeRef\.current,?\s*\)/,
    );
  });

  it('never caches a radio contact without its path length', () => {
    expect(SOURCE).not.toMatch(/radioContactByNodeRef\.current\.set\(/);
  });

  it('ping falls back to the remembered length when it reuses a stored route', () => {
    const body = extractUseCallbackBody(SOURCE, 'traceRoute');
    expect(body).toContain('radioContactPathLenByNodeRef.current.get(nodeId)');
  });
});
