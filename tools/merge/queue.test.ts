/** T-809: what the merge queue lands, and when it asks for the branch to be tested again. */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  decide,
  type Facts,
  isCarrier,
  overlap,
  REQUIRED_CHECKS,
  sayOf,
  workspaceDeps,
} from './queue.ts';

const good: Facts = {
  labels: ['merge-queue'],
  draft: false,
  fromThisRepo: true,
  checks: { 'ci-ok': 'success', CodeQL: 'success' },
  mainResult: 'success',
  conflict: false,
  rejected: false,
  review: { ok: true },
  lockIsStale: false,
};
const outcome = (f: Partial<Facts>): string => decide({ ...good, ...f }).do;

describe('decide', () => {
  it('merges only when everything holds', () => {
    expect(outcome({})).toBe('merge');
    expect(outcome({ review: undefined })).toBe('merge');
  });
  it('waits on forks, drafts, reviews and unfinished checks', () => {
    expect(outcome({ fromThisRepo: false })).toBe('wait');
    expect(outcome({ draft: true })).toBe('wait');
    expect(outcome({ rejected: true })).toBe('wait');
    expect(outcome({ review: { ok: false, why: 'x' } })).toBe('wait');
    expect(outcome({ checks: { 'ci-ok': 'pending', CodeQL: 'success' } })).toBe('wait');
    expect(outcome({ checks: { 'ci-ok': 'success', CodeQL: 'missing' } })).toBe('wait');
  });
  it('tells the branch owner about a conflict or a red check', () => {
    expect(outcome({ conflict: true })).toBe('tell');
    for (const r of ['failure', 'cancelled', 'skipped', 'neutral', 'timed_out'])
      expect(outcome({ checks: { 'ci-ok': r, CodeQL: 'success' } })).toBe('tell');
  });
  it('needs the code-scanning result as well as the CodeQL job', () => {
    expect(REQUIRED_CHECKS.filter((c) => c.name === 'CodeQL').map((c) => c.app)).toEqual([
      'github-actions',
      'github-advanced-security',
    ]);
    const checks = { 'ci-ok': 'success', CodeQL: 'success', 'CodeQL alerts': 'failure' };
    expect(outcome({ checks })).toBe('tell');
  });
  it('lands only the repair while main is red', () => {
    expect(outcome({ mainResult: 'failure' })).toBe('wait');
    expect(outcome({ mainResult: 'failure', labels: ['merge-queue', 'fixes-main'] })).toBe('merge');
  });
  it('T-887: lets nothing past a red main, a missing review or a failed check because it goes first', () => {
    const labels = ['merge-queue', 'goes-first'];
    const failed = { 'ci-ok': 'failure', CodeQL: 'success' };
    for (const f of [
      { mainResult: 'failure' },
      { review: { ok: false, why: 'no watchdog review yet' } as const },
      { checks: failed, lockIsStale: true },
      { checks: failed },
      { slow: 'pending' } as const,
    ]) {
      expect(outcome({ ...f, labels })).not.toBe('merge');
      expect(outcome({ ...f, labels })).toBe(outcome(f));
    }
  });
  it('re-runs a test lock that failed before the approval', () => {
    const checks = { 'ci-ok': 'failure', CodeQL: 'success' };
    expect(outcome({ checks, lockIsStale: true })).toBe('rerun');
    expect(outcome({ checks, lockIsStale: true, review: { ok: false, why: 'x' } })).toBe('wait');
  });
});

describe('overlap', () => {
  const deps = new Map([
    ['apps/api', new Set(['packages/db', 'packages/contracts'])],
    ['apps/web', new Set(['packages/contracts'])],
    ['packages/db', new Set(['packages/contracts'])],
    ['packages/contracts', new Set<string>()],
  ]);
  it('is empty for work that cannot meet', () => {
    expect(overlap(['apps/web/a.ts'], ['apps/api/b.ts'], deps)).toBeUndefined();
    expect(overlap(['docs/a.md'], ['tools/ci/x.ts'], deps)).toBeUndefined();
    expect(overlap(['apps/web/a.ts'], [], deps)).toBeUndefined();
  });
  it('sees the same file, the same workspace and either side of a dependency', () => {
    expect(overlap(['docs/a.md'], ['docs/a.md'], deps)).toBe('docs/a.md');
    expect(overlap(['apps/web/a.ts'], ['apps/web/b.ts'], deps)).toBe('apps/web');
    expect(overlap(['apps/api/a.ts'], ['packages/db/b.ts'], deps)).toBeDefined();
    expect(overlap(['packages/contracts/a.ts'], ['apps/web/b.ts'], deps)).toBeDefined();
  });
  it('treats build and CI files as touching everything but docs', () => {
    expect(overlap(['apps/web/a.ts'], ['pnpm-lock.yaml'], deps)).toBeDefined();
    expect(overlap(['tools/ci/a.ts'], ['apps/web/b.ts'], deps)).toBeDefined();
  });
  it('reads the real workspace graph', () => {
    const real = workspaceDeps(fileURLToPath(new URL('../../', import.meta.url)));
    expect(real.get('apps/api')?.has('packages/db')).toBe(true);
    expect(real.get('packages/contracts')?.has('packages/db')).toBe(false);
  });
});

describe('carriers', () => {
  it('matches doc 09 section 3', () => {
    for (const p of [
      'packages/db/src/tx.ts',
      'packages/crypto/a.ts',
      'packages/llm-gateway/a.ts',
      'packages/core/src/state-machine/a.ts',
      'packages/core/src/policy/a.ts',
      'packages/core/src/provenance/a.ts',
      'packages/ats-core/a.ts',
      'apps/extension/src/background/a.ts',
      'infra/a.ts',
    ])
      expect(isCarrier(p)).toBe(true);
    expect(isCarrier('packages/core/src/index.ts')).toBe(false);
  });
});

describe('the log of a queue run', () => {
  it('T-887: says that a conflict waits for the train, and names the work it does start', () => {
    const prep = { do: 'prep', why: 'it conflicts with main' } as const;
    expect(sayOf(prep, false)).toBe('prep: it conflicts with main');
    expect(sayOf(prep, true)).toBe(
      'wait: it conflicts with main, and main is taken in once the train has landed',
    );
    // A car of that train: it conflicts with main until its turn comes, and that is nobody's work.
    expect(sayOf(prep, true, true)).toMatch(/^wait: the train that is landing gives it main/u);
    expect(sayOf({ do: 'merge' }, false)).toBe('ready');
  });
});

describe('merge-queue.yml', () => {
  const text = readFileSync(
    fileURLToPath(new URL('../../.github/workflows/merge-queue.yml', import.meta.url)),
    'utf8',
  );
  it('runs only main, one run at a time, and never on a pull request event', () => {
    expect(text).toContain("if: github.ref == 'refs/heads/main'");
    expect(text).toContain('cancel-in-progress: false');
    expect(text).not.toMatch(/^ {2}(pull_request|pull_request_target|issue_comment):/mu);
    expect(text).not.toMatch(/\bref: /u);
  });
});
