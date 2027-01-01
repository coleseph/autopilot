/**
 * Notification delivery (T-509). Outbox topics `notify.needs_you` and
 * `notify.status_change` become rows in `notifications` (one per channel) and
 * are sent through the injected transports.
 *
 * No duplicates under retries (AC 1): the row is keyed by
 * (user_id, `<outbox idempotency key>:<channel>`) and `sent_at` is the claim.
 * A delivery attempt first claims the row (sent_at = now) in one transaction,
 * then sends, and releases the claim only when the transport throws so the
 * outbox retry can try again. A re-delivered outbox message therefore finds a
 * claimed row and does nothing. The cost is at-most-once on a hard crash
 * between claim and send; for a notification that is the right side to fail on.
 */
import type { ApplicationState, OutboxPayload } from '@autopilot/contracts';
import {
  applications,
  countHeldDevices,
  countReadyApplications,
  flushHeldDevices,
  isEmailSuppressed,
  notifications,
  registerUnsubToken,
  unsubGeneration,
  userSettings,
  users,
  type DataAccess,
  type OutboxMessage,
  type Tx,
  heldUntold,
  jobsAddressesOf,
  markTold,
  testIsPending,
} from '@autopilot/db';
import {
  buildHeldNotice,
  testMarkHash,
  testMarkOfId,
  testSubject,
  type HeldReason,
} from '@autopilot/inbox';
import { createLogger, type Logger } from '@autopilot/observability';
import { and, eq, gte, isNull, sql } from 'drizzle-orm';
import type { OutboxHandlers } from '../workflows/dispatcher.js';
import {
  digestContent,
  billingBlockedContent,
  exportReadyContent,
  needsYouContent,
  newPhoneContent,
  sendRoutePausedContent,
  newSignInContent,
  newSignInSummaryContent,
  NOTIFY_STATES,
  readyOnComputerContent,
  statusContent,
  type Channel,
  type Kind,
  type NotificationContent,
  mailHeldContent,
} from './kinds.js';
import { addressHashes, currentKey, tokenHash, unsubscribeToken, type NotifyKey } from './hash.js';
import { decide, localParts, resolvePrefs, type ResolvedPrefs } from './prefs.js';
import {
  PermanentSendError,
  SenderUnavailableError,
  guardedEmail,
  guardedPush,
  type EmailSender,
  type PushSender,
  type PushTarget,
} from './senders.js';

import { currentOrigin } from '@autopilot/observability';
/** Days a held message stays after its owner was told (tidy.ts). */
const HELD_KEPT_DAYS = 7;

export interface NotifyDeps {
  readonly data: DataAccess;
  readonly email: EmailSender;
  readonly push: PushSender;
  /** Loads the user's web-push endpoints (decrypting the auth secret). Defaults to none. */
  readonly pushTargets?: (userId: string) => Promise<readonly PushTarget[]>;
  /** Deletes a subscription the push service reported gone (T-717). Defaults to nothing. */
  readonly pushGone?: (userId: string, target: PushTarget) => Promise<void>;
  /**
   * K_notify, every retained version (T-717). With keys, each email is checked against the
   * suppression list inside the claim transaction and carries an unsubscribe token; a failure of
   * either check rolls the claim back, so the send fails closed. Left out only where the memory
   * sender is wired (dev and test): the SES sender refuses a message with no token.
   */
  readonly notifyKeys?: readonly NotifyKey[];
  /** Where `notify.sender_unavailable` goes (it alarms). Defaults to the process logger. */
  readonly log?: Pick<Logger, 'error'>;
  readonly now?: () => Date;
}

interface StoredContent {
  readonly kind: Kind;
  readonly title: string;
  readonly body: string;
  readonly link: string;
  readonly deliverAfter?: string;
}

interface Claimed {
  readonly id: string;
  readonly channel: Channel;
  readonly content: StoredContent;
}

