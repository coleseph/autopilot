/**
 * Placing a drafted application (T-956 part 4, docs/design/T-956.md section 6, "Draft stage").
 * After the answers are prepared, one transaction reads today's facts and runs the lane policy v2:
 *
 * - send, click or by hand: the lane is written and `route_to_lane` moves the application (the
 *   T-704 cover gate still sends a first, unapproved cover letter to review);
 * - ask: the application waits in needs_you (`answers_needed`) for the questions only the person
 *   can answer; their last answer starts the preparation again, which places it again;
 * - skip: skipped with its reason; wait: `defer_send`, placed again on the later day.
 *
 * Lock order is T-955 D10: the person's approval row, then the application. Nothing is sent here;
 * the send path checks everything again at the click. Outcomes are codes only.
 */
import { FormSchemaSchema } from '@autopilot/ats-core';
import type { Lane, SystemSkipReason, TraceOrigin } from '@autopilot/contracts';
import {
  draftStageMove,
  draftStagePlacementInput,
  InvalidTransitionError,
  placeApplication,
  sendsLeftToday,
  type DraftStageMove,
  type Placement,
  type PlacementReasonCode,
  type SendCoverage,
} from '@autopilot/core';
import {
  applyTransition,
  countOpenQuestions,
  gateAutoLaneOnCover,
  loadAutoApplication,
  loadLaneContext,
  loadPlacementFacts,
  loadPrepApplication,
  loadSubmitFacts,
  placeDraftedLane,
  storePlacementReasons,
  SEND_ATS,
  sendRouteAllows,
  unattendedRoute,
  type DataAccess,
  type SendAts,
  type SubmitFacts,
  type Tx,
} from '@autopilot/db';
import { checkSendCover, sendTermsFor } from '@autopilot/intents';
import { createLogger, type Logger } from '@autopilot/observability';

const PLACE_ACTOR = 'worker:draft';

export interface PlaceDeps {
  readonly data: DataAccess;
  /** ATS kinds with a shipped fill adapter (packages/ats-adapters). */
  readonly readyAdapters?: ReadonlySet<string>;
  /**
   * Whether this person may send automatically on this hiring system by the runner route (T-959).
   * Production passes `sendRouteOpen`, the database switch; a throw counts as closed.
   */
  readonly routeOpen: (tx: Tx, ats: string) => Promise<boolean>;
  readonly now?: () => Date;
}

export type PlaceOutcome =
  /** The application is not drafted (placed already, withdrawn, moved): nothing written. */
  | { readonly kind: 'moved' }
  | { readonly kind: 'routed'; readonly lane: Lane; readonly state: string }
  | { readonly kind: 'asked' }
  | { readonly kind: 'skipped'; readonly reason: SystemSkipReason }
  | { readonly kind: 'waiting' };

const DEFAULT_ADAPTERS: ReadonlySet<string> = new Set(['greenhouse']);

/** The T-959 switch for the runner route, or for `in_app` for a job written in the app, read in the placing transaction. */
export async function sendRouteOpen(tx: Tx, ats: string): Promise<boolean> {
  if (!(SEND_ATS as readonly string[]).includes(ats)) return false;
  return (await sendRouteAllows(tx, ats as SendAts, unattendedRoute(ats as SendAts))).allowed;
}

function utcDayStart(now: Date): Date {
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
}

/** The form of the listing now stored can be read: the answers were prepared against it. */
async function formKnown(tx: Tx, userId: string, applicationId: string): Promise<boolean> {
  const app = await loadPrepApplication(tx, userId, applicationId);
  if (app === null || app.formBeingRead || app.schema === null) return false;
  return FormSchemaSchema.safeParse(app.schema).success;
}

async function place(
  tx: Tx,
  deps: PlaceDeps,
  req: { readonly userId: string; readonly applicationId: string },
  facts: SubmitFacts,
  cover: SendCoverage,
  openQuestions: number,
  at: Date,
): Promise<Placement> {
  if (facts.profileId === null || facts.jobId === null) return placeApplication(null);
  const lane = await loadLaneContext(tx, req.userId, facts.profileId, [facts.jobId], {
    now: at,
    autoAvailable: true,
    readyAdapters: deps.readyAdapters ?? DEFAULT_ADAPTERS,
  });
  const more = await loadPlacementFacts(tx, req.userId, req.applicationId, utcDayStart(at));
  const head = await loadAutoApplication(tx, req.userId, req.applicationId);
  const job = lane?.jobs.get(facts.jobId);
  if (lane === null || more === null || head === null || job === undefined)
    return placeApplication(null);
  const { settings } = lane.profile;
  const routeOpen = job.ats !== null && (await deps.routeOpen(tx, job.ats).catch(() => false));
  const target = {
    system: job.ats ?? '',
    applyUrl: head.url,
    boardSlug: more.boardSlug,
    applicationId: req.applicationId,
  };
  return placeApplication(
    draftStagePlacementInput({
      ats: { kind: job.ats, adapterReady: job.adapterReady },
      formKnown: await formKnown(tx, req.userId, req.applicationId),
      form: {
        unknownRequiredFields: openQuestions,
        untrustedRequiredFields: 0,
        minRequiredConfidence: null,
      },
      riskyIntents: facts.riskyIntents,
      knockoutUnknowns: facts.knockoutUnknowns,
      autonomy: settings.autonomy,
      routeOpen,
      terms: await sendTermsFor(tx, target, at),
      interactiveCheckDaysAgo: job.daysSinceChallenge,
      cover,
      reservedBy: more.reservedBy,
      dailyRemaining: sendsLeftToday({
        reservedBy: more.reservedBy,
        profileDailyCap: settings.dailyCap,
        sentToday: more.sentToday,
      }),
      jobOpen: more.jobOpen,
      duplicateApplied: facts.roleSent,
      scam: more.scam,
      companyExcluded: more.companyExcluded,
      fit: { score: facts.fitScore, minimum: settings.fitThreshold },
    }),
  );
}

