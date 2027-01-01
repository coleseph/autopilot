/**
 * The inbox worker side of the Gmail integration (T-504): history sync, triage, undo, watch
 * renewal, polling fallback, and revoke-and-purge on disconnect. The only code that decrypts a
 * Gmail refresh token (TM-INB-01).
 *
 * Message content lives only in this process's memory for the length of one classification. What
 * is stored per message is its Gmail ids, sender domain, category, confidence, method and the
 * action (TM-INB-02). Logs carry ids, counts and enums only. All Google and model calls happen
 * outside database transactions.
 */
import type { FieldRef } from '@autopilot/crypto';
import {
  deleteGmailData,
  getGmailConnection,
  getUndoTarget,
  gmailDueSyncs,
  hasEmailEvent,
  insertEmailEvent,
  findInvitationItem,
  insertInterviewItem,
  recordInvitation,
  userTimeZone,
  insertUndoEntry,
  listOutcomeCandidates,
  markUndone,
  recordEmailOutcome,
  updateGmailConnection,
  type DataAccess,
  type GmailConnectionRow,
  type Tx,
} from '@autopilot/db';
import { currentOrigin, withSpan, type Logger } from '@autopilot/observability';
import { classifyMessage, type EmailModel } from '../classifier/classify.js';
import { displayNameOf, matchOutcome } from '../outcomes/match.js';
import { interviewFacts } from '../scheduling/facts.js';
import { suggestKind } from '../scheduling/kind.js';
import { parseInvitation } from '../scheduling/ics.js';
import { refreshTokenRef } from './connect.js';
import { GoogleHttpError } from './google-http.js';
import { applyChange, CATEGORY_LABELS, NO_CHANGE, planLabelChange, undoChange } from './labels.js';
import { calendarText, toEmailMessage } from './mime.js';
import {
  GrantRevokedError,
  HistoryGoneError,
  UNDO_DAYS,
  type GmailApi,
  type GoogleOAuth,
} from './types.js';

export interface CredentialOpener {
  decrypt(ref: FieldRef, ciphertext: Uint8Array): Promise<string>;
}

export interface GmailWorkerDeps {
  readonly data: DataAccess;
  readonly oauth: GoogleOAuth;
  readonly gmail: GmailApi;
  readonly opener: CredentialOpener;
  /** Pub/Sub topic Gmail publishes to, projects/<p>/topics/<t>. */
  readonly topicName: string;
  /** The classifier's model for one user (createGatewayEmailModel); null means rules only. */
  readonly model: ((userId: string) => EmailModel) | null;
  readonly now?: () => Date;
  readonly logger?: Logger;
}

/** Most messages one sync will triage; the rest wait for the next sync (bounded work per run). */
export const MAX_MESSAGES_PER_SYNC = 200;
const MAX_HISTORY_PAGES = 20;
const WATCH_RENEW_MS = 24 * 3600 * 1000;
/** Polling fallback: a mailbox with no sync for this long is synced without a push. */
export const POLL_STALE_SECONDS = 15 * 60;

export interface SyncResult {
  readonly outcome: 'synced' | 'skipped' | 'revoked' | 'history_reset';
  readonly processed: number;
}

function bigger(a: string, b: string): boolean {
  return BigInt(a) > BigInt(b);
}