const request = (userId: string, reason: string) =>
  ({
    scope: 'notification_send' as const,
    userId,
    reason,
    trace: currentOrigin(),
  }) as const;

async function loadUser(
  tx: Tx,
  userId: string,
): Promise<{ email: string; prefs: ResolvedPrefs } | null> {
  const [user] = await tx
    .select({ email: users.email, status: users.status })
    .from(users)
    .where(eq(users.id, userId));
  if (user === undefined || user.status !== 'active') return null;
  const [settings] = await tx
    .select({
      notificationPrefs: userSettings.notificationPrefs,
      quietHours: userSettings.quietHours,
      timezone: userSettings.timezone,
    })
    .from(userSettings)
    .where(eq(userSettings.userId, userId));
  return {
    email: user.email,
    prefs: resolvePrefs(settings ?? { notificationPrefs: null, quietHours: null, timezone: null }),
  };
}

/** Insert the per-channel rows (no-op on conflict), then claim the ones that are due and unsent. */
async function claimDue(
  tx: Tx,
  userId: string,
  baseKey: string,
  content: NotificationContent,
  channels: readonly Channel[],
  deliverAfter: Date | null,
  now: Date,
): Promise<Claimed[]> {
  const stored: StoredContent = {
    kind: content.kind,
    title: content.title,
    body: content.body,
    link: content.link,
    ...(deliverAfter === null ? {} : { deliverAfter: deliverAfter.toISOString() }),
  };
  for (const channel of channels) {
    await tx
      .insert(notifications)
      .values({
        userId,
        channel,
        kind: content.kind,
        payload: stored,
        dedupeKey: `${baseKey}:${channel}`,
      })
      .onConflictDoNothing({ target: [notifications.userId, notifications.dedupeKey] });
  }
  return claimUnsent(tx, userId, now, `${baseKey}:%`);
}

/** Claim unsent rows that are due (deliverAfter passed or absent), optionally for one key prefix. */
async function claimUnsent(
  tx: Tx,
  userId: string,
  now: Date,
  keyLike?: string,
): Promise<Claimed[]> {
  const rows = await tx
    .update(notifications)
    .set({ sentAt: now })
    .where(
      and(
        eq(notifications.userId, userId),
        isNull(notifications.sentAt),
        sql`coalesce((${notifications.payload}->>'deliverAfter')::timestamptz, '-infinity') <= ${now.toISOString()}::timestamptz`,
        keyLike === undefined ? undefined : sql`${notifications.dedupeKey} like ${keyLike}`,
      ),
    )
    .returning({
      id: notifications.id,
      channel: notifications.channel,
      payload: notifications.payload,
    });
  return rows.map((r) => ({
    id: r.id,
    channel: r.channel as Channel,
    content: r.payload as StoredContent,
  }));
}

/** Log events that alarm (alert-rules.ts METRIC_EVENTS.notifySenderUnavailable). */
export const NOTIFY_EVENTS = { senderUnavailable: 'notify.sender_unavailable' } as const;

let defaultLog: Pick<Logger, 'error'> | undefined;
function processLog(): Pick<Logger, 'error'> {
  defaultLog ??= createLogger({
    service: 'workers',
    env: process.env['ENV'] ?? 'dev',
    version: process.env['APP_VERSION'] ?? '0.0.0',
  });
  return defaultLog;
}

interface Prepared {
  readonly claimed: readonly Claimed[];
  /** One token per user, set when an email will be sent. */
  readonly unsubscribeToken?: string;
}

/**
 * Inside the claim transaction: drop email rows for a suppressed address (the claim stays, so the
 * row is never retried) and resolve the user's unsubscribe token. Any error here rolls the whole
 * claim back, so a failed check never turns into a send.
 */
