import { describe, expect, it } from 'vitest';
import { HOT_ROUTES, judge, judgeAll, type RouteResult } from './budgets';

const route = HOT_ROUTES[0] ?? {
  id: 'none',
  method: 'GET' as const,
  path: '/',
  p95BudgetMs: 1,
  maxErrorRate: 0,
};
const ok: RouteResult = { id: route.id, requests: 1000, non2xx: 0, p50Ms: 5, p95Ms: 20 };

describe('load budgets (T-729)', () => {
  it('passes a route inside its budget', () => {
    expect(judge(route, ok)).toEqual({ id: route.id, ok: true, reasons: [] });
  });

  it('fails a slow p95 and names the numbers', () => {
    const v = judge(route, { ...ok, p95Ms: route.p95BudgetMs + 1 });
    expect(v.ok).toBe(false);
    expect(v.reasons[0]).toContain('over the');
  });

  it('fails any error when no errors are allowed', () => {
    expect(judge(route, { ...ok, non2xx: 1 }).ok).toBe(false);
  });

  it('fails a route that completed no requests', () => {
    expect(judge(route, { ...ok, requests: 0, non2xx: 0 }).ok).toBe(false);
  });

  it('every hot route needs a result, and unknown results are rejected', () => {
    const all = HOT_ROUTES.map((r) => ({ ...ok, id: r.id }));
    expect(judgeAll(HOT_ROUTES, all).ok).toBe(true);
    expect(judgeAll(HOT_ROUTES, all.slice(1)).ok).toBe(false);
    expect(judgeAll(HOT_ROUTES, [...all, { ...ok, id: 'nope' }]).ok).toBe(false);
  });

  it('route ids are unique and every budget is positive', () => {
    expect(new Set(HOT_ROUTES.map((r) => r.id)).size).toBe(HOT_ROUTES.length);
    for (const r of HOT_ROUTES) expect(r.p95BudgetMs).toBeGreaterThan(0);
  });
});

describe('percentile', () => {
  it('uses nearest rank', async () => {
    const { percentile } = await import('./measure');
    const xs = Array.from({ length: 100 }, (_, i) => i + 1);
    expect(percentile(xs, 50)).toBe(50);
    expect(percentile(xs, 95)).toBe(95);
    expect(percentile([], 95)).toBe(0);
    expect(percentile([7], 95)).toBe(7);
  });
});
