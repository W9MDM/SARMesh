import { EventEmitter } from 'events';
import type tls from 'tls';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('electron', () => ({
  app: { getPath: () => '/tmp/sarmesh-test' },
}));

vi.mock('../log-service', async () => {
  const { sanitizeLogMessage } = await import('../sanitize-log-message');
  return { sanitizeLogMessage };
});

import { TakServerManager } from '../tak-server-manager';
import { buildTakNodeUpdate, offerNodeToTak } from './tak-node-feed';

/** A node as the renderer saves it after hearing it over RF. */
const RF_NODE = {
  node_id: 0xa038f5f0,
  long_name: 'Valpo Base',
  short_name: 'VPB',
  latitude: 41.4731,
  longitude: -87.0611,
  altitude: 245,
  battery: 88,
  last_heard: 1795987958,
  source: 'rf',
  via_mqtt: false,
};

function managerWithClient(): {
  manager: TakServerManager;
  write: ReturnType<typeof vi.fn>;
} {
  const write = vi.fn();
  const socket = Object.assign(new EventEmitter(), {
    remoteAddress: '127.0.0.1',
    destroy: vi.fn(),
    write,
  }) as unknown as tls.TLSSocket;
  const manager = new TakServerManager();
  // Only listed units reach TAK by default; list this node as a ground team.
  manager.setListedUnitsSource(() => [
    {
      nodeId: RF_NODE.node_id,
      callsign: 'VPB',
      trackerType: 'ground-team',
      symbolTable: '/',
      symbolCode: '[',
      enabled: true,
    },
  ]);
  (manager as unknown as { _handleClient: (s: tls.TLSSocket) => void })._handleClient(socket);
  write.mockClear();
  return { manager, write };
}

function cotWritten(write: ReturnType<typeof vi.fn>): string[] {
  return write.mock.calls
    .map(([chunk]) => String(chunk))
    .filter((chunk) => chunk.includes('type="a-f-G-U-C"'));
}

describe('buildTakNodeUpdate', () => {
  it('keeps the fields TAK uses', () => {
    expect(buildTakNodeUpdate(RF_NODE)).toEqual({
      node_id: 0xa038f5f0,
      latitude: 41.4731,
      longitude: -87.0611,
      altitude: 245,
      battery: 88,
      last_heard: 1795987958,
      short_name: 'VPB',
      long_name: 'Valpo Base',
    });
  });

  it('leaves out a missing position so a cached one is not erased', () => {
    const update = buildTakNodeUpdate({ node_id: 7, latitude: null, longitude: undefined });
    expect(update).toEqual({ node_id: 7 });
    expect(update).not.toHaveProperty('latitude');
    expect(update).not.toHaveProperty('longitude');
  });

  it('treats 0,0 and out-of-range coordinates as no position', () => {
    expect(buildTakNodeUpdate({ node_id: 7, latitude: 0, longitude: 0 })).toEqual({ node_id: 7 });
    expect(buildTakNodeUpdate({ node_id: 7, latitude: 95, longitude: 10 })).toEqual({
      node_id: 7,
    });
  });

  it('rejects a node id that is not a positive number', () => {
    expect(buildTakNodeUpdate({ node_id: 'abc' })).toBeNull();
    expect(buildTakNodeUpdate({ node_id: 0 })).toBeNull();
    expect(buildTakNodeUpdate({})).toBeNull();
  });
});

describe('offerNodeToTak', () => {
  // RF_NODE was heard at a fixed time; check it while it is still fresh, so
  // the stale window does not depend on the day the test runs.
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime((RF_NODE.last_heard + 60) * 1000);
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('does nothing when the TAK server was never started', () => {
    expect(() => {
      offerNodeToTak(null, RF_NODE);
    }).not.toThrow();
  });

  it('sends an RF node to a connected TAK client as CoT', () => {
    const { manager, write } = managerWithClient();
    offerNodeToTak(manager, RF_NODE);
    const cot = cotWritten(write);
    expect(cot).toHaveLength(1);
    expect(cot[0]).toContain(`uid="MESH-2688087536"`);
    expect(cot[0]).toContain('lat="41.4731"');
    expect(cot[0]).toContain('lon="-87.0611"');
    expect(cot[0]).toContain('callsign="VPB"');
  });

  it('keeps the last position when a later save has none', () => {
    const { manager, write } = managerWithClient();
    offerNodeToTak(manager, RF_NODE);
    offerNodeToTak(manager, { node_id: RF_NODE.node_id, battery: 50 });
    const cot = cotWritten(write);
    expect(cot).toHaveLength(2);
    expect(cot[1]).toContain('lat="41.4731"');
    expect(cot[1]).toContain('battery="50"');
  });

  it('does not throw when the TAK sink throws', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const sink = {
      onNodeUpdate: () => {
        throw new Error('socket closed');
      },
    };
    expect(() => {
      offerNodeToTak(sink, RF_NODE);
    }).not.toThrow();
    expect(warn).toHaveBeenCalled();
    warn.mockRestore();
  });
});
