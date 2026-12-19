/** T-309 AC 3: on a labelled set, "good fit" labels correlate ≥ 0.6 with the score (Spearman). */
import { describe, expect, it } from 'vitest';
import { scoreFit } from './fit.js';
import { LABELLED } from './__tests__/labelled.js';
import { NOW, seeker } from './__tests__/builders.js';

/** Average ranks (ties share the mean rank), 1-based. */
function ranks(xs: readonly number[]): number[] {
  const order = xs.map((v, i) => ({ v, i })).sort((a, b) => a.v - b.v);
  const out = new Array<number>(xs.length).fill(0);
  for (let i = 0; i < order.length;) {
    let j = i;
    while (j + 1 < order.length && order[j + 1]?.v === order[i]?.v) j++;
    const r = (i + j) / 2 + 1;
    for (let k = i; k <= j; k++) out[order[k]?.i ?? 0] = r;
    i = j + 1;
  }
  return out;
}

function pearson(a: readonly number[], b: readonly number[]): number {
  const n = a.length;
  const ma = a.reduce((s, x) => s + x, 0) / n;
  const mb = b.reduce((s, x) => s + x, 0) / n;
  let num = 0;
  let da = 0;
  let db = 0;
  for (let i = 0; i < n; i++) {
    const x = (a[i] ?? 0) - ma;
    const y = (b[i] ?? 0) - mb;
    num += x * y;
    da += x * x;
    db += y * y;
  }
  return num / Math.sqrt(da * db);
}

export const spearman = (a: readonly number[], b: readonly number[]): number =>
  pearson(ranks(a), ranks(b));

describe('labelled ranking eval (AC 3)', () => {
  const s = seeker();
  const rows = LABELLED.map((c) => {
    const r = scoreFit(c.job, s, { now: NOW });
    if (r.status === 'filtered')
      throw new Error(`${c.name}: filtered (${r.reason}); labelled cases must reach ranking`);
    return { name: c.name, label: c.label, score: r.score };
  });

  it('has at least 30 cases covering every label', () => {
    expect(rows.length).toBeGreaterThanOrEqual(30);
    expect(new Set(rows.map((r) => r.label)).size).toBe(5);
  });

  it('Spearman correlation between labels and scores is at least 0.6', () => {
    const rho = spearman(
      rows.map((r) => r.label),
      rows.map((r) => r.score),
    );
    expect(rho, JSON.stringify(rows, null, 1)).toBeGreaterThanOrEqual(0.6);
  });

  it('every 5 outranks every 1', () => {
    const fives = rows.filter((r) => r.label === 5).map((r) => r.score);
    const ones = rows.filter((r) => r.label === 1).map((r) => r.score);
    expect(Math.min(...fives)).toBeGreaterThan(Math.max(...ones));
  });
});
