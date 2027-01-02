/**
 * "We fill a step, the person sends" on the server (T-754 part 3, docs/design/T-754.md sections 3
 * and 6, ADR-0040).
 *
 * - Nothing a page says is taken in. The bodies hold our own answer keys, question keys this server
 *   already gave the person, counts and the tab's address (the contracts are strict).
 * - The application is never chosen by the client: the address is resolved by the system's own
 *   reviewed rule to a tenant and a job, and then to the caller's own application under RLS.
 * - `values` runs every check of `open` again in the transaction that reads the answers: the
 *   switch and its terms (any error is off), the application's state and approval, the check seen
 *   for good, the notice, and that the session is open and pinned to this tenant and job.
 * - A sensitive answer is never handed out: cole decided on 2027-01-01 that questions on race,
 *   gender, disability, veteran status, criminal record and birth date are the person's to answer
 *   on these systems (D10). The only value opened here is the person's own address for employers'
 *   replies (T-1014, S2), after the transaction has closed. An answer of a never-fill class (an ID number, a signature, a certification, a
 *   consent) has no path out either: the intent's own rule and words are checked here, whatever the
 *   browser asked for.
 * - No model is called and nothing here can send, press or navigate: it answers and records.
 */
import {
  AppError,
  PERSON_SENDS_S3_KEYS,
  type ApplicationState,
  type StepFillRefusal,
} from '@autopilot/contracts';
import { InvalidTransitionError, REVIEW_STATES } from '@autopilot/core';
import {
  applicationPostingFlagged,
  applications,
  applyTransition,
  decryptField,
  approvalIsCurrent,
  endStepFillSession,
  fillAnswerOrClosed,
  fillCheckSeen,
  fillNoticeSeen,
  fillSwitchAllows,
  FILL_NOTICE_VERSION,
  findStepFillApplication,
  loadAccountContact,
  loadLibraryAnswers,
  loadRefRows,
  loadStepFillSession,
  markFillNoticeSeen,
  markTrustedPress,
  openStepFillSession,
  recordFillCheck,
  recordStepFill,
  replyEmailRef,
  roleSentElsewhere,
  stepFillCount,
  STEP_FILL_SESSION_MINUTES,
  touchStepFillPress,
  type RefRow,
  type StepFillSession,
  type Tx,
} from '@autopilot/db';
import { savedAnswersUsableAt } from '@autopilot/intents';
import { currentOrigin, writeAudit } from '@autopilot/observability';
import { snapshotSubmittedApplication } from '@autopilot/sending';
import type { UserKey } from '@autopilot/crypto';
import { and, eq } from 'drizzle-orm';
import { placeOf, withheldReason, type Place } from './rules';
import type { Refused, StepFillService, StepFillServiceOptions } from './types';

type UserTx = object;
const db = (tx: UserTx): Tx => tx as Tx;
const FILLABLE: readonly string[] = ['approved', 'manual_prep'];
const ACCOUNT_KEYS = ['legal_name', 'phone'] as const;

const refuse = (reason: StepFillRefusal): Refused => ({ allowed: false, reason });
const no = refuse;

const auditOf = (userId: string) => ({ userId, actor: `user:${userId}` });

/** Every route runs in a transaction of the caller's own, under RLS. */
const run = <T>(t: UserTx, fn: (tx: Tx) => Promise<T>): Promise<T> => fn(db(t));

/** The checks `open` and `values` share, in order. A refusal, or the application to fill for. */
async function gate(
  opts: StepFillServiceOptions,
  tx: Tx,
  userId: string,
  place: Place,
): Promise<
  { ok: false; reason: StepFillRefusal } | { ok: true; id: string; companyId: string | null }
> {
  const fail = (reason: StepFillRefusal) => ({ ok: false as const, reason });
  // The switch and its terms. A read that fails is the same answer as off (D14).
  const answer = await fillAnswerOrClosed(() => fillSwitchAllows(tx, place.system, opts.terms));
  if (!answer.allowed) return fail('switch_off');
  if (place.jobRef === null) return fail('no_application');
  const found = await findStepFillApplication(tx, userId, { ...place, jobRef: place.jobRef });
  if (found === null) return fail('no_application');
  if (await fillCheckSeen(tx, found.id)) return fail('check_seen');
  if (!FILLABLE.includes(found.state)) return fail('not_ready');
  if (found.state === 'approved' && !(await approvalIsCurrent(tx, found.id)))
    return fail('not_ready');
  if (await roleSentElsewhere(tx, found.id)) return fail('duplicate_applied');
  if (await applicationPostingFlagged(tx, found.id)) return fail('not_ready');
  return { ok: true, id: found.id, companyId: found.companyId };
}