export function createGmailWorker(deps: GmailWorkerDeps) {
  const now = deps.now ?? (() => new Date());
  const asUser = <T>(userId: string, reason: string, fn: (tx: Tx) => Promise<T>) =>
    deps.data.withSystemTx({ scope: 'gmail_sync', userId, reason, trace: currentOrigin() }, fn);

  async function accessToken(c: GmailConnectionRow): Promise<string | null> {
    if (c.encRefreshToken === null) return null;
    const refresh = await deps.opener.decrypt(refreshTokenRef(c.userId, c.id), c.encRefreshToken);
    try {
      return (await deps.oauth.refresh(refresh)).access_token;
    } catch (err) {
      if (!(err instanceof GrantRevokedError)) throw err;
      await asUser(c.userId, 'gmail grant revoked', (tx) =>
        updateGmailConnection(tx, c.userId, { status: 'revoked', revokedAt: now() }),
      );
      deps.logger?.warn('gmail grant revoked by user at google', { userId: c.userId });
      return null;
    }
  }

  async function labelIds(token: string): Promise<Map<string, string>> {
    const byName = new Map<string, string>();
    for (const l of await deps.gmail.listLabels(token)) byName.set(l.name, l.id);
    return byName;
  }

  async function ensureLabel(token: string, cache: Map<string, string>, name: string) {
    const hit = cache.get(name);
    if (hit !== undefined) return hit;
    const created = await deps.gmail.createLabel(token, name);
    cache.set(name, created.id);
    return created.id;
  }

  /** New INBOX message ids since the cursor, oldest first, and the cursor to store after them. */
  async function newMessages(token: string, cursor: string) {
    const ids: string[] = [];
    let latest = cursor;
    let pageToken: string | undefined;
    for (let page = 0; page < MAX_HISTORY_PAGES; page++) {
      const res = await deps.gmail.listHistory(token, cursor, pageToken);
      if (bigger(res.historyId, latest)) latest = res.historyId;
      for (const h of res.history)
        for (const added of h.messagesAdded ?? [])
          if (added.message.labelIds.includes('INBOX') && !ids.includes(added.message.id))
            ids.push(added.message.id);
      pageToken = res.nextPageToken;
      if (pageToken === undefined || ids.length >= MAX_MESSAGES_PER_SYNC) break;
    }
    // If we stopped early, keep the cursor where it was so the rest is read next time; message
    // ids already recorded are skipped, so re-reading is safe.
    const complete = pageToken === undefined;
    return { ids: ids.slice(0, MAX_MESSAGES_PER_SYNC), next: complete ? latest : cursor };
  }

  async function triage(c: GmailConnectionRow, token: string, ids: readonly string[]) {
    const labels = await labelIds(token);
    const model = deps.model?.(c.userId) ?? null;
    // T-847: a reply-by day ends at its last second in the person's zone.
    const zone = await asUser(c.userId, 'gmail zone', (tx) => userTimeZone(tx, c.userId));
    let processed = 0;
    for (const id of ids) {
      if (await asUser(c.userId, 'gmail dedupe', (tx) => hasEmailEvent(tx, c.userId, id))) continue;
      const msg = await deps.gmail.getMessage(token, id);
      if (!msg.labelIds.includes('INBOX')) continue;
      // Content exists only inside this block: classification returns enums and numbers.
      const email = toEmailMessage(msg);
      const cls = await classifyMessage(email, { model });
      // Link and reply-by date are read here, while the text is in memory; only they are stored.
      const interview =
        cls.category === 'interview_scheduling'
          ? interviewFacts(email.text, cls.authenticated, now(), zone)
          : null;
      // T-728 email outcomes: the display name and subject are read in memory only, never stored.
      // T-847: the calendar part of an invitation, read here and dropped; only its fields are stored.
      const calendar = calendarText(msg);
      const invitation =
        calendar === null
          ? null
          : parseInvitation(calendar, { selfEmails: [c.email], trustLinks: cls.authenticated });
      const outcomeHeaders = { fromName: displayNameOf(email.from), subject: email.subject };
      const labelName = CATEGORY_LABELS[cls.category];
      const live = c.mode === 'active';
      let change = NO_CHANGE;
      if (live && cls.action !== 'none' && labelName !== null) {
        const labelId = await ensureLabel(token, labels, labelName);
        change = planLabelChange(cls.category, cls.action, labelId, msg.labelIds);
        if (change.add.length > 0 || change.remove.length > 0)
          await deps.gmail.modifyLabels(token, id, change);
      }
      const recorded = live ? change.action : cls.action;
      const receivedMs = msg.internalDate === undefined ? null : Number(msg.internalDate);
      await asUser(c.userId, 'gmail triage record', async (tx) => {
        const eventId = await insertEmailEvent(tx, {
          userId: c.userId,
          gmailMessageId: msg.id,
          gmailThreadId: msg.threadId,
          senderDomain: cls.senderDomain === '' ? null : cls.senderDomain,
          category: cls.category,
          confidence: cls.confidence,
          method: cls.method === 'none' ? null : cls.method,
          actionTaken: recorded,
          dryRun: !live,
          receivedAt: receivedMs === null ? null : new Date(receivedMs),
        });
        // Only on a new insert (design E4): a replayed message is never matched twice.
        const match =
          eventId === null
            ? null
            : matchOutcome(cls, outcomeHeaders, await listOutcomeCandidates(tx, c.userId));
        if (eventId !== null && match?.kind === 'transition') {
          const outcome = await recordEmailOutcome(tx, {
            userId: c.userId,
            emailEventId: eventId,
            applicationId: match.applicationId,
            event: match.event,
            live,
            trace: currentOrigin(),
          });
          deps.logger?.info('gmail email outcome', { userId: c.userId, outcome });
        }
        // T-847 AC 3: an invitation for a calendar event the person already has updates that item;
        // it never adds a second one. Only then is a new item made, from the interview request.
        let itemId =
          invitation === null
            ? null
            : ((await findInvitationItem(tx, c.userId, invitation.uid))?.itemId ?? null);
        if (eventId !== null && interview !== null && itemId === null)
          itemId = await insertInterviewItem(tx, {
            userId: c.userId,
            emailEventId: eventId,
            applicationId: match?.kind === 'transition' ? match.applicationId : null,
            ...interview,
            kind: suggestKind(email.subject, email.text),
            trace: currentOrigin(),
          });
        if (invitation !== null && itemId !== null)
          await recordInvitation(tx, c.userId, itemId, {
            ...invitation,
            authenticated: cls.authenticated,
          });
        if (eventId !== null && live && change.action !== 'none')
          await insertUndoEntry(tx, {
            userId: c.userId,
            emailEventId: eventId,
            action: change.action,
            labelsBefore: msg.labelIds,
            labelsAfter: applyChange(msg.labelIds, change),
            expiresAt: new Date(now().getTime() + UNDO_DAYS * 86_400_000),
          });
      });
      processed += 1;
    }
    return processed;
  }

  async function renewWatchIfDue(c: GmailConnectionRow, token: string): Promise<void> {
    if (c.watchExpiresAt !== null && c.watchExpiresAt.getTime() - now().getTime() > WATCH_RENEW_MS)
      return;
    const w = await deps.gmail.watch(token, deps.topicName);
    await asUser(c.userId, 'gmail watch renew', (tx) =>
      updateGmailConnection(tx, c.userId, { watchExpiresAt: new Date(Number(w.expiration)) }),
    );
  }

  async function sync(userId: string, hint: string | null): Promise<SyncResult> {
    return withSpan('gmail.sync', async () => {
      const c = await asUser(userId, 'gmail sync', (tx) => getGmailConnection(tx, userId));
      if (c === null || c.status !== 'active' || c.historyCursor === null)
        return { outcome: 'skipped', processed: 0 } as const;
      const token = await accessToken(c);
      if (token === null) return { outcome: 'revoked', processed: 0 } as const;
      await renewWatchIfDue(c, token);
      if (hint !== null && !bigger(hint, c.historyCursor))
        return { outcome: 'skipped', processed: 0 } as const;

      let found: { ids: string[]; next: string };
      try {
        found = await newMessages(token, c.historyCursor);
      } catch (err) {
        if (!(err instanceof HistoryGoneError)) throw err;
        // The cursor is older than Gmail keeps (about a week). Restart from now; older mail is
        // left untouched rather than guessed at.
        const profile = await deps.gmail.getProfile(token);
        await asUser(userId, 'gmail history reset', (tx) =>
          updateGmailConnection(tx, userId, {
            historyCursor: profile.historyId,
            lastSyncAt: now(),
          }),
        );
        deps.logger?.warn('gmail history expired; cursor reset', { userId });
        return { outcome: 'history_reset', processed: 0 } as const;
      }
      const processed = await triage(c, token, found.ids);
      await asUser(userId, 'gmail sync cursor', (tx) =>
        updateGmailConnection(tx, userId, { historyCursor: found.next, lastSyncAt: now() }),
      );
      deps.logger?.info('gmail sync done', { userId, count: processed });
      return { outcome: 'synced', processed } as const;
    });
  }

  return {
    sync,

    /** Restores the labels of one applied action (within 30 days). Idempotent. */
    async undo(userId: string, emailEventId: string): Promise<'undone' | 'skipped'> {
      const [c, t] = await asUser(
        userId,
        'gmail undo',
        async (tx) =>
          [
            await getGmailConnection(tx, userId),
            await getUndoTarget(tx, userId, emailEventId),
          ] as const,
      );
      if (c === null || c.status !== 'active' || t === null || t.undoneAt !== null)
        return 'skipped';
      if (t.expiresAt.getTime() <= now().getTime()) return 'skipped';
      const token = await accessToken(c);
      if (token === null) return 'skipped';
      const change = undoChange(t.labelsBefore, t.labelsAfter);
      if (change.add.length > 0 || change.remove.length > 0)
        await deps.gmail.modifyLabels(token, t.gmailMessageId, change);
      await asUser(userId, 'gmail undo record', (tx) => markUndone(tx, userId, t.undoId, now()));
      return 'undone';
    },

    /**
     * Revoke and purge (AC 3). A transient Google failure is retried by the outbox up to
     * `maxRevokeAttempts`; after that, or on any permanent failure, data is purged anyway: the
     * stored token is the only copy, so deleting it ends our access even if Google never heard.
     */
    async disconnect(userId: string, attempt = 1, maxRevokeAttempts = 3): Promise<void> {
      const c = await asUser(userId, 'gmail disconnect', (tx) => getGmailConnection(tx, userId));
      if (c === null) return;
      if (c.encRefreshToken !== null) {
        try {
          const refresh = await deps.opener.decrypt(
            refreshTokenRef(userId, c.id),
            c.encRefreshToken,
          );
          try {
            const access = (await deps.oauth.refresh(refresh)).access_token;
            await deps.gmail.stop(access);
          } catch (err) {
            if (!(err instanceof GrantRevokedError)) throw err;
          }
          await deps.oauth.revoke(refresh);
        } catch (err) {
          const transient = !(err instanceof GoogleHttpError) || err.status >= 500;
          if (transient && attempt < maxRevokeAttempts) throw err;
          deps.logger?.warn('gmail revoke failed; purging anyway', {
            userId,
            ...(err instanceof GoogleHttpError ? { statusCode: err.status } : {}),
          });
        }
      }
      await asUser(userId, 'gmail purge', (tx) => deleteGmailData(tx, userId));
      deps.logger?.info('gmail disconnected and purged', { userId });
    },

    /** Polling fallback and watch renewal: syncs mailboxes with no recent sync. */
    async pollDue(limit = 50): Promise<number> {
      const due = await deps.data.withSystemTx(
        { scope: 'gmail_scheduler', reason: 'gmail poll', trace: currentOrigin() },
        (tx) => gmailDueSyncs(tx, POLL_STALE_SECONDS, limit),
      );
      let n = 0;
      for (const userId of due) {
        try {
          await sync(userId, null);
          n += 1;
        } catch (err) {
          deps.logger?.error('gmail poll sync failed', { userId, err });
        }
      }
      return n;
    },
  };
}

export type GmailWorker = ReturnType<typeof createGmailWorker>;
