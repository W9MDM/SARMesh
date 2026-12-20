// @vitest-environment node
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';

import {
  expandWithSiblingTests,
  isForceFullSuitePath,
  isManifestOnlyCommit,
  pickProjects,
  planPrecommitTests,
  runPrecommitTests,
  shouldForceFullSuite,
  vitestEnvFromHookEnv,
} from './precommit-tests.mjs';

describe('precommit-tests force-full', () => {
  it('detects vitest harness and lockfile', () => {
    expect(isForceFullSuitePath('vitest.harness.ts')).toBe(true);
    expect(isForceFullSuitePath('vitest.harness.mts')).toBe(true);
    expect(isForceFullSuitePath('vitest.config.ts')).toBe(true);
    expect(isForceFullSuitePath('vitest.config.mts')).toBe(true);
    expect(isForceFullSuitePath('package.json')).toBe(true);
    expect(isForceFullSuitePath('pnpm-lock.yaml')).toBe(true);
    expect(isForceFullSuitePath('src/renderer/vitest.setup.ts')).toBe(true);
    expect(isForceFullSuitePath('src/shared/appTagline.ts')).toBe(false);
    expect(isForceFullSuitePath('src/preload/index.ts')).toBe(false);
  });

  it('plans full suite when lockfile staged', () => {
    const plan = planPrecommitTests(['pnpm-lock.yaml', 'README.md']);
    expect(plan.mode).toBe('full');
  });
});

describe('precommit-tests skip', () => {
  it('skips docs-only staged sets', () => {
    const plan = planPrecommitTests(['docs/ci-cd.md', 'README.md']);
    expect(plan.mode).toBe('skip');
    expect(plan.relatedPaths).toEqual([]);
  });
});

describe('precommit-tests manifest-only fast path', () => {
  it('recognizes dependency manifests and the flatpak manifest the pnpm sync re-stages', () => {
    expect(isManifestOnlyCommit(['package.json', 'pnpm-lock.yaml'])).toBe(true);
    expect(isManifestOnlyCommit(['package.json', 'net.nwimesh.SARMesh.yml'])).toBe(true);
    expect(isManifestOnlyCommit(['package.json', 'src/main/index.ts'])).toBe(false);
    expect(isManifestOnlyCommit(['package.json', 'README.md'])).toBe(false);
    expect(isManifestOnlyCommit([])).toBe(false);
  });

  it('skips Vitest for a pure dependency bump', () => {
    const plan = planPrecommitTests(['package.json', 'pnpm-lock.yaml']);
    expect(plan.mode).toBe('skip');
    expect(plan.relatedPaths).toEqual([]);
  });

  it('still forces the full suite when source is staged alongside manifests', () => {
    expect(planPrecommitTests(['package.json', 'src/main/index.ts']).mode).toBe('full');
  });

  it('explains the manifest-only skip in the log line', () => {
    const lines = [];
    const status = runPrecommitTests(['package.json', 'pnpm-lock.yaml'], {
      log: (msg) => lines.push(msg),
      spawnSyncFn: () => {
        throw new Error('vitest should not spawn for a manifest-only commit');
      },
    });
    expect(status).toBe(0);
    expect(lines.join('\n')).toContain('manifest-only commit');
  });
});

describe('precommit-tests related planning', () => {
  it('appends co-located sibling tests when present', () => {
    const fakeRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'precommit-tests-sib-'));
    try {
      const libDir = path.join(fakeRoot, 'src', 'renderer', 'lib');
      fs.mkdirSync(libDir, { recursive: true });
      fs.writeFileSync(path.join(libDir, 'foo.ts'), '');
      fs.writeFileSync(path.join(libDir, 'foo.test.ts'), '');

      const expanded = expandWithSiblingTests(['src/renderer/lib/foo.ts'], {
        root: fakeRoot,
        existsSync: (p) => fs.existsSync(p),
      });
      expect(expanded).toEqual(['src/renderer/lib/foo.test.ts', 'src/renderer/lib/foo.ts']);
    } finally {
      fs.rmSync(fakeRoot, { recursive: true, force: true });
    }
  });

  it('picks main only for shared/main/scripts paths', () => {
    expect(pickProjects(['src/shared/appTagline.ts', 'src/shared/appTagline.test.ts'])).toEqual([
      'main',
    ]);
    expect(pickProjects(['src/main/database.ts'])).toEqual(['main']);
    expect(pickProjects(['scripts/precommit-tests.mjs'])).toEqual(['main']);
  });

  it('picks renderer projects for lib paths (not main)', () => {
    expect(pickProjects(['src/renderer/lib/appTabMappings.ts'])).toEqual([
      'renderer-logic',
      'renderer-ui',
    ]);
  });

  it('plans related for a main source file', () => {
    const plan = planPrecommitTests(['src/main/foo.ts']);
    expect(plan.mode).toBe('related');
    expect(plan.projects).toEqual(['main']);
    expect(plan.relatedPaths).toContain('src/main/foo.ts');
    expect(plan.relatedPaths).toContain('src/architecture/sourcePolicy.test.ts');
  });

  it('appends source-policy test for renderer staged files and includes main project', () => {
    const plan = planPrecommitTests(['src/renderer/components/ChatPanel.tsx']);
    expect(plan.mode).toBe('related');
    expect(plan.relatedPaths).toContain('src/architecture/sourcePolicy.test.ts');
    expect(plan.projects).toContain('main');
  });

  it('picks main for architecture paths', () => {
    expect(pickProjects(['src/architecture/sourcePolicy.test.ts'])).toEqual(['main']);
  });
});

