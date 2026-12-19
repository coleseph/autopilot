/**
 * Adversarial inputs for every regex that scans resume text (CodeQL js/polynomial-redos): each
 * function must stay fast on 60k-character runs of the characters that would make it backtrack.
 */
import { describe, expect, it } from 'vitest';
import { numbersIn } from './faithfulness.js';
import { findResumeName } from './name-check.js';
import { normalizeFactText, normalizeResumeText } from './normalize.js';
import { redactForModel } from './redact.js';

const N = 60_000;
const RUNS = ['0', ' ', '\t', '%', '.', '-', 'a', 'a.', '1 ', 'sin ', 'dob ', '0,', '+1'];

function timed(fn: () => unknown): number {
  const start = performance.now();
  fn();
  return performance.now() - start;
}

describe('linear-time text scanning', () => {
  it.each(RUNS)('run of %j', (unit) => {
    const evil = unit.repeat(Math.ceil(N / unit.length)).slice(0, N);
    for (const tail of ['', 'x', '@', '!', '\n']) {
      const s = evil + tail;
      expect(timed(() => numbersIn(s))).toBeLessThan(500);
      expect(timed(() => redactForModel(s))).toBeLessThan(500);
      expect(timed(() => findResumeName(s))).toBeLessThan(500);
      expect(timed(() => normalizeFactText(s))).toBeLessThan(500);
      expect(timed(() => normalizeResumeText(s))).toBeLessThan(500);
    }
  });
});