/** The person's own open session, pinned to where the address is. Null for anything else. */
async function openSessionAt(
  tx: Tx,
  sessionId: string,
  place: Place,
  applicationId: string,
): Promise<StepFillSession | null> {
  const s = await loadStepFillSession(tx, sessionId);
  if (s === null || s.endedAt !== null) return null;
  if (s.applicationId !== applicationId || s.system !== place.system) return null;
  if (s.tenant.toLowerCase() !== place.tenant.toLowerCase() || s.jobRef !== place.jobRef)
    return null;
  return s;
}

async function markSent(
  tx: Tx,
  userId: string,
  applicationId: string,
  key: UserKey,
): Promise<{ state: ApplicationState; changed: boolean }> {
  const [row] = await tx
    .select({ state: applications.state })
    .from(applications)
    .where(and(eq(applications.id, applicationId), eq(applications.userId, userId)));
  if (row === undefined) throw new AppError('not_found', 'Not found');
  if (row.state === 'submitted') return { state: 'submitted', changed: false };
  if (!REVIEW_STATES.includes(row.state as (typeof REVIEW_STATES)[number])) {
    throw new AppError('conflict', 'Application cannot be marked sent', [
      { path: 'state', code: row.state },
    ]);
  }
  // What we had prepared is sealed with the person's key, as for every other send. No stored form
  // is named: on these systems the page's form is never read or kept (D7).
  await snapshotSubmittedApplication(tx, userId, applicationId, null, key);
  try {
    const res = await applyTransition(tx, {
      applicationId,
      event: 'mark_submitted_manually',
      actor: `user:${userId}`,
      reason: 'site_confirmed',
      trace: currentOrigin(),
    });
    await writeAudit(tx, {
      ...auditOf(userId),
      action: 'application.submit.site_confirmed',
      target: { type: 'application', id: applicationId },
    });
    return { state: res.to, changed: true };
  } catch (err) {
    if (err instanceof InvalidTransitionError) {
      throw new AppError('conflict', 'Application cannot be marked sent', [
        { path: 'state', code: err.code },
      ]);
    }
    throw err;
  }
}

async function openImpl(
  opts: StepFillServiceOptions,
  ...[t, userId, url]: Parameters<StepFillService['open']>
): ReturnType<StepFillService['open']> {
  const place = placeOf(url, opts.tenants);
  if (place === null) return no('not_a_form');
  return run(t, async (tx) => {
    const g = await gate(opts, tx, userId, place);
    if (!g.ok) return no(g.reason);
    const jobRef = place.jobRef ?? '';
    const sessionId = await openStepFillSession(tx, {
      userId,
      applicationId: g.id,
      system: place.system,
      tenant: place.tenant,
      jobRef,
      traceId: currentOrigin().traceId,
    });
    await writeAudit(tx, {
      ...auditOf(userId),
      action: 'fill.session_opened',
      target: { type: 'application', id: g.id },
    });
    const saved = await savedAnswersUsableAt(tx, g.companyId);
    return {
      allowed: true,
      sessionId,
      applicationId: g.id,
      system: place.system,
      tenant: place.tenant,
      jobRef,
      notice: {
        version: FILL_NOTICE_VERSION,
        seen: await fillNoticeSeen(tx, userId, place.system),
      },
      savedQuestionKeys: [...saved.keys()],
    };
  });
}

async function noticeSeenImpl(
  opts: StepFillServiceOptions,
  ...[t, userId, system, version]: Parameters<StepFillService['noticeSeen']>
): ReturnType<StepFillService['noticeSeen']> {
  // Only the current notice can be marked read; an old or invented version is not a yes to this one.
  if (version !== FILL_NOTICE_VERSION)
    throw new AppError('conflict', 'This notice is out of date', [
      { path: 'version', code: 'stale' },
    ]);
  await run(t, (tx) => markFillNoticeSeen(tx, userId, system));
  return { seen: true };
}

async function permissionImpl(
  opts: StepFillServiceOptions,
  ...[t, userId, system, granted]: Parameters<StepFillService['permission']>
): ReturnType<StepFillService['permission']> {
  await run(t, (tx) =>
    writeAudit(tx, {
      ...auditOf(userId),
      action: granted ? 'fill.permission_granted' : 'fill.permission_removed',
      target: { type: 'fill_system', id: system },
    }),
  );
  return { recorded: true };
}

