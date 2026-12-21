/**
 * Serial port picker cancel parity (Meshtastic and MeshCore): closing the Web Serial picker
 * without a port is the user's choice, so neither runtime logs it with console.error (the
 * renderer chaos test fails on console.error, and support logs read it as a fault). Real
 * connect failures must keep console.error, and the failure cleanup must still run so the
 * session returns to disconnected.
 */
import { describe, expect, it } from 'vitest';

import { extractUseCallbackBody, loadRuntimeSource } from '../lib/sourceContractTestHelpers';

const MESHTASTIC = loadRuntimeSource('useMeshtasticRuntime.ts');
const MESHCORE = loadRuntimeSource('useMeshcoreRuntime.ts');

describe('serial port picker cancel logging (Meshtastic and MeshCore)', () => {
  it('Meshtastic handleRfConnectFailure logs a picker cancel at debug and keeps cleanup', () => {
    const body = extractUseCallbackBody(MESHTASTIC, 'handleRfConnectFailure');
    expect(body).toMatch(
      /if \(isSerialPortPickerCancelError\(reason\)\) \{[\s\S]*?console\.debug\([\s\S]*?\} else \{[\s\S]*?console\.error\([\s\S]*?Connection failed/,
    );
    const cancelBranch =
      /if \(isSerialPortPickerCancelError\(reason\)\) \{([\s\S]*?)\} else \{/.exec(body)?.[1];
    expect(cancelBranch).toBeDefined();
    expect(cancelBranch).not.toContain('console.error');
    // Cleanup follows the logging branch for both outcomes.
    const afterLog = body.slice(body.indexOf('} else {'));
    expect(afterLog).toContain('cleanupSubscriptions()');
    expect(afterLog).toContain('connectionDriver.disconnect(');
  });

  it('MeshCore connect logs a serial picker cancel at debug and still runs failure cleanup', () => {
    const body = extractUseCallbackBody(MESHCORE, 'connect');
    expect(body).toMatch(
      /if \(type === 'serial' && isSerialPortPickerCancelError\(err\)\) \{[\s\S]*?console\.debug\([\s\S]*?\} else \{[\s\S]*?console\.error\([\s\S]*?connect error[\s\S]*?\}\s*await handleRfConnectFailure\(type, opened\?\.driverIdentityId\);\s*throw normalizedErr;/,
    );
    const cancelBranch =
      /if \(type === 'serial' && isSerialPortPickerCancelError\(err\)\) \{([\s\S]*?)\} else \{/.exec(
        body,
      )?.[1];
    expect(cancelBranch).toBeDefined();
    expect(cancelBranch).not.toContain('console.error');
  });

  it('both runtimes import the shared helper instead of matching the message inline', () => {
    for (const source of [MESHTASTIC, MESHCORE]) {
      expect(source).toContain(
        "import { isSerialPortPickerCancelError } from '../lib/serialPortPickerCancel';",
      );
      expect(source).not.toMatch(/No port selected by the user/i);
    }
  });
});
