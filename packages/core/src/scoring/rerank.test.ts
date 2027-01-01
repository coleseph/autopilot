import { describe, expect, it } from 'vitest';
import { scoreFit } from './fit.js';
import {
  RERANK_LIMIT,
  RERANK_REASON_MAX,
  RERANK_RETRY_AFTER_HOURS,
  applyRerank,
  planRerankCalls,
  rerankDue,
  rerankKey,
  type StoredRerank,
  cleanReason,
  rerankRef,
  selectForRerank,
  type RerankCandidate,
} from './rerank.js';
import type { FitResult } from './types.js';
import { NOW, job, seeker } from './__tests__/builders.js';

function fake(status: 'scored' | 'knocked_out', score: number): FitResult {
  const base = scoreFit(job(), seeker(), { now: NOW });
  if (base.status === 'filtered') throw new Error('builder job is filtered');
  return { ...base, status, score };
}

describe('selectForRerank', () => {
  it('takes only scored jobs, best first, at most the limit, ties by id', () => {
    const c: RerankCandidate[] = [
      { jobId: 'b', result: fake('scored', 50) },
      { jobId: 'a', result: fake('scored', 50) },
      { jobId: 'k', result: fake('knocked_out', 0) },
      {
        jobId: 'f',
        result: { status: 'filtered', reason: 'job_closed', weightsVersion: 'fit-w1' },
      },
      { jobId: 'c', result: fake('scored', 90) },
    ];
    expect(selectForRerank(c)).toEqual(['c', 'a', 'b']);
    expect(selectForRerank(c, 2)).toEqual(['c', 'a']);
    const many = Array.from({ length: 30 }, (_, i) => ({
      jobId: `j${String(i).padStart(2, '0')}`,
      result: fake('scored', i),
    }));
    expect(selectForRerank(many)).toHaveLength(RERANK_LIMIT);
    expect(selectForRerank(many)[0]).toBe('j29');
  });
});

describe('applyRerank', () => {
  const ids = ['job-a', 'job-b', 'job-c'];

  it('maps refs to job ids and keeps reasons', () => {
    const m = applyRerank(ids, [
      { ref: rerankRef(0), fit: 0.9, reason: 'Go backend matches.' },
      { ref: 'j3', fit: 0.1, reason: 'Different field.' },
    ]);
    expect(m.get('job-a')).toEqual({ value: 0.9, note: 'Go backend matches.' });
    expect(m.get('job-c')).toEqual({ value: 0.1, note: 'Different field.' });
    expect(m.has('job-b')).toBe(false);
  });

  it('drops unknown refs, repeats and out-of-range values', () => {
    const m = applyRerank(ids, [
      { ref: 'j9', fit: 1, reason: 'invented' },
      { ref: 'j1', fit: 0.4, reason: 'first' },
      { ref: 'j1', fit: 1, reason: 'repeat' },
      { ref: 'j2', fit: Number.NaN, reason: 'nan' },
      { ref: 'j3', fit: 1.5, reason: 'too high' },
    ]);
    expect([...m.keys()]).toEqual(['job-a']);
    expect(m.get('job-a')?.note).toBe('first');
  });

  it('cleans reasons to one bounded line', () => {
    expect(cleanReason('  a\n\tb\u0000 c  ')).toBe('a b c');
    expect(cleanReason('x'.repeat(500))).toHaveLength(RERANK_REASON_MAX);
    expect(applyRerank(['j'], [{ ref: 'j1', fit: 0.5, reason: '\n\n' }]).get('j')?.note).toBe(
      'model review',
    );
  });

  it('moves the raw score by at most the rerank weight', () => {
    const low = scoreFit(job(), seeker(), { now: NOW, rerank: { value: 0, note: 'x' } });
    const high = scoreFit(job(), seeker(), { now: NOW, rerank: { value: 1, note: 'x' } });
    if (low.status === 'filtered' || high.status === 'filtered') throw new Error('filtered');
    expect(high.raw - low.raw).toBeLessThanOrEqual(0.1 + 1e-9);
  });
});

