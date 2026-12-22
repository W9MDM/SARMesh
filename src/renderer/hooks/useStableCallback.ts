import { type RefObject, useCallback, useInsertionEffect, useRef } from 'react';

/**
 * A function with a stable identity that always calls the latest `fn`.
 *
 * Use it for event-style handlers (clicks, window events, async actions) in large components and
 * runtimes. A `useCallback` closure keeps the whole V8 context of the render that created it, so
 * two memoized closures with different deps can each hold the other's older render, and every
 * older render (with its copies of messages and nodes) stays reachable. The wrapper returned here
 * closes over a ref only, so it pins no render. See docs/agents/renderer-hooks.md, "Render-scope
 * closure chains".
 *
 * Do not call the result during render: the ref is updated in an insertion effect, so a render
 * would see the previous commit's `fn`. For helpers that are called during render, build the
 * closure with a module-level factory inside `useMemo` instead.
 */
export function useStableCallback<Args extends unknown[], R>(
  fn: (...args: Args) => R,
): (...args: Args) => R {
  const ref = useRef(fn);
  // The sync lives in its own hook so that `fn` is captured there, not in this scope: the stable
  // arrow below then shares a context holding only `ref`, and pins no render of the caller.
  useSyncLatest(ref, fn);
  return useCallback((...args: Args): R => ref.current(...args), []);
}

function useSyncLatest<T>(ref: RefObject<T>, value: T): void {
  useInsertionEffect(() => {
    ref.current = value;
  });
}
