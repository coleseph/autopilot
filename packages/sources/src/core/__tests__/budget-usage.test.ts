/** Sampling of the crawl.host.budget_used metric (T-714 §6.4). */
import { describe, expect, it } from 'vitest';
import { budgetUsageSampler, type BudgetUsageSample } from '../budget-usage.js';
import type { Clock } from '../politeness.js';

const ATS = 'boards-api.greenhouse.io';

function setup(opts: { maxHosts?: number } = {}) {
  const now = { t: 1_000_000 };
  const clock: Clock = { now: () => now.t, sleep: () => Promise.resolve() };
  const out: BudgetUsageSample[] = [];
  const onAdmit = budgetUsageSampler({
    emit: (s) => out.push(s),
    clock,
    ...(opts.maxHosts === undefined ? {} : { maxHosts: opts.maxHosts }),
  });
  return { now, out, onAdmit };
}

describe('budgetUsageSampler', () => {
  it('reports a host at most once a minute while its ratio stays in one 0.1 step', () => {
    const { now, out, onAdmit } = setup();
    for (let used = 1; used <= 500; used += 1) onAdmit(ATS, used, 6_000);
    expect(out).toEqual([{ hostClass: 'ats_api', ratio: 0 }]);
    now.t += 59_999;
    onAdmit(ATS, 501, 6_000);
    expect(out).toHaveLength(1);
    now.t += 1;
    onAdmit(ATS, 502, 6_000);
    expect(out).toEqual([
      { hostClass: 'ats_api', ratio: 0 },
      { hostClass: 'ats_api', ratio: 0.084 },
    ]);
  });

  it('reports at once when the ratio climbs into a higher step, so the peak is never missed', () => {
    const { out, onAdmit } = setup();
    // 6,000 admits in one instant: one line per 0.1 step, not one per admit.
    for (let used = 1; used <= 6_000; used += 1) onAdmit(ATS, used, 6_000);
    expect(out.map((s) => s.ratio)).toEqual([0, 0.1, 0.2, 0.3, 0.4, 0.5, 0.6, 0.7, 0.8, 0.9, 1]);
  });

  it('samples each host on its own and classes it by the crawl policy', () => {
    const { out, onAdmit } = setup();
    onAdmit(ATS, 1, 6_000);
    onAdmit('careers.example.com', 1, 600);
    onAdmit(ATS, 2, 6_000);
    expect(out).toEqual([
      { hostClass: 'ats_api', ratio: 0 },
      { hostClass: 'company', ratio: 0.002 },
    ]);
  });

  it('a new hour that resets the count reports again after the interval', () => {
    const { now, out, onAdmit } = setup();
    onAdmit(ATS, 5_400, 6_000);
    now.t += 60_000;
    onAdmit(ATS, 1, 6_000);
    expect(out.map((s) => s.ratio)).toEqual([0.9, 0]);
  });

  it('forgets the oldest host past maxHosts, and never emits a host name', () => {
    const { out, onAdmit } = setup({ maxHosts: 2 });
    onAdmit('a.example.com', 1, 600);
    onAdmit('b.example.com', 1, 600);
    onAdmit('c.example.com', 1, 600);
    onAdmit('a.example.com', 1, 600); // forgotten, so reported again
    onAdmit('c.example.com', 1, 600); // remembered
    expect(out).toHaveLength(4);
    expect(JSON.stringify(out)).not.toContain('example.com');
  });

  it('ignores a zero cap', () => {
    const { out, onAdmit } = setup();
    onAdmit(ATS, 1, 0);
    expect(out).toEqual([]);
  });
});