type Values = Awaited<ReturnType<StepFillService['values']>>;
/** The sealed address for replies, when that is the form's email: opened after the transaction. */
type SealedEmail = NonNullable<RefRow['enc']> | null;

/**
 * The email a form of this application gets (T-1014): the one place that decides is
 * `applicationEmail`, through `replyEmailRef`; null is the person's plain address. The value comes
 * from the reference's own row, never from a second read of the account here.
 */
async function formEmail(
  tx: Tx,
  userId: string,
  system: string,
  applicationId: string,
): Promise<{ value: string | null; sealed: SealedEmail }> {
  const [app] = await tx
    .select({ profileId: applications.profileId, jobId: applications.jobId })
    .from(applications)
    .where(and(eq(applications.id, applicationId), eq(applications.userId, userId)));
  const { profileId = null, jobId = null } = app ?? {};
  // Without the job nothing says whether its board takes our addresses, so the plain one it is.
  const ours =
    jobId === null ? null : await replyEmailRef(tx, userId, { ats: system, profileId, jobId });
  const ref = ours ?? 'account:email';
  const [row] = await loadRefRows(tx, userId, [ref]);
  // A reference whose row is gone (an address that was closed) fills nothing.
  if (row === undefined) return { value: null, sealed: null };
  return { value: row.value, sealed: row.enc };
}

async function valuesIn(
  opts: StepFillServiceOptions,
  t: UserTx,
  userId: string,
  input: Parameters<StepFillService['values']>[1],
): Promise<{ result: Values; sealed: SealedEmail }> {
  const place = placeOf(input.url, opts.tenants);
  const no = (reason: StepFillRefusal) => ({ result: refuse(reason), sealed: null });
  if (place === null) return no('not_a_form');
  return run(t, async (tx) => {
    const g = await gate(opts, tx, userId, place);
    if (!g.ok) return no(g.reason);
    if ((await openSessionAt(tx, input.sessionId, place, g.id)) === null)
      return no('session_ended');
    if (!(await fillNoticeSeen(tx, userId, place.system))) return no('notice_unread');

    const withheld: { key: string; why: 'sensitive' | 'never_filled' | 'no_answer' }[] = [];
    const wanted: string[] = [];
    for (const key of new Set(input.answerKeys)) {
      const why = withheldReason(key);
      // D10: sensitive answers are the person's to answer here, so such a key is always withheld.
      if (why !== null || PERSON_SENDS_S3_KEYS.includes(key))
        withheld.push({ key, why: why ?? 'sensitive' });
      else wanted.push(key);
    }
    const library = new Map((await loadLibraryAnswers(tx, userId, wanted)).map((a) => [a.key, a]));
    const account = await loadAccountContact(tx, userId);
    const email = wanted.includes('email')
      ? await formEmail(tx, userId, place.system, g.id)
      : { value: null, sealed: null };
    const answers: { key: string; value: string | string[] }[] = [];
    for (const key of wanted) {
      const row = library.get(key);
      if (row?.sensitive === true) {
        withheld.push({ key, why: 'sensitive' });
        continue;
      }
      // The email is the address chosen for this application; a sealed one is added by `values`.
      if (key === 'email' && email.sealed !== null) continue;
      const fromAccount = ACCOUNT_KEYS.find((k) => k === key);
      const value =
        key === 'email'
          ? email.value
          : (row?.value ?? (fromAccount === undefined ? null : account[fromAccount]));
      if (value === null || value === '') withheld.push({ key, why: 'no_answer' });
      else answers.push({ key, value });
    }

    // Only keys this server holds for this person, usable at this employer, are answered.
    const saved = await savedAnswersUsableAt(tx, g.companyId);
    const questions: { key: string; value: string }[] = [];
    for (const key of new Set(input.questionKeys)) {
      const value = saved.get(key);
      if (value === undefined) withheld.push({ key, why: 'no_answer' });
      else questions.push({ key, value });
    }
    await touchStepFillPress(tx, input.sessionId);
    return { result: { allowed: true, answers, questions, withheld }, sealed: email.sealed };
  });
}