describe('T-979 rerankKey', () => {
  const sha = (t: string) => `h(${t})`;
  const parts = { route: 'v1|m|low', seekerText: 'Titles: A', jobLine: 'Engineer | Python' };
  it('depends on the route, the seeker text and the job line, and on nothing else', () => {
    const k = rerankKey(parts, sha);
    expect(rerankKey({ ...parts }, sha)).toBe(k);
    expect(rerankKey({ ...parts, route: 'v2|m|low' }, sha)).not.toBe(k);
    expect(rerankKey({ ...parts, seekerText: 'Titles: A\nSkills: Go' }, sha)).not.toBe(k);
    expect(rerankKey({ ...parts, jobLine: 'Engineer | Python; Go' }, sha)).not.toBe(k);
    // The fields cannot be shifted into each other.
    expect(rerankKey({ route: 'a', seekerText: 'b\nc', jobLine: 'd' }, sha)).not.toBe(
      rerankKey({ route: 'a\nb', seekerText: 'c', jobLine: 'd' }, sha),
    );
  });
});

describe('T-979 rerankDue (D4, D5)', () => {
  const H = 3_600_000;
  const now = 1_000 * H;
  const stored = (over: Partial<StoredRerank>): StoredRerank => ({
    key: 'k1',
    hasAnswer: false,
    tries: 0,
    triedAtMs: null,
    ...over,
  });
  it.each([
    ['no row', null, 'k1', { due: true, tries: 0 }],
    [
      'another key with an answer',
      stored({ key: 'k0', hasAnswer: true }),
      'k1',
      { due: true, tries: 0 },
    ],
    [
      'another key after three tries starts over',
      stored({ key: 'k0', tries: 3, triedAtMs: now }),
      'k1',
      { due: true, tries: 0 },
    ],
    [
      'the same key with an answer',
      stored({ hasAnswer: true }),
      'k1',
      { due: false, why: 'reused' },
    ],
    ['the same key, no answer, never tried', stored({}), 'k1', { due: true, tries: 0 }],
    [
      'one try, 23 hours ago',
      stored({ tries: 1, triedAtMs: now - 23 * H }),
      'k1',
      { due: false, why: 'waiting' },
    ],
    [
      'one try, 24 hours ago',
      stored({ tries: 1, triedAtMs: now - RERANK_RETRY_AFTER_HOURS * H }),
      'k1',
      { due: true, tries: 1 },
    ],
    [
      'two tries, 25 hours ago',
      stored({ tries: 2, triedAtMs: now - 25 * H }),
      'k1',
      { due: true, tries: 2 },
    ],
    [
      'three tries, a year ago',
      stored({ tries: 3, triedAtMs: now - 8_760 * H }),
      'k1',
      { due: false, why: 'given_up' },
    ],
    [
      'tries with no time recorded',
      stored({ tries: 1, triedAtMs: null }),
      'k1',
      { due: true, tries: 1 },
    ],
  ] as const)('%s', (_name, row, key, expected) => {
    expect(rerankDue(key, row, now)).toEqual(expected);
  });
});

describe('T-979 planRerankCalls (D5)', () => {
  const jobs = (n: number, tries: number, p = 'j') =>
    Array.from({ length: n }, (_, i) => ({ jobId: `${p}${String(i)}`, tries }));
  it('sends first tries together, second tries by five, third tries alone, never mixed', () => {
    expect(planRerankCalls([])).toEqual([]);
    expect(planRerankCalls(jobs(20, 0))).toEqual([jobs(20, 0).map((j) => j.jobId)]);
    expect(planRerankCalls(jobs(12, 1)).map((c) => c.length)).toEqual([5, 5, 2]);
    expect(planRerankCalls(jobs(3, 2))).toEqual([['j0'], ['j1'], ['j2']]);
    const mixed = planRerankCalls([...jobs(2, 0, 'a'), ...jobs(1, 1, 'b'), ...jobs(1, 2, 'c')]);
    expect(mixed).toEqual([['a0', 'a1'], ['b0'], ['c0']]);
  });
  it('20 jobs that never answer cost 1 + 4 + 20 calls in all, then nothing', () => {
    const all = jobs(20, 0);
    const calls =
      planRerankCalls(all).length +
      planRerankCalls(all.map((j) => ({ ...j, tries: 1 }))).length +
      planRerankCalls(all.map((j) => ({ ...j, tries: 2 }))).length;
    expect(calls).toBe(1 + 4 + 20);
  });
});
