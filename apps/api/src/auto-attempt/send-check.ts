/**
 * The lane policy v2 at the click (T-956 part 4, docs/design/T-956.md section 6, "Submit stage").
 * The Auto runner's `submit-intent` step calls this inside its transaction, after it has taken the
 * person's approval row lock and then the application row (D10 order), so everything read here is
 * what the `start_submit` write is decided on:
 *
 * - `placeSend` loads today's facts and runs `placeApplication`; anything that can not be read is
 *   placed as "could not check" and goes to the person's review;
 * - `applySendMove` applies what a placement other than `send` asks for through the state machine:
 *   wait until tomorrow, skip, or back to review.
 *
 * Nothing read here is logged, and no answer value is read at all.
 */
import { isFixtureHost } from '@autopilot/ats-core';
import { AppError, type TermsVerdict } from '@autopilot/contracts';
import {
  InvalidTransitionError,
  placeApplication,
  resolveSubmissionTerms,
  sendStagePlacementInput,
  sendsLeftToday,
  TERMS_REGISTER,
  TERMS_REGISTER_VERSION,
  type Placement,
  type SendCoverage,
  type SendStageFacts,
  type SendStageMove,
} from '@autopilot/core';
import {
  applyTransition,
  listActiveTermsConfirmations,
  loadLaneContext,
  loadPlacementFacts,
  type SubmitFacts,
  type Tx,
} from '@autopilot/db';
import { currentOrigin } from '@autopilot/observability';

/** The register's employer key: a board slug in lower case. Any other slug has no entry. */
const EMPLOYER_KEY = /^[a-z0-9][a-z0-9-]{0,63}$/u;

function utcDayStart(now: Date): Date {
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
}

/**
 * What the site's terms allow for this send (T-953). Read fresh in the transaction and never
 * cached; an error is one click. The runner aborts on any sign-in page, so no run reaches the
 * form through a login. A loopback fixture is our own test page, not a hiring system with terms;
 * it is a target only where `allowFixtureHosts` is set (the caller refused it otherwise).
 */
async function termsAt(
  tx: Tx,
  target: { readonly ats: string; readonly applyUrl: string },
  boardSlug: string | null,
  at: Date,
): Promise<TermsVerdict> {
  try {
    if (isFixtureHost(new URL(target.applyUrl))) return 'auto_allowed';
    return resolveSubmissionTerms({
      system: target.ats,
      employer: boardSlug !== null && EMPLOYER_KEY.test(boardSlug) ? boardSlug : null,
      candidateLogin: false,
      today: at.toISOString().slice(0, 10),
      register: { version: TERMS_REGISTER_VERSION, entries: TERMS_REGISTER },
      confirmations: await listActiveTermsConfirmations(tx),
    }).mode;
  } catch {
    return 'one_click';
  }
}

export interface SendCheckInput {
  readonly userId: string;
  readonly applicationId: string;
  readonly at: Date;
  readonly target: { readonly ats: string; readonly applyUrl: string };
  /** Loaded under the application row lock. */
  readonly facts: SubmitFacts;
  /** `coversSend`, read under the approval row lock before the application row was locked. */
  readonly cover: SendCoverage;
  /** The T-959 switch (or the fixture flag), read in this transaction. */
  readonly routeOpen: boolean;
  /** `laneFormFacts` of the plan built in this transaction. */
  readonly form: SendStageFacts['form'];
  /** ATS kinds with a shipped fill adapter. */
  readonly readyAdapters: ReadonlySet<string>;
}

export async function placeSend(tx: Tx, input: SendCheckInput): Promise<Placement> {
  const { userId, applicationId, at, facts } = input;
  if (facts.profileId === null || facts.jobId === null) return placeApplication(null);
  const lane = await loadLaneContext(tx, userId, facts.profileId, [facts.jobId], {
    now: at,
    autoAvailable: input.routeOpen,
    readyAdapters: input.readyAdapters,
  });
  const more = await loadPlacementFacts(tx, userId, applicationId, utcDayStart(at));
  const job = lane?.jobs.get(facts.jobId);
  if (lane === null || more === null || job === undefined) return placeApplication(null);
  const { settings } = lane.profile;
  return placeApplication(
    sendStagePlacementInput({
      ats: { kind: job.ats, adapterReady: job.adapterReady },
      form: input.form,
      riskyIntents: facts.riskyIntents,
      knockoutUnknowns: facts.knockoutUnknowns,
      autonomy: settings.autonomy,
      routeOpen: input.routeOpen,
      terms: await termsAt(tx, input.target, more.boardSlug, at),
      interactiveCheckDaysAgo: job.daysSinceChallenge,
      cover: input.cover,
      reservedBy: more.reservedBy,
      dailyRemaining: sendsLeftToday({
        reservedBy: more.reservedBy,
        profileDailyCap: settings.dailyCap,
        sentToday: more.sentToday,
      }),
      jobOpen: more.jobOpen,
      // Condition 4: read under the approval row lock, which every send of this person holds.
      duplicateApplied: facts.roleSent,
      scam: more.scam,
      companyExcluded: more.companyExcluded,
      companyConfirmed: job.companyConfirmed,
      fit: { score: facts.fitScore, minimum: settings.fitThreshold },
    }),
  );
}

/** Applies a move other than `send`. The application row is locked, so only a bug can refuse it. */
export async function applySendMove(
  tx: Tx,
  applicationId: string,
  move: Exclude<SendStageMove, { kind: 'send' }>,
): Promise<void> {
  try {
    await applyTransition(tx, {
      applicationId,
      event: move.event,
      actor: 'worker:auto_runner',
      reason: move.reason,
      trace: currentOrigin(),
    });
  } catch (err) {
    if (err instanceof InvalidTransitionError) throw new AppError('conflict', 'Not ready');
    throw err;
  }
}
