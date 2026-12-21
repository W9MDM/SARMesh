/** meshcore-dev/MeshCore companion_radio CMD_SET_RADIO_PARAMS. */
export const MC_CMD_SET_RADIO_PARAMS = 11;

/** Companion ERR_CODE_ILLEGAL_ARG: params out of range, or client repeat on a disallowed frequency. */
export const MESHCORE_ERR_CODE_ILLEGAL_ARG = 6;

/** Firmware version code that added the trailing client-repeat byte to CMD_SET_RADIO_PARAMS. */
export const MESHCORE_CLIENT_REPEAT_MIN_FIRMWARE_VER_CODE = 9;

/** meshcore.js ResponseCodes */
const MC_RESP_OK = 0;
const MC_RESP_ERR = 1;

export interface MeshcoreRadioParamsConnection {
  on(event: string | number, cb: (...args: unknown[]) => void): void;
  off(event: string | number, cb: (...args: unknown[]) => void): void;
  sendToRadioFrame(data: Uint8Array): Promise<void>;
}

export interface MeshcoreRadioParams {
  /** Frequency in kHz (910525 = 910.525 MHz). */
  freqKhz: number;
  /** Bandwidth in Hz (62500 = 62.5 kHz). */
  bwHz: number;
  sf: number;
  cr: number;
  /**
   * Client-repeat byte to keep (0 or 1). Leave undefined for firmware that does not report it;
   * the byte is then left off the frame.
   */
  clientRepeat?: number;
}

/**
 * Current client-repeat setting from a DeviceInfo response, to echo back with CMD_SET_RADIO_PARAMS.
 * Firmware version code 9 and later saves a missing byte as "repeat off", so the current value must
 * be sent. Undefined when the device did not report it (older firmware takes no repeat byte).
 */
export function meshcoreClientRepeatFromDeviceInfo(info: unknown): number | undefined {
  if (info == null || typeof info !== 'object') return undefined;
  const r = info as Record<string, unknown>;
  const verCode = r.firmwareVer;
  if (
    typeof verCode === 'number' &&
    Number.isFinite(verCode) &&
    verCode < MESHCORE_CLIENT_REPEAT_MIN_FIRMWARE_VER_CODE
  ) {
    return undefined;
  }
  const repeat = r.clientRepeat;
  if (typeof repeat !== 'number' || !Number.isFinite(repeat)) return undefined;
  return repeat !== 0 ? 1 : 0;
}

/** Raw CMD_SET_RADIO_PARAMS frame: [11, freq u32 LE, bw u32 LE, sf, cr, repeat?]. */
export function buildSetRadioParamsFrame(p: MeshcoreRadioParams): Uint8Array {
  const withRepeat = p.clientRepeat !== undefined;
  const frame = new Uint8Array(withRepeat ? 12 : 11);
  const view = new DataView(frame.buffer);
  view.setUint8(0, MC_CMD_SET_RADIO_PARAMS);
  view.setUint32(1, Math.round(p.freqKhz) >>> 0, true);
  view.setUint32(5, Math.round(p.bwHz) >>> 0, true);
  view.setUint8(9, p.sf & 0xff);
  view.setUint8(10, p.cr & 0xff);
  if (withRepeat) view.setUint8(11, p.clientRepeat ? 1 : 0);
  return frame;
}

/** Error from CMD_SET_RADIO_PARAMS carrying the companion error code (when the radio sent one). */
export class MeshcoreRadioParamsError extends Error {
  readonly errCode: number | null;
  constructor(message: string, errCode: number | null) {
    super(message);
    this.name = 'MeshcoreRadioParamsError';
    this.errCode = errCode;
  }
}

function radioParamsErrorMessage(errCode: number | null, clientRepeat: number | undefined): string {
  if (errCode === MESHCORE_ERR_CODE_ILLEGAL_ARG) {
    if (clientRepeat) {
      return 'Radio rejected the settings (ERR_ILLEGAL_ARG): client repeat is on, and the radio only allows repeat on its approved repeat frequencies. Turn client repeat off on the radio or pick an allowed frequency.';
    }
    return 'Radio rejected the settings (ERR_ILLEGAL_ARG): frequency, bandwidth, spreading factor or coding rate is out of range.';
  }
  return errCode != null
    ? `Radio rejected the settings (error code ${errCode}).`
    : 'Radio rejected the settings.';
}

/**
 * Apply radio params with the client-repeat byte preserved. meshcore.js `setRadioParams` leaves the
 * byte off, which firmware v9+ saves as "repeat off", so this sends the frame itself.
 */
export function setMeshcoreRadioParamsOnRadio(
  conn: MeshcoreRadioParamsConnection,
  params: MeshcoreRadioParams,
): Promise<void> {
  return new Promise((resolve, reject) => {
    let settled = false;
    const cleanup = (): void => {
      conn.off(MC_RESP_OK, onOk);
      conn.off(MC_RESP_ERR, onErr);
    };
    const onOk = (): void => {
      if (settled) return;
      settled = true;
      cleanup();
      resolve();
    };
    const onErr = (...args: unknown[]): void => {
      if (settled) return;
      settled = true;
      cleanup();
      const payload = args[0];
      const rawCode =
        payload != null && typeof payload === 'object'
          ? (payload as Record<string, unknown>).errCode
          : undefined;
      const errCode = typeof rawCode === 'number' && Number.isFinite(rawCode) ? rawCode : null;
      reject(
        new MeshcoreRadioParamsError(
          radioParamsErrorMessage(errCode, params.clientRepeat),
          errCode,
        ),
      );
    };
    conn.on(MC_RESP_OK, onOk);
    conn.on(MC_RESP_ERR, onErr);
    void conn.sendToRadioFrame(buildSetRadioParamsFrame(params)).catch((err: unknown) => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(err instanceof Error ? err : new Error(String(err)));
    });
  });
}
