import { describe, expect, it, vi } from 'vitest';

import {
  buildTakMeshChannelMessage,
  buildTakMeshDirectMessage,
  offerMessageToTak,
} from './tak-chat-feed';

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

const BROADCAST = { sender_id: 1111, channel: 1, payload: 'copy', timestamp: 1_700_000_000_000 };

describe('buildTakMeshChannelMessage', () => {
  it.each([
    ['no recipient', BROADCAST],
    ['the broadcast address', { ...BROADCAST, to: 0xffffffff }],
  ])('reads a channel broadcast with %s', (_label, message) => {
    expect(buildTakMeshChannelMessage(message)).toEqual({
      senderId: 1111,
      channel: 1,
      text: 'copy',
      timestamp: 1_700_000_000_000,
    });
  });

  it.each([
    ['a direct message', { ...BROADCAST, to: 2222 }],
    ['no channel', { ...BROADCAST, channel: undefined }],
    ['a bad channel', { ...BROADCAST, channel: 9 }],
    ['Store & Forward history', { ...BROADCAST, viaStoreForward: true }],
    ['a reaction', { ...BROADCAST, emoji: 0x1f44d }],
    ['an empty message', { ...BROADCAST, payload: '' }],
  ])('ignores %s', (_label, message) => {
    expect(buildTakMeshChannelMessage(message)).toBeNull();
  });
});

describe('offerMessageToTak', () => {
  const sinkMock = () => ({ onMeshDirectMessage: vi.fn(), onMeshChannelMessage: vi.fn() });

  it('offers a newly saved direct message once', () => {
    const sink = sinkMock();
    offerMessageToTak(sink, DM, 1);
    offerMessageToTak(sink, DM, 0); // already saved: a duplicate
    expect(sink.onMeshDirectMessage).toHaveBeenCalledTimes(1);
    expect(sink.onMeshChannelMessage).not.toHaveBeenCalled();
  });

  it('offers a newly saved channel broadcast once, as a channel message', () => {
    const sink = sinkMock();
    offerMessageToTak(sink, BROADCAST, 1);
    offerMessageToTak(sink, BROADCAST, 0);
    expect(sink.onMeshChannelMessage).toHaveBeenCalledTimes(1);
    expect(sink.onMeshDirectMessage).not.toHaveBeenCalled();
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
      onMeshChannelMessage: vi.fn(),
    };
    expect(() => {
      offerMessageToTak(sink, DM, 1);
    }).not.toThrow();
    expect(warn).toHaveBeenCalled();
    warn.mockRestore();
  });
});
