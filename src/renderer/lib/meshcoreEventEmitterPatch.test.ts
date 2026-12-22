import EventEmitter from '@liamcottle/meshcore.js/src/events.js';
import { describe, expect, it } from 'vitest';

// patches/@liamcottle__meshcore.js@1.15.0.patch (src/events.js): request helpers in meshcore.js and
// in this app register with once() and clean up with off(event, originalCallback). Stock 1.15.x
// never matched the once() wrapper, so every request left its unused listener (usually Err) behind
// for the whole session, each holding its promise and closures.
describe('meshcore.js EventEmitter once/off (patched)', () => {
  const OK = 0;
  const ERR = 1;
  const count = (e: EventEmitter, event: number) => e.eventListenersMap.get(event)?.length ?? 0;

  it('off(event, callback) removes a once() wrapper registered for that callback', () => {
    const e = new EventEmitter();
    const onOk = () => {};
    const onErr = () => {};
    for (let i = 0; i < 50; i++) {
      e.once(OK, onOk);
      e.once(ERR, onErr);
      e.off(OK, onOk);
      e.off(ERR, onErr);
    }
    expect(count(e, OK)).toBe(0);
    expect(count(e, ERR)).toBe(0);
  });

  it('a stale once() listener no longer fires on a later request event', async () => {
    const e = new EventEmitter();
    const calls: string[] = [];
    const first = () => calls.push('first');
    e.once(OK, first);
    e.off(OK, first); // first request finished (e.g. timed out) and cleaned up
    e.once(OK, () => calls.push('second'));
    e.emit(OK);
    await new Promise((r) => setTimeout(r, 0));
    await new Promise((r) => setTimeout(r, 0));
    expect(calls).toEqual(['second']);
  });

  it('keeps plain on() listeners and still fires once() listeners exactly once', async () => {
    const e = new EventEmitter();
    const calls: string[] = [];
    const keep = () => calls.push('keep');
    e.on(OK, keep);
    e.once(OK, () => calls.push('once'));
    const tick = () => new Promise((r) => setTimeout(r, 0));
    // emit() defers each listener with setTimeout and a once() wrapper unregisters when it runs,
    // so let it run before the next event (radio frames never arrive in the same tick).
    e.emit(OK);
    await tick();
    e.emit(OK);
    await tick();
    await tick();
    expect(calls.filter((c) => c === 'once')).toHaveLength(1);
    expect(calls.filter((c) => c === 'keep')).toHaveLength(2);
    expect(count(e, OK)).toBe(1);
  });
});
