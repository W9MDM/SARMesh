/**
 * Web Serial port picker cancel detection, shared by the Meshtastic and MeshCore serial
 * connect paths and the Connection panel.
 *
 * `navigator.serial.requestPort()` rejects with a NotFoundError DOMException whose message is
 * "Failed to execute 'requestPort' on 'Serial': No port selected by the user." when the picker
 * closes without a port. In Electron that is every time main's `select-serial-port` callback
 * gets an empty port id: the user pressing Cancel in the app's port picker
 * (`selectSerialPort('')`) and main's stale-picker auto-cancel timeout. The message comes from
 * Chromium, so it is the same on linux, darwin and win32.
 *
 * A cancel is the user's choice, not a connection failure: callers log it at debug level and
 * show no error. Other requestPort rejections (for example a SecurityError when no user gesture
 * is active) are real failures and do not match.
 */

const PORT_PICKER_CANCEL_RE = /no port selected by the user/i;

function errorMessage(err: unknown): string {
  if (err instanceof Error) return err.message;
  if (typeof err === 'string') return err;
  if (typeof err === 'object' && err !== null && 'message' in err) {
    return typeof err.message === 'string' ? err.message : '';
  }
  return '';
}

/** True when a serial connect failed only because the port picker closed without a port. */
export function isSerialPortPickerCancelError(err: unknown): boolean {
  return PORT_PICKER_CANCEL_RE.test(errorMessage(err));
}
