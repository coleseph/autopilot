import type { InsightView, InsightsResponse } from '@autopilot/contracts';
import { MIN_SAMPLE, MIN_CONFIDENCE, computeStats } from '@autopilot/core';
import {
  auditEvents,
  decideRecommendation,
  listRecommendations,
  loadOutcomeFacts,
  type RecommendationRow,
  type Tx,
} from '@autopilot/db';
import type { UserTx } from '../deps';
import type { InsightsService } from './types';

const db = (tx: UserTx): Tx => tx as Tx;
const RULES: ReadonlySet<string> = new Set(['raise_fit_threshold', 'cover_letter', 'apply_early']);
const STATUSES: ReadonlySet<string> = new Set(['new', 'applied', 'dismissed']);

const obj = (v: unknown): Record<string, unknown> | null =>
  typeof v === 'object' && v !== null && !Array.isArray(v) ? (v as Record<string, unknown>) : null;
const num = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null);

function group(v: unknown): InsightView['better'] | null {
  const g = obj(v);
  if (g === null || typeof g.label !== 'string') return null;
  const n = num(g.n);
  const k = num(g.k);
  const mean = num(g.mean);
  const lo = num(g.lo);
  const hi = num(g.hi);
  if (n === null || k === null || mean === null || lo === null || hi === null) return null;
  return { label: g.label, n, k, mean, lo, hi };
}

function action(v: unknown): InsightView['action'] | null {
  const a = obj(v);
  if (a === null) return null;
  if (a.kind === 'set_min_fit' && num(a.value) !== null)
    return { kind: 'set_min_fit', value: a.value as number };
  if (a.kind === 'attach_cover_letter') return { kind: 'attach_cover_letter' };
  if (a.kind === 'apply_early' && num(a.maxPostingAgeDays) !== null)
    return { kind: 'apply_early', maxPostingAgeDays: a.maxPostingAgeDays as number };
  return null;
}

/**
 * A stored row becomes a view only when it parses and meets the minimum on both sides, whatever was
 * stored: the gate is applied again here so a group under the minimum is never shown (T-724 AC 2).
 */
export function toView(r: RecommendationRow): InsightView | null {
  const stats = obj(r.statsPayload);
  const act = action(r.payload);
  const better = group(stats?.better);
  const worse = group(stats?.worse);
  const confidence = num(stats?.confidence);
  if (!RULES.has(r.ruleKey) || !STATUSES.has(r.status)) return null;
  if (act === null || better === null || worse === null || confidence === null) return null;
  if (better.n < MIN_SAMPLE || worse.n < MIN_SAMPLE || confidence < MIN_CONFIDENCE) return null;
  return {
    id: r.id,
    ruleKey: r.ruleKey as InsightView['ruleKey'],
    status: r.status as InsightView['status'],
    narrative: r.narrative,
    action: act,
    better,
    worse,
    confidence,
    createdAt: r.createdAt.toISOString(),
  };
}

const ORDER: Record<string, number> = { new: 0, applied: 1, dismissed: 2 };

export function createInsightsService(): InsightsService {
  return {
    async list(tx, userId): Promise<InsightsResponse> {
      // One query at a time: a transaction has one client (T-807).
      const rows = await listRecommendations(db(tx), userId);
      const facts = await loadOutcomeFacts(db(tx), userId);
      const items = rows
        .flatMap((r) => toView(r) ?? [])
        .sort((a, b) => (ORDER[a.status] ?? 3) - (ORDER[b.status] ?? 3));
      return { minSample: MIN_SAMPLE, totals: computeStats(facts).totals, items };
    },
    async decide(tx, userId, id, status) {
      const done = await decideRecommendation(db(tx), userId, id, status);
      if (!done) return null;
      // Same transaction as the decision, so the advice trail has no gaps (T-604, CO-8 reviews).
      await db(tx)
        .insert(auditEvents)
        .values({
          userId,
          actor: `user:${userId}`,
          action: status === 'applied' ? 'insights.accept' : 'insights.dismiss',
          targetType: 'recommendation',
          targetId: id,
          reason: 'user_request',
        });
      return { id, status };
    },
  };
}
