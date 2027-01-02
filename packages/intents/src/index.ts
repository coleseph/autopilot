// Public surface of @autopilot/intents: the Question Intent Library (T-205, doc 04 section 7).
export {
  needsYouForMatch,
  needsYouForResolution,
  resolveIntentAnswer,
  resolverIntent,
  type IntentResolution,
  type NeedsYouDraft,
  type NeedsYouKind,
  type QuestionSite,
} from './answers.js';
export {
  catalogRows,
  runConsensusPromotion,
  seedIntentCatalog,
  type ReviewOutcome,
} from './catalog.js';
export { createLexicon, LEXICON_CONFIDENCE, type Lexicon, type LexiconResult } from './lexicon.js';
export {
  createMatcher,
  MODEL_THRESHOLD,
  type MatchResult,
  type Matcher,
  type MatcherDeps,
  type ModelCandidate,
  type ModelClassifier,
} from './matcher.js';
export { createGatewayClassifier } from './model.js';
export { normalizeQuestion, type NormalizeOptions } from './normalize.js';
export {
  decidePromotion,
  PROMOTION_K,
  type ExemplarCandidate,
  type PromotionDecision,
  type RejectReason,
} from './review.js';
export {
  createTrigramIndex,
  TRIGRAM_THRESHOLDS,
  type Exemplar,
  type ExemplarIndex,
  type Neighbour,
  type SimilarityThresholds,
} from './similarity.js';
export { intentByKey, isRisky, TAXONOMY, TAXONOMY_VERSION } from './taxonomy/index.js';
export {
  certifiesApplication,
  sendGroupOf,
  type SendAnswerGroup,
  type SendGroupOrNever,
} from './answer-groups.js';
export { taxonomyExemplars } from './exemplars.js';
export { checkSendCover } from './send-cover.js';
export { loadTermsReader, sendTermsFor } from './send-terms.js';
export type * from './types.js';
export {
  loadPacks,
  packFor,
  PackSchema,
  PackQuestionSchema,
  type Pack,
  type PackQuestion,
} from './packs.js';
export { interviewPacksFor, InterviewPackSchema, loadInterviewPacks } from './interview-packs.js';
export {
  hasCertificationWords,
  answerReach,
  isQuestionAnswerFamily,
  mayReuseAt,
  QUESTION_ANSWER_FAMILIES,
  QUESTION_ANSWER_MAX,
  questionAnswerVerdict,
  sensitiveIntentsFor,
  SHORT_TEXT_MAX,
  type QuestionAnswerCandidate,
  type QuestionAnswerFamily,
  type QuestionAnswerVerdict,
  type SavedQuestionAnswer,
} from './question-answers.js';
export {
  AskedFieldSchema,
  askedFieldOf,
  confirmedMappings,
  confirmMapping,
  keyOf,
  savedAnswerFor,
  saveQuestionAnswer,
  type AskedField,
  type SaveAnswerInput,
  savedAnswersUsableAt,
} from './question-answer-store.js';
export * from './employer/index.js';
