/**
 * The ci.yml gitleaks job must never scan `git log --all` (T-702 follow-up, watchdog): with fetch-depth 0
 * that includes every remote branch, so a stale or unmerged branch fails a push to main although main's own
 * history is clean. Every `gitleaks detect` in the job names its range with --log-opts.
 */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const ci = readFileSync(
  fileURLToPath(new URL('../../.github/workflows/ci.yml', import.meta.url)),
  'utf8',
);
const job = ci.slice(ci.indexOf('\n  gitleaks:'), ci.indexOf('\n  deps:'));
const detects = job.split('\n').filter((l) => /^\s*gitleaks detect\b/u.test(l));

describe('ci.yml gitleaks job', () => {
  it('has a pull request range and a push range, and no unbounded scan', () => {
    expect(detects).toHaveLength(2);
    for (const line of detects) expect(line).toMatch(/--log-opts "[^"]+"/u);
  });

  it('scans a push from the pushed commit, and a pull request from its base to its head', () => {
    expect(detects.some((l) => l.includes('--log-opts "$PUSH_SHA"'))).toBe(true);
    expect(detects.some((l) => l.includes('--log-opts "$BASE_SHA..$HEAD_SHA"'))).toBe(true);
    expect(job).toMatch(/PUSH_SHA: \$\{\{ github\.sha \}\}/u);
  });
});
