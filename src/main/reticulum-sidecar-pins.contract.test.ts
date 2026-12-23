// @vitest-environment node
import { readdirSync, readFileSync } from 'fs';
import { join } from 'path';
import { describe, expect, it } from 'vitest';

/**
 * The Reticulum sidecar ships again only because every input to its build is
 * pinned: the Ratspeak stack (scripts/lib/ratspeak-stack-pins.sh), the Rust
 * toolchain (reticulum-sidecar/rust-toolchain.toml) and the crates.io graph
 * (reticulum-sidecar/Cargo.lock, enforced with --locked). Floating any of them
 * is how upstream drift blocked every release in 2026-09, so these assertions
 * keep a workflow from quietly un-pinning one.
 */

const REPO_ROOT = join(__dirname, '..', '..');
const WORKFLOWS_DIR = join(REPO_ROOT, '.github', 'workflows');

function readRepoFile(...parts: string[]): string {
  return readFileSync(join(REPO_ROOT, ...parts), 'utf-8');
}

function workflowFiles(): string[] {
  return readdirSync(WORKFLOWS_DIR).filter((name) => /\.ya?ml$/.test(name));
}

function pinnedRustToolchain(): string {
  const toml = readRepoFile('reticulum-sidecar', 'rust-toolchain.toml');
  const match = /^channel\s*=\s*"([^"]+)"/m.exec(toml);
  expect(match, 'rust-toolchain.toml channel').not.toBeNull();
  return match![1];
}

/** The rest of each step that uses dtolnay/rust-toolchain (its `with:` block included). */
function rustToolchainSteps(workflow: string): string[] {
  const lines = workflow.split('\n');
  const steps: string[] = [];
  lines.forEach((line, index) => {
    const uses = /^(\s*)(- )?uses: dtolnay\/rust-toolchain@/.exec(line);
    if (!uses) return;
    // Keys of this step sit at the `uses:` key's column; the next step is shallower.
    const keyIndent = uses[1].length + (uses[2] ? 2 : 0);
    const rest: string[] = [];
    for (const next of lines.slice(index + 1)) {
      const indent = next.length - next.trimStart().length;
      if (next.trim() !== '' && indent < keyIndent) break;
      rest.push(next);
    }
    steps.push(rest.join('\n'));
  });
  return steps;
}