async function prepareEmail(
  tx: Tx,
  deps: NotifyDeps,
  userId: string,
  address: string,
  claimed: readonly Claimed[],
): Promise<Prepared> {
  const keys = deps.notifyKeys;
  if (keys === undefined || !claimed.some((c) => c.channel === 'email')) return { claimed };
  const hashes = addressHashes(keys, address).map((h) => h.hash);
  if (await isEmailSuppressed(tx, hashes)) {
    // There is no outcome column: the row stays claimed and says why in its payload.
    for (const row of claimed.filter((c) => c.channel === 'email')) {
      await tx
        .update(notifications)
        .set({ payload: { ...row.content, suppressed: true } })
        .where(eq(notifications.id, row.id));
    }
    return { claimed: claimed.filter((c) => c.channel !== 'email') };
  }
  const key = currentKey(keys);
  const generation = await unsubGeneration(tx);
  const token = unsubscribeToken(key, userId, generation);
  if (!(await registerUnsubToken(tx, tokenHash(key, token), generation, key.version)))
    throw new Error('unsubscribe token generation moved; retry');
  return { claimed, unsubscribeToken: token };
}

async function release(deps: NotifyDeps, userId: string, ids: readonly string[]): Promise<void> {
  if (ids.length === 0) return;
  await deps.data.withSystemTx(request(userId, 'release failed notification'), async (tx) => {
    for (const id of ids) {
      await tx.update(notifications).set({ sentAt: null }).where(eq(notifications.id, id));
    }
  });
}

async function sentTo(deps: NotifyDeps, userId: string, id: string): Promise<Set<string>> {
  const rows = await deps.data.withSystemTx(
    request(userId, 'read push targets already sent'),
    (tx) =>
      tx
        .select({ done: notifications.pushSentTo })
        .from(notifications)
        .where(eq(notifications.id, id)),
  );
  return new Set(rows[0]?.done ?? []);
}

async function recordSent(
  deps: NotifyDeps,
  userId: string,
  id: string,
  subscriptionId: string,
): Promise<void> {
  await deps.data.withSystemTx(request(userId, 'record push target sent'), async (tx) => {
    await tx
      .update(notifications)
      .set({ pushSentTo: sql`array_append(${notifications.pushSentTo}, ${subscriptionId}::uuid)` })
      .where(
        and(
          eq(notifications.id, id),
          sql`NOT (${subscriptionId}::uuid = ANY(${notifications.pushSentTo}))`,
        ),
      );
  });
}

/** Send claimed rows; rows whose transport throws are released and the first error is rethrown. */
async function sendClaimed(
  deps: NotifyDeps,
  userId: string,
  email: string,
  prepared: Prepared,
): Promise<void> {
  const { claimed } = prepared;
  const mail = guardedEmail(deps.email);
  const push = guardedPush(deps.push);
  const failed: string[] = [];
  let firstError: unknown;
  for (const row of claimed) {
    try {
      const { title, body, link } = row.content;
      if (row.channel === 'email') {
        await mail.send({
          to: email,
          subject: title,
          text: body,
          link,
          idempotencyKey: row.id,
          kind: row.content.kind,
          ...(prepared.unsubscribeToken === undefined
            ? {}
            : { unsubscribeToken: prepared.unsubscribeToken }),
        });
      } else {
        const targets = (await deps.pushTargets?.(userId)) ?? [];
        // Targets that already accepted this notification are skipped, so a retry after a failure
        // on another target does not send twice (T-934 AC 1).
        const done = targets.length === 0 ? new Set<string>() : await sentTo(deps, userId, row.id);
        for (const target of targets) {
          if (target.subscriptionId !== undefined && done.has(target.subscriptionId)) continue;
          const urgency = row.content.kind === 'needs_you' || row.content.kind === 'interview';
          const result = await push.send(target, {
            kind: row.content.kind,
            title,
            body,
            link,
            idempotencyKey: row.id,
            urgency: urgency ? 'high' : 'normal',
          });
          if (result === 'gone') await deps.pushGone?.(userId, target);
          // Recorded right away, in its own statement: a throw on the next target keeps this one.
          if (result !== undefined && target.subscriptionId !== undefined)
            await recordSent(deps, userId, row.id, target.subscriptionId);
        }
      }
    } catch (error) {
      // A permanent refusal keeps the claim: a retry would be refused again.
      if (error instanceof PermanentSendError) continue;
      // Our account or setup, not the message: the claim is released below and the outbox retries.
      if (error instanceof SenderUnavailableError)
        (deps.log ?? processLog()).error('email sender unavailable', {
          event: NOTIFY_EVENTS.senderUnavailable,
          errorCode: error.code,
        });
      failed.push(row.id);
      firstError ??= error;
    }
  }
  await release(deps, userId, failed);
  if (failed.length > 0) throw firstError instanceof Error ? firstError : new Error('send failed');
}

