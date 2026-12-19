import { describe, expect, it } from 'vitest';
import { scoreFit } from './fit.js';
import {
  RERANK_LIMIT,
  RERANK_REASON_MAX,
  applyRerank,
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