describe('Reticulum sidecar pins (contract)', () => {
  it('pins rust-toolchain.toml to an exact release', () => {
    expect(pinnedRustToolchain()).toMatch(/^\d+\.\d+\.\d+$/);
  });

  it.each(workflowFiles())('%s installs the pinned Rust toolchain', (name) => {
    const workflow = readFileSync(join(WORKFLOWS_DIR, name), 'utf-8');
    const toolchain = pinnedRustToolchain();
    for (const step of rustToolchainSteps(workflow)) {
      const lines = step.split('\n').map((line) => line.trim());
      expect(
        lines,
        `${name}: dtolnay/rust-toolchain without the pinned toolchain ${toolchain}`,
      ).toContain(`toolchain: ${toolchain}`);
    }
  });

  it.each(workflowFiles())('%s never ships a build without the sidecar', (name) => {
    const workflow = readFileSync(join(WORKFLOWS_DIR, name), 'utf-8');
    // SARMESH_ALLOW_MISSING_SIDECAR=1 is for local test builds on a machine
    // without Rust. In CI it would let a release go out with Reticulum missing.
    expect(workflow).not.toContain('SARMESH_ALLOW_MISSING_SIDECAR');
  });

  it.each(workflowFiles())('%s builds the sidecar against the committed Cargo.lock', (name) => {
    const workflow = readFileSync(join(WORKFLOWS_DIR, name), 'utf-8');
    const unlocked = workflow
      .split('\n')
      .filter((line) => /\bcargo (build|test|clippy|llvm-cov)\b/.test(line))
      // rsNomad's own workspace check: its lock follows rsNomad, not the sidecar.
      .filter((line) => !line.includes('cargo clippy --workspace'))
      .filter((line) => !line.trimStart().startsWith('#') && !line.includes('- name:'))
      .filter((line) => !line.includes('--locked'));
    expect(unlocked, `${name}: cargo without --locked`).toEqual([]);
  });

  it('builds, verifies and smoke-tests the sidecar in both packaging workflows', () => {
    for (const name of ['build.yaml', 'release.yaml']) {
      const workflow = readRepoFile('.github', 'workflows', name);
      expect(workflow).toContain('node scripts/build-reticulum-sidecar-release.mjs');
      expect(workflow).toContain('node scripts/verify-reticulum-sidecar-staged.mjs');
      expect(workflow).toContain('node scripts/test-linux-appimage-reticulum-sidecar.mjs');
    }
  });

  it('bundles the sidecar into the Flatpak and checks it is installed', () => {
    const workflow = readRepoFile('.github', 'workflows', 'flatpak.yaml');
    expect(workflow).toContain('reticulum-sidecar:');
    expect(workflow).toContain('needs: [reticulum-sidecar, schema-release-compare]');
    expect(workflow).toContain(
      'test -f /app/lib/sarmesh/resources/reticulum-sidecar/mesh-client-reticulum',
    );
  });

  it('builds release sidecars with --locked after running the tests', () => {
    const script = readRepoFile('scripts', 'build-reticulum-sidecar-release.mjs');
    expect(script).toMatch(
      /run\('cargo', \['test', '--locked', '--features', SIDECAR_FEATURES\]\)/,
    );
    expect(script).toMatch(/\['build', '--locked', '--release', '--target', cargoTarget/);
  });
});

/** Every `name@version` locked in reticulum-sidecar/Cargo.lock, grouped by crate name. */
function lockedCrateVersions(): Map<string, string[]> {
  const lock = readRepoFile('reticulum-sidecar', 'Cargo.lock');
  const versions = new Map<string, string[]>();
  for (const match of lock.matchAll(/^name = "([^"]+)"\nversion = "([^"]+)"$/gm)) {
    versions.set(match[1], [...(versions.get(match[1]) ?? []), match[2]]);
  }
  return versions;
}

function versionAtLeast(version: string, floor: string): boolean {
  const a = version.split('-')[0].split('.').map(Number);
  const b = floor.split('.').map(Number);
  for (let i = 0; i < b.length; i += 1) {
    if ((a[i] ?? 0) !== b[i]) return (a[i] ?? 0) > b[i];
  }
  return true;
}

describe('Reticulum sidecar crate advisory floors (contract)', () => {
  // Locked versions below these carry RustSec advisories that a patch release fixed.
  // Cargo.lock moves only on purpose, so keep a lock refresh from walking them back.
  it.each([
    ['serde_json', '1.0.157', 'RUSTSEC-2026-0649, RUSTSEC-2026-0650, RUSTSEC-2026-0659'],
    ['tokio', '1.53.3', 'RUSTSEC-2026-0386'],
    ['rustix', '1.1.6', 'RUSTSEC-2026-0486'],
  ])('locks %s at %s or later (%s)', (crate, floor) => {
    const locked = lockedCrateVersions().get(crate);
    expect(locked, `${crate} in Cargo.lock`).toBeDefined();
    for (const version of locked!) {
      expect(versionAtLeast(version, floor), `${crate} ${version} >= ${floor}`).toBe(true);
    }
  });

  it('compares versions numerically', () => {
    expect(versionAtLeast('1.0.157', '1.0.157')).toBe(true);
    expect(versionAtLeast('1.0.160', '1.0.157')).toBe(true);
    expect(versionAtLeast('1.0.150', '1.0.157')).toBe(false);
    expect(versionAtLeast('1.55.0', '1.53.3')).toBe(true);
    expect(versionAtLeast('1.52.3', '1.53.3')).toBe(false);
    expect(versionAtLeast('2.0.0', '1.53.3')).toBe(true);
  });
});
