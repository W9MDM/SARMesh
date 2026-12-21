import { describe, expect, it } from 'vitest';

import type { MeshNode } from '../../renderer/lib/types';
import { meshNodeToCot } from './cot-converter';

function makeNode(overrides: Partial<MeshNode> = {}): MeshNode {
  return {
    node_id: 1234567890,
    long_name: 'Test Node',
    short_name: 'TST',
    hw_model: 'TBEAM',
    snr: 5,
    battery: 75,
    last_heard: Date.now(),
    latitude: 39.7392,
    longitude: -104.9903,
    altitude: 1600,
    ...overrides,
  };
}

describe('meshNodeToCot', () => {
  it('returns null when latitude is null', () => {
    const node = makeNode({ latitude: null });
    expect(meshNodeToCot(node)).toBeNull();
  });

  it('returns null when longitude is null', () => {
    const node = makeNode({ longitude: null });
    expect(meshNodeToCot(node)).toBeNull();
  });

  it('produces valid XML for a node with position', () => {
    const node = makeNode();
    const cot = meshNodeToCot(node);
    expect(cot).not.toBeNull();
    expect(cot).toContain('<?xml version="1.0" encoding="UTF-8"?>');
    expect(cot).toContain('<event ');
    expect(cot).toContain('</event>');
  });

  it('uses correct CoT type for friendly ground unit', () => {
    const cot = meshNodeToCot(makeNode());
    expect(cot).toContain('type="a-f-G-U-C"');
  });

  it('uses MESH- prefix with decimal node_id', () => {
    const node = makeNode({ node_id: 987654 });
    const cot = meshNodeToCot(node);
    expect(cot).toContain('uid="MESH-987654"');
  });

  it('embeds lat/lon in the point element', () => {
    const node = makeNode({ latitude: 39.7392, longitude: -104.9903 });
    const cot = meshNodeToCot(node);
    expect(cot).toContain('lat="39.7392"');
    expect(cot).toContain('lon="-104.9903"');
  });

  it('uses altitude as hae value', () => {
    const node = makeNode({ altitude: 1600 });
    const cot = meshNodeToCot(node);
    expect(cot).toContain('hae="1600"');
  });

  it('defaults hae to 0 when altitude is missing', () => {
    const node = makeNode({ altitude: undefined });
    const cot = meshNodeToCot(node);
    expect(cot).toContain('hae="0"');
  });

  it('includes battery in status element', () => {
    const node = makeNode({ battery: 82 });
    const cot = meshNodeToCot(node);
    expect(cot).toContain('battery="82"');
  });

  it('includes short_name as callsign', () => {
    const node = makeNode({ short_name: 'ALPHA' });
    const cot = meshNodeToCot(node);
    expect(cot).toContain('callsign="ALPHA"');
  });

  it('escapes XML special chars in short_name', () => {
    const node = makeNode({ short_name: 'A&B<C>' });
    const cot = meshNodeToCot(node);
    expect(cot).toContain('callsign="A&amp;B&lt;C&gt;"');
  });

  it('escapes XML special chars in long_name', () => {
    const node = makeNode({ long_name: '"Hello" & <World>' });
    const cot = meshNodeToCot(node);
    expect(cot).toContain('&quot;Hello&quot; &amp; &lt;World&gt;');
  });

  describe('stale time', () => {
    const NOW = Date.parse('2026-11-29T23:00:00.000Z');
    const MIN = 60 * 1000;

    function staleOf(cot: string): number {
      const m = /stale="([^"]+)"/.exec(cot);
      expect(m).not.toBeNull();
      return new Date(m![1]).getTime();
    }

    it('defaults to 10 minutes after the node was last heard', () => {
      const heard = NOW - 5 * MIN;
      const cot = meshNodeToCot(makeNode({ last_heard: heard / 1000 }), { now: NOW })!;
      expect(staleOf(cot)).toBe(heard + 10 * MIN);
      expect(cot).toContain(`time="${new Date(NOW).toISOString()}"`);
    });

    it('uses the configured stale window', () => {
      const heard = NOW - 5 * MIN;
      const cot = meshNodeToCot(makeNode({ last_heard: heard / 1000 }), {
        now: NOW,
        staleMs: 60 * MIN,
      })!;
      expect(staleOf(cot)).toBe(heard + 60 * MIN);
    });

    it('keeps a unit parked for 8 hours on the map with a 12-hour window', () => {
      const heard = NOW - 8 * 60 * MIN;
      expect(
        meshNodeToCot(makeNode({ last_heard: heard / 1000 }), { now: NOW, staleMs: 720 * MIN }),
      ).not.toBeNull();
    });

    it('returns null once the window since last heard has passed', () => {
      const heard = NOW - 61 * MIN;
      expect(
        meshNodeToCot(makeNode({ last_heard: heard / 1000 }), { now: NOW, staleMs: 60 * MIN }),
      ).toBeNull();
    });

    it('accepts last_heard in milliseconds', () => {
      const heard = NOW - 10 * MIN;
      const cot = meshNodeToCot(makeNode({ last_heard: heard }), { now: NOW, staleMs: 60 * MIN })!;
      expect(staleOf(cot)).toBe(heard + 60 * MIN);
    });

    it('counts from now when last_heard is missing or in the future', () => {
      const missing = meshNodeToCot(makeNode({ last_heard: 0 }), { now: NOW, staleMs: 60 * MIN })!;
      expect(staleOf(missing)).toBe(NOW + 60 * MIN);
      const future = meshNodeToCot(makeNode({ last_heard: (NOW + 5 * MIN) / 1000 }), {
        now: NOW,
        staleMs: 60 * MIN,
      })!;
      expect(staleOf(future)).toBe(NOW + 60 * MIN);
    });
  });

  it('falls back to node_id string when short_name is empty', () => {
    const node = makeNode({ node_id: 42, short_name: '' });
    const cot = meshNodeToCot(node);
    expect(cot).toContain('callsign="42"');
  });
  describe('listed unit (callsign, contact, team color, role)', () => {
    it('sends a node off the list under its radio name, on the map only', () => {
      const cot = meshNodeToCot(makeNode({ short_name: 'K9x2' }))!;
      expect(cot).toContain('type="a-f-G-U-C"');
      expect(cot).toContain('<contact callsign="K9x2"/>');
      expect(cot).not.toContain('endpoint=');
      expect(cot).toContain('<__group name="Cyan" role="Team Member"/>');
    });

    it('sends a listed unit under its list callsign, as a TAK contact', () => {
      const cot = meshNodeToCot(makeNode({ short_name: 'K9x2' }), {
        unit: { callsign: 'TEAM2', color: 'Dark Green', role: 'K9' },
      })!;
      expect(cot).toContain('type="a-f-G-U-C"');
      expect(cot).toContain('<contact callsign="TEAM2" endpoint="*:-1:stcp"/>');
      expect(cot).not.toContain('K9x2');
      expect(cot).toContain('<__group name="Dark Green" role="K9"/>');
    });

    it('escapes a list callsign', () => {
      const cot = meshNodeToCot(makeNode(), {
        unit: { callsign: 'A&B<1>', color: 'Red', role: 'HQ' },
      })!;
      expect(cot).toContain('callsign="A&amp;B&lt;1&gt;"');
    });
  });
});
