/**
 * Shared assertions for packaged Reticulum sidecar binaries in Electron bundles.
 */
import { existsSync, statSync } from 'fs';
import path from 'path';
import { MIN_SIDECAR_BYTES, sidecarBinaryFileName } from './reticulum-sidecar-staging.mjs';

/** @typedef {'win32' | 'linux' | 'darwin'} ElectronPlatform */

/**
 * Resolve bundled sidecar path inside a packaged Electron app root.
 * @param {ElectronPlatform} platform
 * @param {string} bundleRoot win/linux: unpacked dir containing `resources/`; mac: `.app` bundle root
 */
export function resolveBundledSidecarPath(platform, bundleRoot) {
  if (platform === 'darwin') {
    return path.join(
      bundleRoot,
      'Contents',
      'Resources',
      'reticulum-sidecar',
      sidecarBinaryFileName(platform),
    );
  }
  return path.join(bundleRoot, 'resources', 'reticulum-sidecar', sidecarBinaryFileName(platform));
}

/**
 * True for a local test build made on a machine without a Rust toolchain.
 *
 * SARMESH_ALLOW_MISSING_SIDECAR=1 lets beforePack package without the sidecar,
 * so the verifiers must skip the bundled-sidecar assertions for that build too.
 * CI never sets it (src/main/reticulum-sidecar-pins.contract.test.ts), so every
 * release build still fails here if the sidecar is missing. The verifiers share
 * this check so the rule lives in one place instead of three.
 */
function sidecarIntentionallyAbsent() {
  return process.env.SARMESH_ALLOW_MISSING_SIDECAR === '1';
}

/**
 * @param {object} opts
 * @param {string} opts.label
 * @param {string} opts.sidecarPath
 * @param {(message: string) => void} opts.fail
 * @param {number} [opts.minBytes]
 */
export function assertBundledReticulumSidecar({
  label,
  sidecarPath,
  fail,
  minBytes = MIN_SIDECAR_BYTES,
}) {
  if (sidecarIntentionallyAbsent()) {
    console.warn(
      `[assert-bundled-reticulum-sidecar] Skipping ${label}: SARMESH_ALLOW_MISSING_SIDECAR=1 (local test build).`,
    );
    return;
  }
  if (!existsSync(sidecarPath)) {
    fail(`Missing ${label}: ${sidecarPath}`);
  }
  const size = statSync(sidecarPath).size;
  if (size < minBytes) {
    fail(`${label} too small (${size} bytes, need >= ${minBytes}): ${sidecarPath}`);
  }
}

/**
 * @param {object} opts
 * @param {string} opts.label
 * @param {ElectronPlatform} opts.platform
 * @param {string} opts.bundleRoot
 * @param {(message: string) => void} opts.fail
 */
export function assertBundledReticulumSidecarInBundle({ label, platform, bundleRoot, fail }) {
  assertBundledReticulumSidecar({
    label,
    sidecarPath: resolveBundledSidecarPath(platform, bundleRoot),
    fail,
  });
}
