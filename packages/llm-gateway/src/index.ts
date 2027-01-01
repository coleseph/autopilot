// Public surface of @autopilot/llm-gateway: the only path to any model (doc 04 section 8).
export { createAnthropicTransport, type AnthropicTransportOptions } from './anthropic-transport.js';
export {
  DEFAULT_LIMITS,
  createMemoryBudget,
  createMemoryRouteSpend,
  routeShare,
  userLimitFor,
  type BudgetDecision,
  type BudgetHold,
  type BudgetLimits,
  type BudgetRequest,
  type BudgetStore,
  type RouteSpendCounter,
  type UserLimits,
  type UserLimitsPort,
} from './budget.js';
export { createDbActiveUsers, createActiveUsers, type ActiveUsersPort } from './active-users.js';
export { createRouteLimits, type RouteLimitValues } from './route-limits.js';
export { MAX_CEILING_USD, potLimits, type PotLimits } from './pots.js';
export {
  BACKGROUND_SHARE_MICROS,
  DRAFT_COST_MICROS,
  createPlanLimits,
  userLimitsForDailyCap,
} from './plan-limits.js';
export { createMemoryCache, type ResponseCache } from './cache.js';
export { requireConsent, type ConsentPort } from './consent.js';
export { createDbConsent, type DbConsentOptions } from './db-consent.js';
export {
  EMBEDDING_DIMENSIONS,
  EMBEDDING_MODEL,
  EMBED_BATCH_SIZE,
  EMBED_BATCH_TOKENS,
  embedBatches,
  EMBED_KINDS,
  EMBED_MAX_CHARS,
  cosine,
  createEmbedder,
  createReplayEmbeddingTransport,
  createVoyageTransport,
  selectEmbeddingTransport,
  type EmbedContext,
  type EmbedInputType,
  type EmbedKind,
  type EmbedResult,
  type Embedder,
  type EmbeddingTransport,
} from './embed.js';
export { createDbBudget, createDbSharedCache, SHARED_CACHE_TTL_SECONDS } from './db-budget.js';
export { createDbLedger } from './db-ledger.js';
export { LlmGatewayError, isLlmError, type LlmErrorCode } from './errors.js';
export type { FieldSource } from './fields.js';
export {
  createGateway,
  fixtureKeyFor,
  type CallContext,
  type BatchGateway,
  type Gateway,
  type GatewayDeps,
  type LlmResult,
} from './gateway.js';
export {
  createMemoryLedger,
  type LedgerOutcome,
  type LedgerRow,
  type LedgerStore,
} from './ledger.js';
export type {
  GuestBudgetDecision,
  GuestBudgetPort,
  GuestCallKind,
  GuestNoticePort,
  GuestPorts,
  GuestSubject,
} from './guest.js';
export {
  GuestLimits,
  createDbGuestPot,
  createGuestBudget,
  createGuestPorts,
  type GuestPot,
} from './guest-budget.js';
export { GUEST_WORDS, guestWordsField, selectGuestWords, type GuestWords } from './guest-words.js';
export { resolveMode, type GatewayMode, type ModeEnv } from './mode.js';
export {
  DEFAULT_BREAKER,
  DEFAULT_LIMITER,
  DEFAULT_RETRY,
  createBreaker,
  createLimiter,
  type Breaker,
  type BreakerOptions,
  type Limiter,
  type LimiterOptions,
  type RetryPolicy,
} from './resilience.js';
export { ALLOWED_MODELS, type Effort, type ModelId } from './models.js';
export { loadPrompt } from './prompts.js';
export {
  FixtureSchema,
  createRecordTransport,
  createReplayTransport,
  fixturePath,
  type Fixture,
} from './replay-transport.js';
export { defineLlmRoute, type CachePolicy, type LlmRoute, type LlmRouteSpec } from './route.js';
export { ROUTING_TABLE, type RouteName, type RouteShare } from './routing.js';
export { ClassifyIntentOutput, classifyIntent } from './routes/classify-intent.js';
export {
  AnswerFreeTextOutput,
  COMPOSABLE_INTENTS,
  answerFreeText,
} from './routes/answer-free-text.js';
export { COVER_LIMITS, CoverLetterOutput, coverLetter } from './routes/cover-letter.js';
export {
  DraftStarStoriesOutput,
  draftStarStories,
  STAR_COMPETENCIES,
  STAR_LIMITS,
  STAR_MAX_TOKENS,
} from './routes/draft-star-stories.js';
export {
  INTRO_KINDS,
  INTRO_MAX_TOKENS,
  INTRO_ROUTE_LIMITS,
  IntroAnswerOutput,
  introAnswer,
} from './routes/intro-answer.js';
export {
  BRIEF_MAX_TOKENS,
  BRIEF_ROUTE_LIMITS,
  BRIEF_SOURCE_IDS,
  CompanyBriefOutput,
  companyBrief,
} from './routes/company-brief.js';
export { DraftOutreachOutput, OUTREACH_LIMITS, draftOutreach } from './routes/draft-outreach.js';
export {
  PRACTICE_LIMITS,
  ScorePracticeAnswerOutput,
  scorePracticeAnswer,
} from './routes/score-practice-answer.js';
export { DraftFollowUpOutput, FOLLOW_UP_LIMITS, draftFollowUp } from './routes/draft-follow-up.js';
export { DraftPostOutput, draftPost } from './routes/draft-post.js';
export { ExtractRequirementsOutput, extractRequirements } from './routes/extract-requirements.js';
export {
  ExtractKnockoutsOutput,
  KnockoutKind,
  extractKnockouts,
} from './routes/extract-knockouts.js';
export { ExtractJobFactsOutput, extractJobFacts } from './routes/extract-job-facts.js';
export { RERANK_TOP_N, RerankMatchesOutput, rerankMatches } from './routes/rerank-matches.js';
export {
  ParseResumeOutput,
  ResumeFact,
  ResumeRole,
  ResumeYearMonth,
  parseResume,
} from './routes/parse-resume.js';
export { ReadStartMessageOutput, readStartMessage } from './routes/read-start-message.js';
export {
  NoteFact,
  ReadExperienceNoteOutput,
  readExperienceNote,
} from './routes/read-experience-note.js';
export {
  ClassifyEmailOutput,
  EMAIL_CATEGORIES,
  EmailCategory,
  classifyEmail,
} from './routes/classify-email.js';
export {
  GradeRubricOutput,
  RubricCriterionId,
  gradeRubric,
  judgementMatchesRubric,
} from './routes/grade-rubric.js';
export {
  TAILOR_LIMITS,
  TAILOR_MAX_TOKENS,
  TailorResumeOutput,
  tailorResume,
} from './routes/tailor-resume.js';
export { worstCaseMicros, estimateTokens, costMicros } from './models.js';
export type { ModelTransport, TransportRequest, TransportResponse } from './transport.js';
export { UNTRUSTED_NOTICE, createDelimiter } from './untrusted.js';
export {
  MAX_BATCH_ITEMS,
  batchBlocker,
  type BatchCollection,
  type BatchHandle,
  type BatchInput,
  type BatchItemOutcome,
  type BatchSubmission,
} from './batch.js';
export { BATCH_HOLD_HOURS, MAX_OPEN_BATCH_HOLDS } from './budget.js';
export { createFakeBatchTransport, type FakeBatchTransport } from './fake-batch.js';
export type { BatchItem, BatchItemResult, BatchStatus, BatchTransport } from './transport.js';
