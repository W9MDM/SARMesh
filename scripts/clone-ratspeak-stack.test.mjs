import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

import { afterEach, describe, expect, it } from 'vitest';

const cloneScriptPath = fileURLToPath(new URL('./clone-ratspeak-stack.sh', import.meta.url));
const cloneScript = readFileSync(cloneScriptPath, 'utf8');

const tempDirs = [];

function makeTempDir(prefix) {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    try {
      rmSync(dir, { recursive: true, force: true });
    } catch {
      // ignore cleanup failures
    }
  }
});

function git(cwd, ...args) {
  return execFileSync('git', args, {
    cwd,
    encoding: 'utf8',
    env: { ...process.env, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null' },
  }).trim();
}

/** Local bare remote with a default branch (main or master) + optional tagged pin. */
function createLocalRemote({ defaultBranch = 'main', pinTag = null } = {}) {
  const remote = makeTempDir('rsLXST-remote-');
  const seed = makeTempDir('rsLXST-seed-');
  git(seed, 'init', '-b', defaultBranch);
  git(seed, 'config', 'user.email', 'test@example.com');
  git(seed, 'config', 'user.name', 'test');
  writeFileSync(join(seed, 'README'), 'seed\n');
  git(seed, 'add', 'README');
  git(seed, 'commit', '-m', 'seed');
  const tipSha = git(seed, 'rev-parse', 'HEAD');
  let pinSha = tipSha;
  if (pinTag) {
    writeFileSync(join(seed, 'PIN'), 'pin\n');
    git(seed, 'add', 'PIN');
    git(seed, 'commit', '-m', 'pin');
    pinSha = git(seed, 'rev-parse', 'HEAD');
    git(seed, 'tag', pinTag);
    // Float tip stays on default branch first commit for clearer float vs pin.
    git(seed, 'reset', '--hard', tipSha);
  }
  git(seed, 'clone', '--bare', seed, remote);
  return { remote, tipSha, pinSha };
}

function runEnsureRepo({ remoteUrl, destDir, pinRef = '', env = {}, mergeStderr = false }) {
  // Plain strings so bash ${...}/$(...) is not JS template interpolation.
  const ensureCall =
    'ensure_repo ' +
    JSON.stringify(destDir) +
    ' ' +
    JSON.stringify(remoteUrl) +
    ' ' +
    JSON.stringify(pinRef) +
    " 'rsLXST'" +
    (mergeStderr ? ' 2>&1' : '');
  const script = [
    'set -euo pipefail',
    'source ' + JSON.stringify(cloneScriptPath),
    ensureCall,
    'echo "SELECTED=${ENSURE_REPO_SELECTED_REF}"',
    'echo "MODE=$(format_repo_mode "${ENSURE_REPO_SELECTED_REF}" ' + JSON.stringify(pinRef) + ')"',
    'echo "SHA=$(git -C ' + JSON.stringify(destDir) + ' rev-parse HEAD)"',
  ].join('\n');
  return execFileSync('bash', ['-c', script], {
    encoding: 'utf8',
    env: {
      ...process.env,
      GIT_CONFIG_NOSYSTEM: '1',
      GIT_CONFIG_GLOBAL: '/dev/null',
      // Host shells often export RS_STACK_DISCARD_DIRTY=1 while debugging clones.
      RS_STACK_DISCARD_DIRTY: '',
      ...env,
    },
  });
}

/**
 * These tests run real `git clone` / `checkout` against temp repos. Vitest's
 * 5s default is not enough under a full-suite parallel run, where they timed
 * out intermittently and failed otherwise-green commits.
 */
const GIT_CLONE_TEST_TIMEOUT_MS = 30_000;

const pinsPath = fileURLToPath(new URL('./lib/ratspeak-stack-pins.sh', import.meta.url));
const pinsScript = readFileSync(pinsPath, 'utf8');
const patchesReadme = readFileSync(
  fileURLToPath(new URL('../reticulum-sidecar/patches/README.md', import.meta.url)),
  'utf8',
);

/** Pin variable, upstream repo and README label for every stack repo. */
const STACK_PINS = [
  { variable: 'RS_RETICULUM_PIN', ref: 'RS_RETICULUM_REF', repo: 'ratspeak/rsReticulum' },
  { variable: 'RS_LXMF_PIN', ref: 'RS_LXMF_REF', repo: 'ratspeak/rsLXMF' },
  { variable: 'RS_NOMAD_PIN', ref: 'RS_NOMAD_REF', repo: 'Colorado-Mesh/rsNomad' },
  { variable: 'RS_LXST_PIN', ref: 'RS_LXST_REF', repo: 'ratspeak/rsLXST' },
  { variable: 'RS_LRGP_PIN', ref: 'RS_LRGP_REF', repo: 'ratspeak/lrgp-rs' },
];

const PIN_LINE_RE = /^(RS_[A-Z]+_PIN)='([^']*)'$/gm;
const pinValues = new Map(
  [...pinsScript.matchAll(PIN_LINE_RE)].map((match) => [match[1], match[2]]),
);