export interface PlaceRequest {
  readonly userId: string;
  readonly applicationId: string;
  readonly trace: TraceOrigin;
  /**
   * The answers could not be prepared (the `prepare` step failed after its retries). The form is
   * then not checked, whatever rows an earlier attempt wrote: the application goes to the
   * person's review with that reason and is never placed for sending.
   */
  readonly unprepared?: boolean;
}

/** What an application whose answers could not be prepared is stored with (W2 on #905). */
const UNPREPARED_REASON: PlacementReasonCode = 'policy_input_invalid';

/** Places one drafted application inside `tx` (a user-scoped transaction). */
async function placeDraftedIn(tx: Tx, deps: PlaceDeps, req: PlaceRequest): Promise<PlaceOutcome> {
  const at = (deps.now ?? (() => new Date()))();
  // D10 lock order: the approval row first, then the application row.
  const cover = await checkSendCover(tx, req.userId, req.applicationId, at);
  const facts = await loadSubmitFacts(tx, req.userId, req.applicationId);
  if (facts === null || facts.state !== 'drafted') return { kind: 'moved' };
  const openQuestions = await countOpenQuestions(tx, req.applicationId);
  const placement = await place(tx, deps, req, facts, cover, openQuestions, at);
  const unprepared = req.unprepared === true;
  const move: DraftStageMove = unprepared
    ? { kind: 'route', lane: 'one_tap' }
    : draftStageMove(placement, { openQuestions });
  const codes = unprepared ? [UNPREPARED_REASON] : placement.reasons.map((r) => r.code);
  // D1: the reasons are stored once the move they caused went through, in its transaction, so a
  // move the state machine refuses leaves no reasons behind.
  const apply = async (event: 'route_to_lane' | 'skip' | 'defer_send' | 'raise_needs_you') => {
    const out = await applyTransition(tx, {
      applicationId: req.applicationId,
      event,
      actor: PLACE_ACTOR,
      ...(move.kind === 'move' ? { reason: move.reason } : {}),
      trace: req.trace,
    });
    await storePlacementReasons(tx, req.applicationId, codes);
    return out;
  };
  try {
    if (move.kind === 'move') {
      await apply(move.event);
      if (move.event === 'skip') return { kind: 'skipped', reason: move.reason };
      return { kind: move.event === 'defer_send' ? 'waiting' : 'asked' };
    }
    const ids = { userId: req.userId, applicationId: req.applicationId, trace: req.trace };
    if (!(await placeDraftedLane(tx, { ...ids, lane: move.lane }))) return { kind: 'moved' };
    const gate = await gateAutoLaneOnCover(tx, ids);
    if (gate === 'moved') return { kind: 'moved' };
    const routed = await apply('route_to_lane');
    return {
      kind: 'routed',
      lane: gate === 'demoted' ? 'one_tap' : move.lane,
      state: routed.to,
    };
  } catch (err) {
    // The row is locked and was drafted above, so only a rule of the state machine refuses.
    if (err instanceof InvalidTransitionError) return { kind: 'moved' };
    throw err;
  }
}

export function placeDrafted(deps: PlaceDeps, req: PlaceRequest): Promise<PlaceOutcome> {
  return deps.data.withSystemTx(
    { scope: 'workflow_step', userId: req.userId, reason: 'draft place', trace: req.trace },
    (tx) => placeDraftedIn(tx, deps, req),
  );
}

let defaultLog: Pick<Logger, 'error'> | undefined;

/** Model errors are outcomes inside the preparation; retries cover the database only. */
export const PREPARE_RETRY = { retry: { maxAttempts: 3 } } as const;

/** Log event of a preparation that failed for good (alarm it with the other draft events). */
const PREPARE_FAILED_EVENT = 'draft.prepare_failed';

/**
 * Runs a workflow's `prepare` step. A preparation that still throws after its retries (the
 * database, a form that breaks the code, a bug) must not strand the application in `drafted`: it
 * is logged by id and error name, never by message, and the caller still places, with
 * `unprepared` set.
 */
export async function preparedOrLogged<T>(
  ids: { readonly applicationId: string },
  prepare: () => Promise<T>,
): Promise<{ readonly ok: true; readonly value: T } | { readonly ok: false }> {
  try {
    return { ok: true, value: await prepare() };
  } catch (err) {
    defaultLog ??= createLogger({
      service: 'workers',
      env: process.env['ENV'] ?? 'dev',
      version: process.env['APP_VERSION'] ?? '0.0.0',
    });
    defaultLog.error(PREPARE_FAILED_EVENT, {
      applicationId: ids.applicationId,
      outcome: err instanceof Error ? err.name : 'unknown',
    });
    return { ok: false };
  }
}
