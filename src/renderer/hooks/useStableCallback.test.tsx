import v8 from 'node:v8';
import vm from 'node:vm';

import { render, renderHook } from '@testing-library/react';
import { useCallback, useEffect } from 'react';
import { describe, expect, it, vi } from 'vitest';

import { useStableCallback } from './useStableCallback';

describe('useStableCallback', () => {
  it('keeps one identity across renders and calls the latest function', () => {
    const { result, rerender } = renderHook(({ n }) => useStableCallback(() => n), {
      initialProps: { n: 1 },
    });
    const first = result.current;
    expect(first()).toBe(1);
    rerender({ n: 2 });
    expect(result.current).toBe(first);
    expect(first()).toBe(2);
  });

  it('passes arguments through and returns the result', () => {
    const spy = vi.fn((a: number, b: string) => `${b}${a}`);
    const { result } = renderHook(() => useStableCallback(spy));
    expect(result.current(7, 'x')).toBe('x7');
    expect(spy).toHaveBeenCalledWith(7, 'x');
  });
});

// The leak this hook exists for: V8 gives each render one shared context for every variable a
// closure captures. Two memoized closures whose deps change at different times each keep the
// other's older render alive, so every older render (and everything it captured) stays reachable.
describe('useStableCallback render retention', () => {
  v8.setFlagsFromString('--expose-gc');
  const gc = vm.runInNewContext('gc') as () => void;

  interface ChainProps {
    a: number;
    b: number;
    big: object;
    stable: boolean;
  }

  const sink: unknown[] = [];
  function useHandler(stable: boolean, fn: () => number, dep: number): () => number {
    // Branch is fixed per test (stable never changes within a mount), so hook order is stable.
    // eslint-disable-next-line react-hooks/rules-of-hooks
    if (stable) return useStableCallback(fn);
    // eslint-disable-next-line react-hooks/rules-of-hooks, react-hooks/exhaustive-deps
    return useCallback(fn, [dep]);
  }

  function Chain({ a, b, big, stable }: ChainProps): null {
    const x = useHandler(stable, () => a, a);
    const y = useHandler(stable, () => b, b);
    // An effect closure that reads x, y and big puts all three in this render's context.
    useEffect(() => {
      sink.length = 0;
      sink.push(x, y, big);
    });
    return null;
  }

  // Track a middle render: the test renderer itself pins the mount render, whatever the hooks do.
  const TRACKED_RENDER = 4;

  async function oldRenderSurvives(stable: boolean): Promise<boolean> {
    let tracked: WeakRef<object> | null = null;
    const mount = (i: number, a: number, b: number) => {
      const big = { payload: new Array(1000).fill(i) };
      if (i === TRACKED_RENDER) tracked = new WeakRef(big);
      return <Chain a={a} b={b} big={big} stable={stable} />;
    };
    const view = render(mount(0, 0, 0));
    // Alternate which dep changes, so x and y are recreated in different renders.
    for (let i = 1; i <= 12; i++) {
      view.rerender(i % 2 === 1 ? mount(i, i, i - 1) : mount(i, i - 1, i));
    }
    sink.length = 0;
    await new Promise((r) => setTimeout(r, 0));
    gc();
    const alive = (tracked as WeakRef<object> | null)?.deref() !== undefined;
    view.unmount();
    return alive;
  }

  it('control: two plain useCallbacks with alternating deps keep an old render alive', async () => {
    expect(await oldRenderSurvives(false)).toBe(true);
  });

  it('stable callbacks let the old render be collected', async () => {
    expect(await oldRenderSurvives(true)).toBe(false);
  });
});
