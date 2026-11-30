import { describe, expect, it, vi } from 'vitest';

import { buildTakMeshDirectMessage, offerMessageToTak } from './tak-chat-feed';

const DM = { sender_id: 1111, to: 2222, payload: 'copy', timestamp: 1_700_000_000_000 };

describe('buildTakMeshDirectMessage', () => {
  it('reads a direct message saved through db:saveMessage', () => {
    expect(buildTakMeshDirectMessage(DM)).toEqual({
      senderId: 1111,
      to: 2222,
      text: 'copy',
      timestamp: 1_700_000_000_000,
    });
  });

  it.each([
    ['a channel message', { ...DM, to: undefined }],
    ['a broadcast', { ...DM, to: 0xffffffff }],
    ['Store & Forward history', { ...DM, viaStoreForward: true }],
    ['a reaction', { ...DM, emoji: 0x1f44d }],
    ['an empty message', { ...DM, payload: '  ' }],
    ['a message with no time', { ...DM, timestamp: undefined }],
    ['a bad sender', { ...DM, sender_id: -1 }],
  ])('ignores %s', (_label, message) => {
    expect(buildTakMeshDirectMessage(message)).toBeNull();
  });
});

describe('offerMessageToTak', () => {
  it('offers a newly saved direct message once', () => {
    const sink = { onMeshDirectMessage: vi.fn() };
    offerMessageToTak(sink, DM, 1);
    offerMessageToTak(sink, DM, 0); // already saved: a duplicate
    expect(sink.onMeshDirectMessage).toHaveBeenCalledTimes(1);
  });

  it('does nothing without a TAK server and never throws', () => {
    expect(() => {
      offerMessageToTak(null, DM, 1);
    }).not.toThrow();
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const sink = {
      onMeshDirectMessage: vi.fn(() => {
        throw new Error('boom');
      }),
    };
    expect(() => {
      offerMessageToTak(sink, DM, 1);
    }).not.toThrow();
    expect(warn).toHaveBeenCalled();
    warn.mockRestore();
  });
});