describe('precommit-tests runPrecommitTests', () => {
  it('skips spawn when docs-only', () => {
    const spawnSyncFn = vi.fn();
    const logs = [];
    const code = runPrecommitTests(['docs/ci-cd.md'], {
      spawnSyncFn,
      log: (m) => logs.push(m),
    });
    expect(code).toBe(0);
    expect(spawnSyncFn).not.toHaveBeenCalled();
    expect(logs.some((l) => l.includes('skip Vitest'))).toBe(true);
  });

  it('spawns full vitest run for force-full', () => {
    const spawnSyncFn = vi.fn(() => ({ status: 0 }));
    const code = runPrecommitTests(['vitest.config.mts'], {
      spawnSyncFn,
      log: () => {},
    });
    expect(code).toBe(0);
    expect(spawnSyncFn).toHaveBeenCalledTimes(1);
    const [cmd, args, opts] = spawnSyncFn.mock.calls[0];
    expect(cmd).toBe(process.execPath);
    expect(args[0]).toMatch(/vitest\.mjs$/);
    expect(args.slice(1)).toEqual(['run', '--bail', '1']);
    expect(opts.shell).toBe(false);
  });

  it('spawns vitest related with main project for shared file', () => {
    const spawnSyncFn = vi.fn(() => ({ status: 0 }));
    const code = runPrecommitTests(['src/shared/appTagline.ts'], {
      spawnSyncFn,
      log: () => {},
    });
    expect(code).toBe(0);
    const [cmd, args, opts] = spawnSyncFn.mock.calls[0];
    expect(cmd).toBe(process.execPath);
    expect(args[0]).toMatch(/vitest\.mjs$/);
    expect(args[1]).toBe('related');
    expect(args).toContain('--project');
    expect(args).toContain('main');
    expect(args).toContain('src/shared/appTagline.ts');
    expect(opts.shell).toBe(false);
    // Should not use `--` before related paths (breaks Vitest related).
    const relatedIdx = args.indexOf('src/shared/appTagline.ts');
    expect(args[relatedIdx - 1]).not.toBe('--');
  });

  it('passes spaced/metacharacter paths as literal argv without a shell', () => {
    const nasty = 'src/main/foo & bar|baz%.ts';
    const spawnSyncFn = vi.fn(() => ({ status: 0 }));
    const code = runPrecommitTests([nasty], {
      spawnSyncFn,
      log: () => {},
    });
    expect(code).toBe(0);
    const [cmd, args, opts] = spawnSyncFn.mock.calls[0];
    expect(cmd).toBe(process.execPath);
    expect(args).toContain(nasty);
    expect(opts.shell).toBe(false);
    // Ensure the path is one argv entry, not split/shell-interpreted.
    expect(args.filter((a) => a === nasty)).toHaveLength(1);
  });
});

describe('precommit-tests shouldForceFullSuite', () => {
  it('is true when any force-full path is present', () => {
    expect(shouldForceFullSuite(['src/main/index.ts', 'vitest.config.mts'])).toBe(true);
    expect(shouldForceFullSuite(['src/main/index.ts'])).toBe(false);
  });
});

describe('precommit-tests hook git environment', () => {
  // From a linked worktree git exports absolute GIT_DIR / GIT_INDEX_FILE to the
  // hook; a test's `git init` in a temp dir then rewrote the shared repo config.
  const hookEnv = {
    PATH: '/usr/bin',
    GIT_DIR: 'C:/repo/.git/worktrees/wt',
    GIT_INDEX_FILE: 'C:/repo/.git/worktrees/wt/index',
    GIT_WORK_TREE: 'C:/wt',
    GIT_COMMON_DIR: 'C:/repo/.git',
    GIT_OBJECT_DIRECTORY: 'C:/repo/.git/objects',
    GIT_ALTERNATE_OBJECT_DIRECTORIES: 'C:/other/objects',
    GIT_NAMESPACE: 'ns',
    GIT_PREFIX: '',
    GIT_AUTHOR_NAME: 'Someone',
    GIT_EDITOR: ':',
  };

  it('drops the variables that pin a repository and keeps the rest', () => {
    const env = vitestEnvFromHookEnv(hookEnv);
    expect(env).toEqual({ PATH: '/usr/bin', GIT_AUTHOR_NAME: 'Someone', GIT_EDITOR: ':' });
    expect(hookEnv.GIT_DIR).toBe('C:/repo/.git/worktrees/wt');
  });

  it('spawns Vitest without GIT_DIR or GIT_INDEX_FILE', () => {
    const spawnSyncFn = vi.fn(() => ({ status: 0 }));
    runPrecommitTests(['vitest.config.mts'], { spawnSyncFn, env: hookEnv, log: () => {} });
    const [, , opts] = spawnSyncFn.mock.calls[0];
    expect(opts.env.GIT_DIR).toBeUndefined();
    expect(opts.env.GIT_INDEX_FILE).toBeUndefined();
    expect(opts.env.PATH).toBe('/usr/bin');
  });
});