/** Deliver one logical notification (all enabled channels), honouring preferences and quiet hours. */
export async function deliverNotification(
  deps: NotifyDeps,
  userId: string,
  baseKey: string,
  content: NotificationContent,
): Promise<void> {
  await deliverNotificationReport(deps, userId, baseKey, content);
}

/** Like `deliverNotification`; says whether an email went to SES (false: skipped, or the address is suppressed). */
export async function deliverNotificationReport(
  deps: NotifyDeps,
  userId: string,
  baseKey: string,
  content: NotificationContent,
): Promise<boolean> {
  const now = (deps.now ?? (() => new Date()))();
  const planned = await deps.data.withSystemTx(
    request(userId, `notify ${content.kind}`),
    async (tx) => {
      const user = await loadUser(tx, userId);
      if (user === null) return null;
      const decision = decide(content.kind, user.prefs, now);
      if (decision.action === 'skip') return null;
      const deliverAfter = decision.action === 'defer' ? decision.until : null;
      const claimed = await claimDue(
        tx,
        userId,
        baseKey,
        content,
        decision.channels,
        deliverAfter,
        now,
      );
      return {
        email: user.email,
        prepared: await prepareEmail(tx, deps, userId, user.email, claimed),
      };
    },
  );
  if (planned === null) return false;
  await sendClaimed(deps, userId, planned.email, planned.prepared);
  return planned.prepared.claimed.some((c) => c.channel === 'email');
}

/**
 * T-1016 section 6: tell a person that mail is held. The rows are read now, so nothing of the kind lies
 * in the outbox, and a person who asked for all of it meanwhile gets nothing. The rows are marked told
 * once SES took the notice, or 'app' when no email can go (the list in the app shows them anyway).
 */
export async function sendHeldNotice(
  deps: NotifyDeps,
  userId: string,
  baseKey: string,
): Promise<'sent' | 'skipped'> {
  const now = (deps.now ?? (() => new Date()))();
  const rows = await deps.data.withUserTx(userId, (tx) => heldUntold(tx));
  if (rows.length === 0) return 'skipped';
  const notice = buildHeldNotice(
    rows.map((r) => ({
      domain: r.domain,
      verified: r.verified,
      reason: r.reason as HeldReason,
      goesOn: new Date(now.getTime() + HELD_KEPT_DAYS * 86_400_000),
    })),
  );
  const emailed = await deliverNotificationReport(deps, userId, baseKey, mailHeldContent(notice));
  const ids = rows.map((r) => r.id);
  await deps.data.withUserTx(userId, (tx) => markTold(tx, ids, emailed ? 'email' : 'app'));
  return 'sent';
}

/**
 * T-1017 AC 3: the test message of a Gmail or Outlook set-up. It goes to the person's +jobs address through the
 * same email port, suppression list and limits as any notice, so it proves the person's rule and nothing else.
 * It goes only while the mark is the one of the person's open set-up; the outbox may retry it harmlessly.
 */
