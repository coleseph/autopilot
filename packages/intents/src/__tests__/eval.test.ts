/**
 * T-205 AC 1: the labelled set (fixtures/evals/intents/labelled.jsonl, 1,000 questions) through the
 * deterministic pipeline, with the model stage absent so CI needs no fixtures for it. Questions the
 * lexicon and exemplars cannot place come back unknown; that counts as wrong unless the label is
 * unknown, so the model stage can only add accuracy (it never assigns a risky intent).
 */
import { describe, expect, it } from 'vitest';
import { TAXONOMY } from '../taxonomy/index.js';
import { loadLabelled, runEval } from './eval-support.js';

const rows = loadLabelled();

function explain(misses: { q: { question: string; label: string }; got: string }[]): string {
  return misses.map((m) => `${m.q.label} -> ${m.got}: ${m.q.question}`).join('\n');
}

describe('labelled intent set', () => {
  it('has 1,000 questions covering every intent', () => {
    expect(rows).toHaveLength(1_000);
    const labels = new Set(rows.map((r) => r.label));
    for (const d of TAXONOMY) expect(labels, d.key).toContain(d.key);
    expect(labels).toContain('unknown');
  });

  it('scores at least 97% with zero risky false matches', async () => {
    const r = await runEval(rows);
    expect(r.riskyFalseMatches, explain(r.misses)).toEqual([]);
    expect(r.accuracy, explain(r.misses)).toBeGreaterThanOrEqual(0.97);
  });

  it('holds the per-split floors (dev was tuned on; heldout is the honest number)', async () => {
    const dev = await runEval(rows.filter((r) => r.split === 'dev'));
    const heldout = await runEval(rows.filter((r) => r.split === 'heldout'));
    expect(dev.accuracy, explain(dev.misses)).toBeGreaterThanOrEqual(0.99);
    expect(heldout.accuracy, explain(heldout.misses)).toBeGreaterThanOrEqual(0.88);
    expect(heldout.riskyFalseMatches).toEqual([]);
  });
});
