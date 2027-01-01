// Public surface of @autopilot/db. No raw pool or client is exported (T-102).
/* eslint-disable max-lines -- the package barrel is one export line per module; it passed the limit with the T-1011 send-press export */
export * from './auth-repo.js';
export {
  createDataAccess,
  createEmployerDataAccess,
  type EmployerDataAccess,
  type DataAccessOptions,
  createOpsDataAccess,
  type DataAccess,
  type DataAccessHandle,
  type OpsDataAccess,
} from './access.js';
export {
  approvalCounts,
  endAgentRun,
  expireRunActions,
  getAgentAction,
  insertAgentRun,
  insertPendingAction,
  markActionApproved,
  markActionExecuted,
  markActionRejected,
  type AgentActionView,
  type AgentRunInsert,
  type AgentRunCreated,
  type ApprovalCounts,
  type PendingActionInsert,
} from './agents.js';
export { agentActionOwned, listAgentActions, type AgentActionRow } from './agent-actions.js';
export { createPool, type PoolOptions } from './client.js';
export {
  flushHeldDevices,
  KNOWN_DEVICES_CAP,
  countHeldDevices,
  listKnownDevices,
  NEW_DEVICE_NOTICES_PER_HOUR,
  NEW_DEVICE_WINDOW_MS,
  recordSignInDevice,
  type SignInDevice,
  type SignInDeviceOutcome,
} from './known-devices.js';
export {
  postingFlag,
  reportPosting,
  userKnowsJob,
  type PostingReportInput,
} from './posting-reports.js';
export {
  AUTO_FLAG_SIGNALS,
  applicationPostingFlagged,
  applyAutoFlag,
  clearAutoFlag,
  listScamCandidates,
  markScamScored,
  notAutoFlagged,
  type AutoFlagResult,
  type AutoFlagSignal,
  type ScamCandidate,
} from './posting-auto-flag.js';
export { decryptField, encryptField, type Encrypted } from './codecs/encrypted.js';
export { createWrappedKeyStore } from './keys.js';
export {
  appendIntentExemplar,
  insertIntentVersion,
  insertQuestionObservation,
  latestIntents,
  listExemplarCandidates,
  type CandidateQuery,
  type CatalogIntent,
  type ExemplarCandidateRow,
  type IntentVersionRow,
  type ObservationInsert,
} from './intents.js';
export { insertLlmCall, sumLlmCostSince, type LlmCallInsert } from './llm-ledger.js';
export { findRlsDrift, type DriftIssue } from './drift.js';
export {
  MIGRATIONS_FOLDER,
  MigrationSkippedError,
  migrateAndReport,
  migrateDatabase,
} from './migrate.js';
export * from './application-answers.js';
export * from './contacts.js';
export * from './notify.js';
export * from './cover-approval.js';
export * from './llm-batches.js';
export * from './enrich-batch.js';
export * from './review-actions.js';
export * from './field-mappings.js';
export * from './enrichment.js';
export * from './enrichment-write.js';
export * from './processing-stages.js';
export * from './geo.js';
export * from './insights.js';
export * from './auto-attempts.js';
export * from './extension-route.js';
export * from './snapshots.js';
export * from './submit-facts.js';
export * from './breakglass-use.js';
export * from './scopes.js';
export * from './vector.js';
export * from './match-recall.js';
export { chunks, WRITE_CHUNK } from './batch.js';
export * from './schema/index.js';
export * from './seed/titles/index.js';
export { searchTitles, searchTitlesMany, scoreTitleRow, type TitleHit } from './catalog/search.js';
export {
  mapTitleToCatalog,
  mapTitlesToCatalog,
  TITLE_MATCH_MARGIN,
  TITLE_MATCH_MIN,
  type TitleMapping,
} from './catalog/map.js';
export type { Ciphertext, Hmac, WrappedKey } from './schema/columns.js';
export {
  afterCommit,
  assertNotInDbTx,
  currentDbScope,
  currentUserTx,
  TenantScopeError,
  POLLING_SCOPES,
  USER_TX_ROLES,
  SYSTEM_TX_ROLES,
  API_SYSTEM_SCOPES,
  SYSTEM_ROLE_SCOPES,
  type SystemTxRole,
  type UserTxRole,
  type DbScope,
  type PollingScope,
  type PollingTxRequest,
  type OpsTxRequest,
  type SystemTxRequest,
  type Tx,
  withEmployerTx,
  withVerifierTx,
  withGuestTx,
  NotOrgMemberError,
  type EmployerScope,
  employerSignIn,
  type EmployerSignInInput,
} from './tx.js';
export * from './employer-product.js';
export {
  applyTransition,
  ApplicationNotFoundError,
  ClientKeyReusedError,
  latestDraftStartEventId,
  readApplicationHead,
  type ApplicationHead,
  type AppliedTransition,
  type ApplyTransitionInput,
} from './applications.js';
export {
  approvalIsCurrent,
  approvedAt,
  isApprovedForSubmit,
  reviseIfApproved,
  type ReviseInput,
} from './approval.js';
export {
  claimOutbox,
  claimOutboxBatch,
  enqueueOutbox,
  extendOutboxLease,
  markOutboxDelivered,
  markOutboxFailed,
  OUTBOX_ERROR_CODE,
  OUTBOX_LEASE_SECONDS,
  OUTBOX_MAX_ATTEMPTS,
  releaseOutbox,
  type DeadOutboxRow,
  type OutboxClaim,
  type OutboxLease,
  type OutboxMessage,
} from './outbox.js';
export {
  CRAWL_CHANNEL,
  OUTBOX_CHANNEL,
  type ListenOptions,
  type OutboxListener,
} from './outbox-listen.js';
export {
  laneBacklog,
  mostPausedHost,
  nextDueAt,
  notifyCrawlDue,
  type LaneBacklog,
  type PausedHost,
} from './crawl-lanes.js';
export {
  BOARD_BACKOFF_MAX_SECONDS,
  BOARD_REFRESH_SECONDS,
  DETAIL_SWEEP_BUCKETS,
  ensureJobSources,
  holdHost,
  loadListingHashes,
  markPostingsSeen,
  upsertDiscoveredJobs,
  type BoardCadence,
  type BoardCheck,
  type DiscoveredJob,
  type DueBoard,
  type JobSourceDef,
  type SeenPosting,
} from './discovery.js';
export {
  countActiveCompanyPages,
  countPendingCompanyPages,
  lockCompanyPages,
  decideCompanyPage,
  insertCompanyPage,
  listCompanyPages,
  claimCompanyPages,
  type CompanyPageRow,
} from './company-pages.js';
export {
  claimLeasedBoards,
  fenceBoard,
  LeaseLost,
  recordLeasedBoardCheck,
  releaseBoardLease,
  renewBoardLease,
  withBoardLease,
  type BoardLease,
  type LeasedBoard,
  type LeasedClaim,
} from './crawl-lease.js';
export * from './retention.js';
export * from './board-confirmation.js';
export * from './board-unconfirm.js';
export * from './board-backfill.js';
export * from './company-exclusions.js';
export { addBoardProposals, claimMoveSearches, type MoveSearch } from './board-moves.js';
export {
  boardHealthCounts,
  claimBoardsForHealthProbe,
  recordHealthProbe,
  RETIRE_AFTER_ERRORS,
  RETIRE_AFTER_GONE,
  upsertBoards,
  ensureFeedBoards,
  type BoardUpsert,
  type ProbeOutcome,
} from './registry.js';
export * from './source-finder.js';
export {
  deleteGmailData,
  getGmailConnection,
  getUndoTarget,
  admitGmailConnection,
  gmailDueSyncs,
  gmailMailboxOwner,
  hasEmailEvent,
  insertEmailEvent,
  insertGmailConnection,
  insertUndoEntry,
  listEmailActivity,
  lockGmailConnects,
  markUndone,
  updateGmailConnection,
  type EmailActivityRow,
  type EmailEventInsert,
  type GmailConnectionRow,
  type GmailMode,
  type GmailStatus,
  type UndoTarget,
} from './gmail.js';
export * from './experience.js';
export * from './dedupe.js';
export * from './job-roles.js';
export * from './role-refresh.js';
export * from './role-state.js';
export * from './role-placement.js';
export * from './job-roles-backfill.js';
export * from './job-search.js';
export * from './job-search-query.js';
export * from './job-search-view.js';
export * from './saved-search-repo.js';
export * from './job-closure.js';
export * from './job-archive.js';
export { clearBoardListed } from './last-seen.js';
export * from './pay.js';
export {
  DETAIL_GIVE_UP_AFTER,
  enqueueDetails,
  formStateOf,
  postingFormState,
  usableFormSchemaId,
  applicationFormState,
  type DetailEnqueue,
  type DetailReason,
  type DetailRef,
  type DetailState,
  type PostingFormState,
} from './crawl-detail.js';
export * from './crawl-detail-claim.js';
export { countElsewhere, NO_STATS, recordBoardRun, type RunStats } from './crawl-runs.js';
export {
  commitDetailBatch,
  type DetailColumns,
  type DetailCommitSummary,
  type DetailResult,
} from './crawl-detail-commit.js';
export { refuseDetailBatch, type DetailRefusal } from './crawl-detail-pause.js';
export * from './crawl-detail-gauges.js';
export * from './posting-quarantine.js';
export * from './match-fanout.js';
export * from './audit-export.js';
export * from './ops-snapshot.js';
export {
  observeReviewReady,
  type ReviewReadyLane,
  type ReviewReadyObserver,
} from './review-ready.js';
export {
  DEFAULT_ACQUIRE_TIMEOUT_MS,
  observePoolWait,
  poolExhausted,
  type PoolWaitObserver,
  type PoolWaitOutcome,
} from './pool-wait.js';
export * from './application-drafts.js';
export {
  loadIntroInputs,
  loadTailoringInputs,
  type IntroInputs,
  type TailoringInputs,
} from './tailoring.js';
export { loadBaseResumeInputs, type BaseResumeInputs } from './tailoring.js';
export * from './experience-bank.js';
export * from './experience-notes.js';
export * from './experience-notes-ref.js';
export * from './needs-you.js';
export * from './match-repo.js';
export { touchLastActive } from './activity.js';
export * from './fill-session.js';
export * from './answer-prep.js';
export * from './lanes.js';
export * from './interview-items.js';
export * from './intro-versions.js';
export * from './interview-invitations.js';
export * from './prep-packs.js';
export * from './story-bank.js';
export * from './queue.js';
export {
  loadShelf,
  setMatchSaved,
  unskipMatch,
  UNSKIP_DAYS,
  type PostingFacts,
  type ShelfKind,
  type ShelfRow,
} from './queue-shelf.js';
export * from './role.js';
export * from './billing.js';
export * from './email-fingerprints.js';
export * from './account-flags.js';
export * from './terms-confirmations.js';
export * from './terms-watch.js';
export * from './ai-consent.js';
export * from './send-approval.js';
export * from './question-answers.js';
export * from './send-facts.js';
export * from './audio-sweep.js';
export * from './files-sweep.js';
export * from './guest-starts.js';
export * from './system-checks.js';
export * from './practice.js';
export * from './cogs.js';
export * from './outreach-inputs.js';
export * from './outreach-crawls.js';
export * from './agent-run-request.js';
export * from './application-list.js';
export * from './switches.js';
export * from './send-permits.js';
export * from './send-routes.js';
export * from './send-press.js';
export * from './route-health.js';
export * from './not-before.js';
export * from './llm-budget.js';
export * from './job-runs.js';
export * from './worker-slots.js';
export {
  DEFAULT_RDS_CA_FILE,
  iamConnectionString,
  PoolAuthError,
  parseDbUrl,
  poolAuthFromEnv,
  type IamAuth,
  type IamTokenRequest,
  type PoolAuth,
} from './pool-auth.js';
export { bootstrap, bootstrapDatabase, bootstrapStatements, MIGRATOR_LOGIN } from './bootstrap.js';
export * from './rendered-artifacts.js';
export { APPROVAL_INPUTS } from './approval-inputs.js';
export * from './email-outcomes.js';
export type { TraceOrigin } from '@autopilot/contracts';
export * from './visibility.js';
export * from './match-rerank.js';
export * from './visibility-settings.js';
export * from './employer-search.js';
export * from './start-lexicon.js';