export async function sendSetupTest(
  deps: NotifyDeps,
  userId: string,
  mark: string,
  baseKey: string,
): Promise<'sent' | 'skipped'> {
  const keys = deps.notifyKeys;
  const plan = await deps.data.withSystemTx(request(userId, 'notify set-up test'), async (tx) => {
    if (!(await testIsPending(tx, userId, testMarkHash(mark)))) return null;
    const user = await loadUser(tx, userId);
    const who = await jobsAddressesOf(tx, userId);
    if (user === null || who === null) return null;
    if (
      keys !== undefined &&
      (await isEmailSuppressed(
        tx,
        addressHashes(keys, user.email).map((h) => h.hash),
      ))
    )
      return null;
    return { to: who.jobsAddresses[0] ?? null };
  });
  if (plan?.to == null) return 'skipped';
  await guardedEmail(deps.email).send({
    to: plan.to,
    subject: testSubject(mark),
    text: 'This is the test message you asked for. It shows that your rule sends mail for your +jobs address to us. You need do nothing with it.',
    link: '/settings/reply-address',
    idempotencyKey: baseKey,
    kind: 'mail_held',
  });
  return 'sent';
}

/** Send notifications that were deferred by quiet hours and are now due. */
export async function flushDeferred(deps: NotifyDeps, userId: string): Promise<number> {
  const now = (deps.now ?? (() => new Date()))();
  const planned = await deps.data.withSystemTx(
    request(userId, 'flush deferred notifications'),
    async (tx) => {
      const user = await loadUser(tx, userId);
      if (user === null) return null;
      const claimed = await claimUnsent(tx, userId, now);
      return {
        email: user.email,
        prepared: await prepareEmail(tx, deps, userId, user.email, claimed),
      };
    },
  );
  if (planned === null) return 0;
  await sendClaimed(deps, userId, planned.email, planned.prepared);
  return planned.prepared.claimed.length;
}

/** True when `now` falls in the user's digest hour. The caller decides which users to ask about. */
export function digestDue(prefs: ResolvedPrefs, now: Date): boolean {
  return localParts(now, prefs.timezone).hour === prefs.digestHour;
}

/**
 * Send today's digest for one user if it is their digest hour and anything changed in the last
 * 24 hours. The key `digest:<local date>` makes repeated calls in the same day a no-op.
 */
export async function sendDigest(deps: NotifyDeps, userId: string): Promise<'sent' | 'skipped'> {
  const now = (deps.now ?? (() => new Date()))();
  const since = new Date(now.getTime() - 24 * 3600 * 1000);
  const plan = await deps.data.withSystemTx(request(userId, 'build digest'), async (tx) => {
    const user = await loadUser(tx, userId);
    if (user === null || !digestDue(user.prefs, now)) return null;
    const rows = await tx
      .select({ state: applications.state, n: sql<number>`count(*)::int` })
      .from(applications)
      .where(and(eq(applications.userId, userId), gte(applications.stateChangedAt, since)))
      .groupBy(applications.state);
    return { counts: Object.fromEntries(rows.map((r) => [r.state, r.n])), prefs: user.prefs };
  });
  if (plan === null || Object.values(plan.counts).every((n) => n === 0)) return 'skipped';
  await deliverNotification(
    deps,
    userId,
    `digest:${localParts(now, plan.prefs.timezone).date}`,
    digestContent(plan.counts),
  );
  return 'sent';
}

/**
 * T-732 §6: one reminder a day that approved applications wait on the user's computer. The count
 * is read when it is delivered, so a user who submitted them all in the meantime gets nothing.
 */
export async function sendReadyOnComputer(
  deps: NotifyDeps,
  userId: string,
  baseKey: string,
): Promise<'sent' | 'skipped'> {
  const count = await deps.data.withSystemTx(request(userId, 'count ready applications'), (tx) =>
    countReadyApplications(tx, userId),
  );
  if (count === 0) return 'skipped';
  await deliverNotification(deps, userId, baseKey, readyOnComputerContent(count));
  return 'sent';
}

