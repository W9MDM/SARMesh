import { describe, expect, it, vi } from 'vitest';

import {
  buildSetRadioParamsFrame,
  MC_CMD_SET_RADIO_PARAMS,
  meshcoreClientRepeatFromDeviceInfo,
  MeshcoreRadioParamsError,
  setMeshcoreRadioParamsOnRadio,
} from './meshcoreRadioParams';

function createConn() {
  const handlers = new Map<string | number, Set<(...args: unknown[]) => void>>();
  return {
    on(event: string | number, cb: (...args: unknown[]) => void) {
      let set = handlers.get(event);
      if (!set) {
        set = new Set();
        handlers.set(event, set);
      }
      set.add(cb);
    },
    off(event: string | number, cb: (...args: unknown[]) => void) {
      handlers.get(event)?.delete(cb);
    },
    emit(event: string | number, payload?: unknown) {
      handlers.get(event)?.forEach((cb) => {
        cb(payload);
      });
    },
    listenerCount(event: string | number) {
      return handlers.get(event)?.size ?? 0;
    },
    sendToRadioFrame: vi.fn((data: Uint8Array) => {
      expect(data.length).toBeGreaterThan(0);
      return Promise.resolve();
    }),
  };
}

const US_PARAMS = { freqKhz: 910525, bwHz: 62500, sf: 7, cr: 5 };

describe('meshcoreClientRepeatFromDeviceInfo', () => {
  it('reads the client-repeat byte from firmware v9+ DeviceInfo', () => {
    expect(meshcoreClientRepeatFromDeviceInfo({ firmwareVer: 10, clientRepeat: 1 })).toBe(1);
    expect(meshcoreClientRepeatFromDeviceInfo({ firmwareVer: 9, clientRepeat: 0 })).toBe(0);
  });

  it('is undefined for older firmware or when the byte is missing', () => {
    expect(meshcoreClientRepeatFromDeviceInfo({ firmwareVer: 8, clientRepeat: 1 })).toBeUndefined();
    expect(
      meshcoreClientRepeatFromDeviceInfo({ firmwareVer: 10, clientRepeat: null }),
    ).toBeUndefined();
    expect(meshcoreClientRepeatFromDeviceInfo(null)).toBeUndefined();
  });
});

describe('buildSetRadioParamsFrame', () => {
  it('appends the client-repeat byte when known', () => {
    const frame = buildSetRadioParamsFrame({ ...US_PARAMS, clientRepeat: 1 });
    expect(frame.length).toBe(12);
    const view = new DataView(frame.buffer);
    expect(frame[0]).toBe(MC_CMD_SET_RADIO_PARAMS);
    expect(view.getUint32(1, true)).toBe(910525);
    expect(view.getUint32(5, true)).toBe(62500);
    expect(frame[9]).toBe(7);
    expect(frame[10]).toBe(5);
    expect(frame[11]).toBe(1);
  });

  it('leaves the byte off when the device did not report it', () => {
    expect(buildSetRadioParamsFrame(US_PARAMS).length).toBe(11);
  });
});

describe('setMeshcoreRadioParamsOnRadio', () => {
  it('resolves on OK and keeps repeat on in the frame', async () => {
    const conn = createConn();
    const p = setMeshcoreRadioParamsOnRadio(conn, { ...US_PARAMS, clientRepeat: 1 });
    const sent = conn.sendToRadioFrame.mock.calls[0]?.[0] ?? new Uint8Array(0);
    expect(sent[11]).toBe(1);
    conn.emit(0);
    await expect(p).resolves.toBeUndefined();
    expect(conn.listenerCount(0)).toBe(0);
    expect(conn.listenerCount(1)).toBe(0);
  });

  it('surfaces ERR_ILLEGAL_ARG with the repeat-frequency hint when repeat is on', async () => {
    const conn = createConn();
    const p = setMeshcoreRadioParamsOnRadio(conn, { ...US_PARAMS, clientRepeat: 1 });
    conn.emit(1, { errCode: 6 });
    await expect(p).rejects.toBeInstanceOf(MeshcoreRadioParamsError);
    await expect(p).rejects.toMatchObject({ errCode: 6 });
    await expect(p).rejects.toThrow(/ERR_ILLEGAL_ARG.*client repeat is on/);
  });

  it('reports ERR_ILLEGAL_ARG as out-of-range params when repeat is off', async () => {
    const conn = createConn();
    const p = setMeshcoreRadioParamsOnRadio(conn, { ...US_PARAMS, clientRepeat: 0 });
    conn.emit(1, { errCode: 6 });
    await expect(p).rejects.toThrow(/ERR_ILLEGAL_ARG.*out of range/);
  });

  it('rejects when the frame cannot be sent', async () => {
    const conn = createConn();
    conn.sendToRadioFrame.mockRejectedValueOnce(new Error('link down'));
    await expect(setMeshcoreRadioParamsOnRadio(conn, US_PARAMS)).rejects.toThrow('link down');
    expect(conn.listenerCount(0)).toBe(0);
  });
});
