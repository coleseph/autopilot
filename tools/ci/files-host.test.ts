/**
 * T-702 design section 15: downloads are signed against the clean bucket's own regional host, so there is
 * no `files.<domain>` host and no FILES_ENDPOINT. This keeps the removed names from coming back, because
 * a setting nothing serves would sign URLs that fail in production.
 */
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const root = fileURLToPath(new URL('../../', import.meta.url));
const SELF = 'tools/ci/files-host.test.ts';

describe('files host (T-702 section 15)', () => {
  it('has no FILES_ENDPOINT, downloadClient or hosts.files in code, tests, infra or runbooks', () => {
    let out = '';
    try {
      out = execFileSync(
        'git',
        [
          'grep',
          '-nE',
          'FILES_ENDPOINT|downloadClient|hosts\\.files|files\\.\\$\\{',
          '--',
          'apps',
          'packages',
          'infra',
          'tools',
          'docs/runbooks',
          ':!docs/design',
        ],
        { cwd: root, encoding: 'utf8' },
      );
    } catch (err) {
      // git grep exits 1 when nothing matches, which is the passing case.
      if ((err as { status?: number }).status !== 1) throw err;
    }
    const hits = out.split('\n').filter((l) => l !== '' && !l.startsWith(`${SELF}:`));
    expect(hits).toEqual([]);
  });
});