/**
 * T-510 CO-21 D6: the summary for new-device notices the hourly cap held back. It counts, sends,
 * then marks, all up to the same instant: a failed send leaves the rows held for the retry, and a
 * device held later keeps its own summary. Nothing is sent when a later notice already reported
 * them, so the owner may get a device twice but never zero times.
 */
export async function sendNewSignInSummary(
  deps: NotifyDeps,
  userId: string,
  baseKey: string,
): Promise<'sent' | 'skipped'> {
  const upTo = (deps.now ?? (() => new Date()))();
  const count = await deps.data.withUserTx(userId, (tx) => countHeldDevices(tx, userId, upTo));
  if (count === 0) return 'skipped';
  await deliverNotification(deps, userId, baseKey, newSignInSummaryContent(count));
  await deps.data.withUserTx(userId, (tx) => flushHeldDevices(tx, userId, upTo));
  return 'sent';
}

/** Outbox handlers for the notify topics. Wire into `drainOutboxOnce`. */
export function notifyHandlers(deps: NotifyDeps): OutboxHandlers {
  return {
    'notify.needs_you': (message: OutboxMessage<'notify.needs_you'>) => {
      const p: OutboxPayload<'notify.needs_you'> = message.payload;
      return deliverNotification(
        deps,
        p.userId,
        message.idempotencyKey,
        needsYouContent(p.applicationId, p.reason),
      );
    },
    'notify.export_ready': (message: OutboxMessage<'notify.export_ready'>) =>
      deliverNotification(
        deps,
        message.payload.userId,
        message.idempotencyKey,
        exportReadyContent(),
      ),
    'notify.billing_blocked': (message: OutboxMessage<'notify.billing_blocked'>) =>
      deliverNotification(
        deps,
        message.payload.userId,
        message.idempotencyKey,
        billingBlockedContent(),
      ),
    'notify.new_sign_in': (message: OutboxMessage<'notify.new_sign_in'>) => {
      const p: OutboxPayload<'notify.new_sign_in'> = message.payload;
      return deliverNotification(
        deps,
        p.userId,
        message.idempotencyKey,
        newSignInContent(p.browser, p.os, p.others),
      );
    },
    'notify.send_route_paused': ({ payload: p, idempotencyKey }) =>
      deliverNotification(deps, p.userId, idempotencyKey, sendRoutePausedContent(p.ats, p.count)),
    'notify.mail_test': async ({ payload: p, idempotencyKey }) => {
      await sendSetupTest(deps, p.userId, testMarkOfId(p.testId), idempotencyKey);
    },
    'notify.mail_held': async ({ payload: p, idempotencyKey }) => {
      await sendHeldNotice(deps, p.userId, idempotencyKey);
    },
    'notify.new_phone': (message: OutboxMessage<'notify.new_phone'>) =>
      deliverNotification(deps, message.payload.userId, message.idempotencyKey, newPhoneContent()),
    'notify.new_sign_in_summary': async (message: OutboxMessage<'notify.new_sign_in_summary'>) => {
      await sendNewSignInSummary(deps, message.payload.userId, message.idempotencyKey);
    },
    'notify.ready_on_computer': async (message: OutboxMessage<'notify.ready_on_computer'>) => {
      await sendReadyOnComputer(deps, message.payload.userId, message.idempotencyKey);
    },
    'notify.status_change': (message: OutboxMessage<'notify.status_change'>) => {
      const p: OutboxPayload<'notify.status_change'> = message.payload;
      const toState: ApplicationState = p.toState;
      const content = statusContent(p.applicationId, toState, p.emailEventId);
      // An email-made move is always announced (T-728 condition 2), whatever the state.
      if (content.kind === 'status_change' && !NOTIFY_STATES.has(toState) && !p.emailEventId)
        return Promise.resolve();
      return deliverNotification(deps, p.userId, message.idempotencyKey, content);
    },
  };
}
