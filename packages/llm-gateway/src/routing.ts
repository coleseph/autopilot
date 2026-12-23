/**
 * Runtime routing table (doc 04 section 8, ADR-0008). Every route the product will have is
 * listed here with its model, effort and token ceiling, so model choice lives in one file.
 * Routes are implemented by their owning items; the gateway refuses a route definition whose
 * model or effort differs from this table.
 */
import type { Effort, ModelId } from './models.js';

export interface RoutingEntry {
  readonly model: ModelId;
  readonly effort: Effort;
  readonly maxTokens: number;
  /**
   * Batch-eligible routes may be sent through the Message Batches API (gateway.submitBatch). Only
   * all-S0 routes with a shared cache may be: batches get no zero data retention, and
   * batchable-routes.test.ts fails the build for any other.
   */
  readonly batchable: boolean;
}

const sonnetLow = (maxTokens: number, batchable = true): RoutingEntry => ({
  model: 'claude-sonnet-5-5',
  effort: 'low',
  maxTokens,
  batchable,
});
const sonnet = (effort: Effort, maxTokens: number): RoutingEntry => ({
  model: 'claude-sonnet-5-5',
  effort,
  maxTokens,
  batchable: false,
});

export const ROUTING_TABLE = {
  extractRequirements: sonnetLow(4_000),
  extractKnockouts: sonnetLow(2_000),
  /** Combined requirements + knockouts (T-713): the two budgets summed, behind ENRICH_COMBINED_ROUTE. */
  extractJobFacts: sonnetLow(6_000),
  mapField: sonnetLow(1_500, false),
  classifyIntent: sonnetLow(1_000, false),
  /** Reads user mail (S2): never batched, a batch has no zero data retention (T-713). */
  classifyEmail: sonnetLow(1_000, false),
  /** Reads the user's profile (S1/S2): never batched (T-713). */
  rerankMatches: sonnetLow(3_000, false),
  parseResume: sonnet('medium', 12_000),
  tailorResume: sonnet('high', 12_000),
  answerFreeText: sonnet('medium', 4_000),
  coverLetter: sonnet('high', 6_000),
  draftStarStories: sonnet('high', 8_000),
  companyBrief: sonnet('medium', 2_000),
  coachFeedback: sonnet('medium', 6_000),
  draftOutreach: sonnet('medium', 4_000),
  scorePracticeAnswer: sonnetLow(1_500, false),
  draftFollowUp: sonnet('medium', 3_000),
  draftPost: sonnet('medium', 4_000),
  weeklyStrategyNarrative: {
    model: 'claude-opus-5-5',
    effort: 'medium',
    maxTokens: 6_000,
    batchable: true,
  },
  /** Offline eval judge (T-113, ADR-0008 amendment). Never called by apps. */
  gradeRubric: {
    model: 'claude-opus-5-5',
    effort: 'medium',
    maxTokens: 2_000,
    // Not batched until the nightly eval batch exists and the route has a shared cache (T-713 rule).
    batchable: false,
  },
} as const satisfies Record<string, RoutingEntry>;

export type RouteName = keyof typeof ROUTING_TABLE;

export function isRouteName(name: string): name is RouteName {
  return Object.hasOwn(ROUTING_TABLE, name);
}