async function resultImpl(
  opts: StepFillServiceOptions,
  ...[t, userId, input]: Parameters<StepFillService['result']>
): ReturnType<StepFillService['result']> {
  // A sensitive key we never handed out cannot have been filled by us: refuse the report.
  if (input.s3Keys.some((k) => !PERSON_SENDS_S3_KEYS.includes(k)))
    throw new AppError('invalid_request', 'Unknown sensitive key', [
      { path: 's3Keys', code: 'not_on_list' },
    ]);
  return run(t, async (tx) => {
    const s = await loadStepFillSession(tx, input.sessionId);
    if (s === null) throw new AppError('not_found', 'Not found');
    // Counts are for a press we answered: no values handed out, or a session that is over, no row.
    if (s.endedAt !== null || s.lastPressAt === null)
      throw new AppError('conflict', 'No fill to report', [{ path: 'session', code: 'ended' }]);
    const stepNo = await recordStepFill(tx, {
      userId,
      sessionId: s.id,
      counts: {
        filled: input.filled,
        hadValue: input.hadValue,
        yours: input.yours,
        neverFilled: input.neverFilled,
      },
      s3Keys: input.s3Keys,
      traceId: currentOrigin().traceId,
    });
    await writeAudit(tx, {
      ...auditOf(userId),
      action: 'fill.step_filled',
      target: { type: 'application', id: s.applicationId },
    });
    return { stepNo };
  });
}

async function endedImpl(
  opts: StepFillServiceOptions,
  ...[t, userId, sessionId, reason]: Parameters<StepFillService['ended']>
): ReturnType<StepFillService['ended']> {
  return run(t, async (tx) => {
    const s = await loadStepFillSession(tx, sessionId);
    if (s === null) throw new AppError('not_found', 'Not found');
    if (reason === 'check' || reason === 'blocked') {
      // Kept per application and for good, also when the session was already over (D16).
      if (await recordFillCheck(tx, userId, s.applicationId, reason)) {
        await writeAudit(tx, {
          ...auditOf(userId),
          action: 'fill.check_seen',
          target: { type: 'application', id: s.applicationId },
        });
      }
    }
    return { ended: await endStepFillSession(tx, sessionId, reason) };
  });
}

type Sent = { state: ApplicationState; changed: boolean };

function confirmedIn(
  opts: StepFillServiceOptions,
  u: UserTx,
  userId: string,
  input: Parameters<StepFillService['confirmed']>[1],
  key: UserKey,
): Promise<Sent> {
  const place = placeOf(input.url, opts.tenants);
  return run(u, async (tx) => {
    const s = await loadStepFillSession(tx, input.sessionId);
    if (s === null) throw new AppError('not_found', 'Not found');
    const [row] = await tx
      .select({ state: applications.state })
      .from(applications)
      .where(and(eq(applications.id, s.applicationId), eq(applications.userId, userId)));
    if (row === undefined) throw new AppError('not_found', 'Not found');
    const unchanged = { state: row.state as ApplicationState, changed: false };
    // Each of these is "we did not see a confirmation": nothing changes, and the panel asks.
    if (s.endedAt !== null) return unchanged;
    if (place === null || place.system !== s.system) return unchanged;
    if (place.tenant.toLowerCase() !== s.tenant.toLowerCase()) return unchanged;
    if (place.jobRef !== null && place.jobRef !== s.jobRef) return unchanged;
    if (!input.trustedPress) return unchanged;
    if ((await stepFillCount(tx, s.id)) === 0 || s.lastPressAt === null) return unchanged;
    const age = Date.now() - s.lastPressAt.getTime();
    if (age > STEP_FILL_SESSION_MINUTES * 60_000) return unchanged;
    await markTrustedPress(tx, s.id);
    const sent = await markSent(tx, userId, s.applicationId, key);
    await endStepFillSession(tx, s.id, 'site_confirmed');
    return sent;
  });
}

export function createStepFillService(opts: StepFillServiceOptions): StepFillService {
  return {
    open: (...a) => openImpl(opts, ...a),
    noticeSeen: (...a) => noticeSeenImpl(opts, ...a),
    permission: (...a) => permissionImpl(opts, ...a),
    // The transaction closes first; only then is the key read, and only for a sealed address.
    async values(userId, input) {
      const { result, sealed } = await opts.db.withUserTx(userId, (u) =>
        valuesIn(opts, u, userId, input),
      );
      if (sealed === null || !result.allowed) return result;
      const key = await opts.keys.get(userId);
      const value = decryptField<string>(key, sealed.at, sealed.ciphertext);
      return { ...result, answers: [...result.answers, { key: 'email', value }] };
    },
    result: (...a) => resultImpl(opts, ...a),
    ended: (...a) => endedImpl(opts, ...a),
    // The person's key is read before the transaction opens (no I/O inside one); `userId` is the
    // principal's, passed by the route (CO-19).
    async confirmed(userId, input) {
      const key = await opts.keys.get(userId);
      return opts.db.withUserTx(userId, (u) => confirmedIn(opts, u, userId, input, key));
    },
  };
}
