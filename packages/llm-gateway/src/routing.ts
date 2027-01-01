/**
 * Runtime routing table (doc 04 section 8, ADR-0008). Every route the product will have is
 * listed here with its model, effort and token ceiling, so model choice lives in one file.
 * Routes are implemented by their owning items; the gateway refuses a route definition whose
 * model or effort differs from this table.
 */
import type { Effort, ModelId } from './models.js';

/**
 * Whose money a route spends (T-980 D1). `people`: somebody asked for the result and waits.
 * `background`: it runs on a schedule or on an event. The budget store looks the share up by route,
 * so no caller can choose it, and a new route does not compile without one.
 */
export type RouteShare = 'people' | 'background';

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
  readonly share: RouteShare;
}

const sonnetLow = (maxTokens: number, share: RouteShare, batchable = true): RoutingEntry => ({
  model: 'claude-sonnet-5-5',
  effort: 'low',
  maxTokens,
  batchable,
  share,
});
const sonnet = (effort: Effort, maxTokens: number, share: RouteShare): RoutingEntry => ({
  model: 'claude-sonnet-5-5',
  effort,
  maxTokens,
  batchable: false,
  share,
});

export const ROUTING_TABLE = {
  extractRequirements: sonnetLow(4_000, 'background'),
  extractKnockouts: sonnetLow(2_000, 'background'),
  /** Combined requirements + knockouts (T-713): the two budgets summed, behind ENRICH_COMBINED_ROUTE. */
  extractJobFacts: sonnetLow(6_000, 'background'),
  mapField: sonnetLow(1_500, 'people', false),
  classifyIntent: sonnetLow(1_000, 'people', false),
  /** Reads user mail (S2): never batched, a batch has no zero data retention (T-713). */
  classifyEmail: sonnetLow(1_000, 'background', false),
  /** Reads the user's profile (S1/S2): never batched (T-713). */
  rerankMatches: sonnetLow(3_000, 'background', false),
  /** Reads a visitor's words from an allow-list, no account (T-866): never batched, short (300 tokens out). */
  readStartMessage: sonnetLow(500, 'people', false),
  parseResume: sonnet('medium', 12_000, 'people'),
  /** Reads the person's own words (S2): never batched, a batch has no zero data retention (T-741 D5). */
  readExperienceNote: sonnetLow(2_000, 'people', false),
  tailorResume: sonnet('high', 12_000, 'people'),
  answerFreeText: sonnet('medium', 4_000, 'people'),
  coverLetter: sonnet('high', 6_000, 'people'),
  draftStarStories: sonnet('high', 8_000, 'people'),
  introAnswer: sonnet('high', 4_000, 'people'),
  companyBrief: sonnet('medium', 2_000, 'people'),
  coachFeedback: sonnet('medium', 6_000, 'people'),
  draftOutreach: sonnet('medium', 4_000, 'background'),
  scorePracticeAnswer: sonnetLow(1_500, 'people', false),
  draftFollowUp: sonnet('medium', 3_000, 'background'),
  draftPost: sonnet('medium', 4_000, 'background'),
  weeklyStrategyNarrative: {
    model: 'claude-opus-5-5',
    effort: 'medium',
    maxTokens: 6_000,
    batchable: true,
    share: 'background',
  },
  /** Offline eval judge (T-113, ADR-0008 amendment). Never called by apps. */
  gradeRubric: {
    model: 'claude-opus-5-5',
    effort: 'medium',
    maxTokens: 2_000,
    // Not batched until the nightly eval batch exists and the route has a shared cache (T-713 rule).
    batchable: false,
    // Evals only; never called by an app, so it never spends a person's share.
    share: 'people',
  },
} as const satisfies Record<string, RoutingEntry>;

export type RouteName = keyof typeof ROUTING_TABLE;

export function isRouteName(name: string): name is RouteName {
  return Object.hasOwn(ROUTING_TABLE, name);
}
