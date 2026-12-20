import { describe, expect, it } from 'vitest';

import { isSerialPortPickerCancelError } from './serialPortPickerCancel';

const CHROMIUM_CANCEL_MESSAGE =
  "Failed to execute 'requestPort' on 'Serial': No port selected by the user.";

describe('isSerialPortPickerCancelError', () => {
  it('matches the DOMException requestPort() throws when the picker closes without a port', () => {
    expect(
      isSerialPortPickerCancelError(new DOMException(CHROMIUM_CANCEL_MESSAGE, 'NotFoundError')),
    ).toBe(true);
  });

  it('matches the same message as a plain Error, a string, or a serialized error shape', () => {
    expect(isSerialPortPickerCancelError(new Error(CHROMIUM_CANCEL_MESSAGE))).toBe(true);
    expect(isSerialPortPickerCancelError(CHROMIUM_CANCEL_MESSAGE)).toBe(true);
    expect(isSerialPortPickerCancelError({ message: CHROMIUM_CANCEL_MESSAGE })).toBe(true);
    expect(isSerialPortPickerCancelError(`NotFoundError: ${CHROMIUM_CANCEL_MESSAGE}`)).toBe(true);
  });

  it('does not treat other requestPort() failures as a cancel', () => {
    expect(
      isSerialPortPickerCancelError(
        new DOMException(
          "Failed to execute 'requestPort' on 'Serial': Must be handling a user gesture to show a permission request.",
          'SecurityError',
        ),
      ),
    ).toBe(false);
    expect(isSerialPortPickerCancelError(new Error('Web Serial API not available'))).toBe(false);
  });

  it('does not treat real serial faults as a cancel', () => {
    for (const message of [
      'device not found',
      'Failed to open serial port.',
      'Serial connection timed out after 10s',
      'The port is already open.',
      'Access denied.',
    ]) {
      expect(isSerialPortPickerCancelError(new Error(message))).toBe(false);
    }
  });

  it('is false for empty and non-error values', () => {
    expect(isSerialPortPickerCancelError(undefined)).toBe(false);
    expect(isSerialPortPickerCancelError(null)).toBe(false);
    expect(isSerialPortPickerCancelError({})).toBe(false);
    expect(isSerialPortPickerCancelError({ message: 42 })).toBe(false);
    expect(isSerialPortPickerCancelError(new Error(''))).toBe(false);
  });
});
