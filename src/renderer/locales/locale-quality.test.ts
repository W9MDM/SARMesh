import { execFileSync } from 'child_process';
import path from 'path';
import { describe, expect, it } from 'vitest';

// check-i18n.mjs walks 15 locale files and takes ~3s alone, over vitest's 5s
// default once the suite runs in parallel. Give it headroom.
const CHECK_I18N_TIMEOUT_MS = 60_000;

describe('locale translation files', () => {
  it(
    'passes check:i18n (keys, no CAT/XML artifacts, placeholder parity vs English)',
    () => {
      const projectRoot = path.resolve(import.meta.dirname ?? __dirname, '..', '..', '..');
      const output = execFileSync('node', [path.join(projectRoot, 'scripts', 'check-i18n.mjs')], {
        encoding: 'utf8',
        stdio: 'pipe',
        cwd: projectRoot,
      });
      expect(output).toContain('check:i18n passed');
    },
    CHECK_I18N_TIMEOUT_MS,
  );
});
