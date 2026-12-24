import { z } from 'zod';
import { Id, strict } from '../common';
import { defineContract, withMobile, type AuthPolicy } from '../route';

/**
 * Insights (T-724, T-507): what the user's own outcomes suggest, with the evidence behind each
 * suggestion. A suggestion is listed only when both groups it compares reach `minSample`; below
 * that the response says how far along the user is instead. Nothing is ever applied automatically:
 * `accept` records that the user took the advice, `dismiss` hides it.
 */
const WEB: AuthPolicy = { kind: 'authenticated', audiences: ['web'] };

export const InsightGroup = z.object({
  label: z.string(),
  /** Resolved applications in the group, and how many of them got a positive reply. */
  n: z.number().int().nonnegative(),
  k: z.number().int().nonnegative(),
  /** Posterior mean and the 90% interval, 0..1. */
  mean: z.number(),
  lo: z.number(),
  hi: z.number(),
});

export const InsightAction = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('set_min_fit'), value: z.number() }),
  z.object({ kind: z.literal('attach_cover_letter') }),
  z.object({ kind: z.literal('apply_early'), maxPostingAgeDays: z.number() }),
]);

export const InsightStatus = z.enum(['new', 'applied', 'dismissed']);

export const InsightView = z.object({
  id: Id,
  ruleKey: z.enum(['raise_fit_threshold', 'cover_letter', 'apply_early']),
  status: InsightStatus,
  narrative: z.string().nullable(),
  action: InsightAction,
  better: InsightGroup,
  worse: InsightGroup,
  /** P(better group really is better), 0..1. */
  confidence: z.number(),
  createdAt: z.iso.datetime(),
});
export type InsightView = z.infer<typeof InsightView>;

export const InsightsResponse = z.object({
  /** Fewest resolved applications each compared group needs before advice is shown. */
  minSample: z.number().int().positive(),
  /** Counts over all the user's submitted applications; zeros before the first one. */
  totals: z.object({
    submitted: z.number().int().nonnegative(),
    resolved: z.number().int().nonnegative(),
    positive: z.number().int().nonnegative(),
    pending: z.number().int().nonnegative(),
  }),
  /** Suggestions that meet the minimum on both sides, still open first. */
  items: z.array(InsightView),
});
export type InsightsResponse = z.infer<typeof InsightsResponse>;

export const insightsList = defineContract({
  id: 'insights.list',
  method: 'GET',
  path: '/v1/insights',
  response: InsightsResponse,
  auth: withMobile(WEB),
});

const Params = strict({ insightId: Id });
const Decided = z.object({ id: Id, status: InsightStatus });

export const insightsAccept = defineContract({
  id: 'insights.accept',
  method: 'POST',
  path: '/v1/insights/:insightId/accept',
  params: Params,
  response: Decided,
  auth: withMobile(WEB),
});

export const insightsDismiss = defineContract({
  id: 'insights.dismiss',
  method: 'POST',
  path: '/v1/insights/:insightId/dismiss',
  params: Params,
  response: Decided,
  auth: withMobile(WEB),
});
