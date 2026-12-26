import { describe, expect, it } from 'vitest';
import { planPageTasks, REREAD_NOTICE_DAYS, UNREACHABLE_AFTER } from './plan.js';
import type { TermsWatchTarget } from './targets.js';

const A = 'a'.repeat(64);
const B = 'b'.repeat(64);
const target = (rereadBy = '2027-06-23', more = false): TermsWatchTarget => ({
  url: 'https://example.test/terms',
  entries: [
    { key: 'greenhouse', rereadBy },
    ...(more ? [{ key: 'greenhouse/acme', rereadBy: '2030-01-01' }] : []),
  ],
});
const base = { target: target(), lastHash: A, failuresBefore: 0, today: '2026-12-26' };
const ok = (hash: string) => ({ ok: true as const, hash });

describe('terms watcher plan (T-953)', () => {
  it('the first good fetch is the baseline and opens nothing', () => {
    expect(planPageTasks({ ...base, lastHash: null, outcome: ok(A) })).toEqual([]);
  });

  it('the same hash opens nothing', () => {
    expect(planPageTasks({ ...base, outcome: ok(A) })).toEqual([]);
  });

  it('a different hash opens one changed task with both hashes', () => {
    expect(planPageTasks({ ...base, outcome: ok(B) })).toEqual([
      { kind: 'changed', entries: ['greenhouse'], oldHash: A, newHash: B },
    ]);
  });

  it('a task names every entry that uses the page', () => {
    const [task] = planPageTasks({ ...base, target: target('2027-06-23', true), outcome: ok(B) });
    expect(task?.entries).toEqual(['greenhouse', 'greenhouse/acme']);
  });

  it('one or two failures open nothing; the third in a row opens unreachable', () => {
    expect(UNREACHABLE_AFTER).toBe(3);
    expect(planPageTasks({ ...base, outcome: { ok: false }, failuresBefore: 0 })).toEqual([]);
    expect(planPageTasks({ ...base, outcome: { ok: false }, failuresBefore: 1 })).toEqual([]);
    expect(planPageTasks({ ...base, outcome: { ok: false }, failuresBefore: 2 })).toEqual([
      { kind: 'unreachable', entries: ['greenhouse'], oldHash: A, newHash: null },
    ]);
  });

  it('a failure never opens a changed task', () => {
    const kinds = planPageTasks({ ...base, outcome: { ok: false }, failuresBefore: 5 }).map(
      (t) => t.kind,
    );
    expect(kinds).toEqual(['unreachable']);
  });

  it('a re-read date 30 days away opens reread_due; 31 days away does not', () => {
    expect(REREAD_NOTICE_DAYS).toBe(30);
    const due = planPageTasks({ ...base, target: target('2027-01-25'), outcome: ok(A) });
    expect(due).toEqual([
      { kind: 'reread_due', entries: ['greenhouse'], oldHash: null, newHash: null },
    ]);
    expect(planPageTasks({ ...base, target: target('2027-01-26'), outcome: ok(A) })).toEqual([]);
  });

  it('a re-read date already past is still due, and only the due entries are named', () => {
    const t: TermsWatchTarget = {
      url: 'https://example.test/terms',
      entries: [
        { key: 'a', rereadBy: '2026-12-01' },
        { key: 'b', rereadBy: '2030-01-01' },
      ],
    };
    const [task] = planPageTasks({ ...base, target: t, outcome: ok(A) });
    expect(task).toEqual({ kind: 'reread_due', entries: ['a'], oldHash: null, newHash: null });
  });

  it('a changed page that is also due opens both, changed first', () => {
    const kinds = planPageTasks({ ...base, target: target('2027-01-01'), outcome: ok(B) }).map(
      (t) => t.kind,
    );
    expect(kinds).toEqual(['changed', 'reread_due']);
  });
});
