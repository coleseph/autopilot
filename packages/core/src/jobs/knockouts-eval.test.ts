/**
 * Knockout recall gate (T-306 AC 2) on the labelled set, for the deterministic half of the
 * pipeline. The model half is graded by T-113's `match` grader in replay and nightly live runs
 * (fixtures/evals/extractKnockouts/eval.draft.json); this test pins the floor the detector alone
 * must hold, so a model outage or a refusal can never take recall below it.
 */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { detectKnockouts, validateKnockouts } from './enrichment-validate.js';
import type { KnockoutKind } from './knockouts.data.js';

interface Case {
  id: string;
  input: { title: string; description: string };
  expected: { knockouts: { kind: KnockoutKind; required: boolean }[] };
  tags: string[];
}

const FILE = fileURLToPath(
  new URL('../../../../fixtures/evals/extractKnockouts/golden.jsonl', import.meta.url),
);
const CASES: Case[] = readFileSync(FILE, 'utf8')
  .split('\n')
  .filter((l) => l !== '')
  .map((l) => JSON.parse(l) as Case);

const GATED: KnockoutKind[] = ['citizenship', 'clearance', 'licence', 'on_site'];
const DETECTOR_RECALL_FLOOR = 0.95;

const found = (c: Case) => detectKnockouts(c.input.description);

describe('labelled knockout set', () => {
  it('has the required coverage', () => {
    expect(CASES.length).toBeGreaterThanOrEqual(300);
    const required = (k: string) =>
      CASES.filter((c) => c.expected.knockouts.some((e) => e.kind === k && e.required)).length;
    for (const k of GATED) expect(required(k)).toBeGreaterThanOrEqual(30);
    expect(required('no_sponsorship')).toBeGreaterThanOrEqual(30);
    expect(CASES.filter((c) => c.tags.includes('negative')).length).toBeGreaterThanOrEqual(80);
  });

  it.each(GATED)('detector recall on required %s knockouts is at least the floor', (kind) => {
    const positives = CASES.filter((c) =>
      c.expected.knockouts.some((e) => e.kind === kind && e.required),
    );
    const hit = positives.filter((c) => found(c).some((k) => k.kind === kind && k.required));
    const missed = positives.filter((c) => !hit.includes(c)).map((c) => c.id);
    const recall = hit.length / positives.length;
    expect(recall, `missed ${missed.join(', ')}`).toBeGreaterThanOrEqual(DETECTOR_RECALL_FLOOR);
  });

  it('detector recall on required no_sponsorship knockouts', () => {
    const positives = CASES.filter((c) =>
      c.expected.knockouts.some((e) => e.kind === 'no_sponsorship'),
    );
    const hit = positives.filter((c) => found(c).some((k) => k.kind === 'no_sponsorship'));
    const missed = positives.filter((c) => !hit.includes(c)).map((c) => c.id);
    expect(hit.length / positives.length, `missed ${missed.join(', ')}`).toBeGreaterThanOrEqual(
      DETECTOR_RECALL_FLOOR,
    );
  });

  it('the detector stays quiet on every negative (precision)', () => {
    const noisy = CASES.filter(
      (c) => c.tags.includes('negative') && found(c).some((k) => k.required),
    );
    expect(noisy.map((c) => c.id)).toEqual([]);
  });

  it('the detector does not flag optional wording as required', () => {
    const optional = CASES.filter((c) => c.tags.includes('optional'));
    const wrong = optional.filter((c) => found(c).some((k) => k.required));
    expect(wrong.map((c) => c.id)).toEqual([]);
  });

  it('validation keeps every detector hit even when the model returns nothing', () => {
    const c = CASES.find((x) => x.id === 'ko-clearance-000');
    expect(c).toBeDefined();
    const v = validateKnockouts(c?.input.description ?? '', []);
    expect(v.knockouts.some((k) => k.kind === 'clearance' && k.source === 'detector')).toBe(true);
  });
});