function pinSha(variable) {
  return pinValues.get(variable) ?? null;
}

describe('clone-ratspeak-stack.sh pin policy', () => {
  // Floating origin/main let any upstream commit stop an overlay applying, and
  // that blocked every release from 2026-09-15 until the sidecar was dropped.
  // Each repo now defaults to a full commit SHA, so a build only changes when
  // lib/ratspeak-stack-pins.sh does.
  it.each(STACK_PINS)('defaults $repo to a full commit SHA', ({ variable, ref }) => {
    expect(pinSha(variable)).toMatch(/^[0-9a-f]{40}$/);
    expect(cloneScript).toContain(`${ref}="\${${ref}:-\${${variable}}}"`);
  });

  it('sources the pins and keeps the overlay and workspace contracts', () => {
    expect(cloneScript).toContain('source "${SCRIPT_DIR}/lib/ratspeak-stack-pins.sh"');
    expect(cloneScript).toContain('WORKSPACE_ROOT="${WORKSPACE_ROOT:-${REPO_ROOT}/.rsstack}"');
    expect(cloneScript).toContain("target_ref='origin/main'");
    expect(cloneScript).toContain('checkout --quiet --detach');
    expect(cloneScript).not.toContain('ratspeak-stack-ci-pins.env');
    expect(cloneScript).not.toContain('RS_RETICULUM_PIN_DEFAULT');
    expect(cloneScript).toContain('open upstream feature PRs are overlays');
    expect(cloneScript).toContain('export RS_RETICULUM_DIR=');
    expect(cloneScript).toContain('export RS_LXMF_DIR=');
    expect(cloneScript).toContain('refuse to float/pin');
    expect(cloneScript).toContain('RS_STACK_DISCARD_DIRTY');
    expect(cloneScript).toContain('discarding to float/pin');
    expect(cloneScript).toContain('basename "${WORKSPACE_ROOT}"');
    expect(cloneScript).toContain("== '.rsstack'");
    expect(cloneScript).toContain('already at');
    expect(cloneScript).toContain('skipping checkout');
    expect(cloneScript).toContain('origin/${ref_or_empty}');
    expect(cloneScript).toContain('Ratspeak stack SHAs (full)');
    expect(cloneScript).toContain('ratspeak-overlay-apply-list.sh');
    expect(cloneScript).toContain('format_repo_mode');
    expect(cloneScript).toContain('ENSURE_REPO_SELECTED_REF');
    expect(cloneScript).toContain('Colorado-Mesh/rsNomad.git');
    expect(cloneScript).toContain(
      'format_repo_mode "${ENSURE_REPO_SELECTED_REF}" "${RS_NOMAD_REF}"',
    );
    expect(cloneScript).not.toContain('RS_NOMAD_SKIP_PIN');
  });

  it('keeps the pins explained, so moving one is a deliberate change', () => {
    expect(pinsScript).toContain('Why pinned');
    expect(pinsScript).toContain('To move a pin');
  });

  it.each(STACK_PINS)('records the $repo pin in the patches README table', ({ variable, repo }) => {
    const sha = pinSha(variable);
    expect(patchesReadme).toContain(`| [${repo}](https://github.com/${repo}) | \`${sha}\` |`);
  });

  it(
    'ensure_repo floats rsLXST and reports selected ref + SHA',
    () => {
      const { remote, tipSha } = createLocalRemote({ defaultBranch: 'main' });
      const dest = join(makeTempDir('workspace-'), 'rsLXST');
      const out = runEnsureRepo({ remoteUrl: remote, destDir: dest });
      expect(out).toContain('SELECTED=origin/main');
      expect(out).toContain('MODE=floated origin/main');
      expect(out).toContain(`SHA=${tipSha}`);
      expect(git(dest, 'rev-parse', 'HEAD')).toBe(tipSha);
    },
    GIT_CLONE_TEST_TIMEOUT_MS,
  );

  it(
    'ensure_repo discards dirty overlay state under .rsstack workspace to float',
    () => {
      const { remote, tipSha } = createLocalRemote({ defaultBranch: 'main' });
      const dest = join(makeTempDir('workspace-'), 'rsLXST');
      runEnsureRepo({ remoteUrl: remote, destDir: dest });
      expect(git(dest, 'rev-parse', 'HEAD')).toBe(tipSha);

      // Advance remote tip after initial clone so float must move HEAD.
      const seed = makeTempDir('rsLXST-advance-');
      git(seed, 'clone', remote, '.');
      git(seed, 'config', 'user.email', 'test@example.com');
      git(seed, 'config', 'user.name', 'test');
      writeFileSync(join(seed, 'NEXT'), 'next\n');
      git(seed, 'add', 'NEXT');
      git(seed, 'commit', '-m', 'next');
      const newTip = git(seed, 'rev-parse', 'HEAD');
      git(seed, 'push', 'origin', 'HEAD:main');
      expect(newTip).not.toBe(tipSha);

      writeFileSync(join(dest, 'OVERLAY'), 'dirty\n');
      expect(git(dest, 'status', '--porcelain')).toContain('OVERLAY');

      // Default WORKSPACE_ROOT from sourced script is repo .rsstack → discard dirty.
      const out = runEnsureRepo({ remoteUrl: remote, destDir: dest, mergeStderr: true });
      expect(out).toContain('discarding to float/pin');
      expect(out).toContain(`SHA=${newTip}`);
      expect(git(dest, 'rev-parse', 'HEAD')).toBe(newTip);
      expect(git(dest, 'status', '--porcelain')).toBe('');
    },
    GIT_CLONE_TEST_TIMEOUT_MS,
  );

  it(
    'ensure_repo refuses dirty float outside .rsstack unless RS_STACK_DISCARD_DIRTY=1',
    () => {
      const { remote, tipSha } = createLocalRemote({ defaultBranch: 'main' });
      const dest = join(makeTempDir('siblings-'), 'rsLXST');
      runEnsureRepo({ remoteUrl: remote, destDir: dest });
      expect(git(dest, 'rev-parse', 'HEAD')).toBe(tipSha);

      const seed = makeTempDir('rsLXST-advance-');
      git(seed, 'clone', remote, '.');
      git(seed, 'config', 'user.email', 'test@example.com');
      git(seed, 'config', 'user.name', 'test');
      writeFileSync(join(seed, 'NEXT'), 'next\n');
      git(seed, 'add', 'NEXT');
      git(seed, 'commit', '-m', 'next');
      const newTip = git(seed, 'rev-parse', 'HEAD');
      git(seed, 'push', 'origin', 'HEAD:main');
      expect(newTip).not.toBe(tipSha);

      writeFileSync(join(dest, 'WIP'), 'keep\n');

      const externalWorkspace = makeTempDir('not-rsstack-');
      expect(() =>
        runEnsureRepo({
          remoteUrl: remote,
          destDir: dest,
          env: { WORKSPACE_ROOT: externalWorkspace },
        }),
      ).toThrow(/refuse to float\/pin/);
      expect(git(dest, 'rev-parse', 'HEAD')).toBe(tipSha);
      expect(git(dest, 'status', '--porcelain')).toContain('WIP');

      const out = runEnsureRepo({
        remoteUrl: remote,
        destDir: dest,
        mergeStderr: true,
        env: { WORKSPACE_ROOT: externalWorkspace, RS_STACK_DISCARD_DIRTY: '1' },
      });
      expect(out).toContain('discarding to float/pin');
      expect(out).toContain(`SHA=${newTip}`);
      expect(git(dest, 'status', '--porcelain')).toBe('');
    },
    GIT_CLONE_TEST_TIMEOUT_MS,
  );

  it(
    'ensure_repo falls back to origin/master when main is absent',
    () => {
      const { remote, tipSha } = createLocalRemote({ defaultBranch: 'master' });
      const dest = join(makeTempDir('workspace-'), 'rsLXST');
      const out = runEnsureRepo({ remoteUrl: remote, destDir: dest });
      expect(out).toContain('SELECTED=origin/master');
      expect(out).toContain('MODE=floated origin/master');
      expect(out).toContain(`SHA=${tipSha}`);
    },
    GIT_CLONE_TEST_TIMEOUT_MS,
  );

  it(
    'ensure_repo pins RS_LXST_REF and reports pinned mode + checkout SHA',
    () => {
      const { remote, pinSha } = createLocalRemote({ defaultBranch: 'main', pinTag: 'v-test-pin' });
      const dest = join(makeTempDir('workspace-'), 'rsLXST');
      const out = runEnsureRepo({ remoteUrl: remote, destDir: dest, pinRef: 'v-test-pin' });
      expect(out).toMatch(/SELECTED=v-test-pin|SELECTED=origin\/v-test-pin/);
      expect(out).toContain('MODE=pinned v-test-pin');
      expect(out).toContain(`SHA=${pinSha}`);
      expect(git(dest, 'rev-parse', 'HEAD')).toBe(pinSha);
    },
    GIT_CLONE_TEST_TIMEOUT_MS,
  );

  it(
    'clones lrgp-rs at its pin with an RS_LRGP_REF override',
    () => {
      expect(cloneScript).toContain('LRGP_DIR=');
      expect(cloneScript).toContain('RS_LRGP_REF="${RS_LRGP_REF:-${RS_LRGP_PIN}}"');
      expect(cloneScript).toContain('https://github.com/ratspeak/lrgp-rs.git');
      expect(cloneScript).toContain(
        `ensure_repo "\${LRGP_DIR}" 'https://github.com/ratspeak/lrgp-rs.git' "\${RS_LRGP_REF}" 'lrgp-rs'`,
      );
      expect(cloneScript).toContain('lrgp-rs @');
      const { remote, tipSha } = createLocalRemote({ defaultBranch: 'main' });
      const dest = join(makeTempDir('workspace-'), 'lrgp-rs');
      const out = runEnsureRepo({ remoteUrl: remote, destDir: dest });
      expect(out).toContain('SELECTED=origin/main');
      expect(out).toContain(`SHA=${tipSha}`);
    },
    GIT_CLONE_TEST_TIMEOUT_MS,
  );

  it('applies rsReticulum and rsLXMF overlays after checkout via shared list', () => {
    expect(cloneScript).toContain('apply_ratspeak_rns_overlays');
    expect(cloneScript).toContain('apply_ratspeak_lxmf_overlays');
    const rnsEnsure = cloneScript.indexOf('ensure_repo "${RNS_DIR}"');
    const rnsApply = cloneScript.indexOf('apply_ratspeak_rns_overlays');
    const lxmfEnsure = cloneScript.indexOf('ensure_repo "${LXMF_DIR}"');
    const lxmfApply = cloneScript.indexOf('apply_ratspeak_lxmf_overlays');
    expect(rnsEnsure).toBeGreaterThanOrEqual(0);
    expect(rnsApply).toBeGreaterThan(rnsEnsure);
    expect(lxmfEnsure).toBeGreaterThan(rnsApply);
    expect(lxmfApply).toBeGreaterThan(lxmfEnsure);

    const listPath = fileURLToPath(
      new URL('./lib/ratspeak-overlay-apply-list.sh', import.meta.url),
    );
    const listScript = readFileSync(listPath, 'utf8');
    expect(listScript).toContain('apply-rsReticulum-packet-tap.sh');
    expect(listScript).toContain('apply-rsLXMF-propagation-node-policy-setters.sh');
    expect(listScript).toContain('apply-rsLXMF-propagation-node-deferred-messagestore-load.sh');
  });
});
