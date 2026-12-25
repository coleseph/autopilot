/**
 * The API side of the Gmail integration (T-504): consent, status, dry-run switch, activity log,
 * undo and disconnect requests, and Pub/Sub push intake.
 *
 * This side can encrypt a refresh token but never decrypt one (TM-INB-01: only the inbox worker
 * holds decrypt on the credentials key). Anything that needs a live Gmail token after consent
 * (sync, undo, revoke) is an outbox message for the worker.
 */
import { createHash, randomBytes } from 'node:crypto';
import { AppError } from '@autopilot/contracts';
import type { Ciphertext, FieldRef } from '@autopilot/crypto';
import { uuidv7 } from '@autopilot/crypto';
import {
  enqueueOutbox,
  getGmailConnection,
  getUndoTarget,
  gmailConnectionCount,
  gmailMailboxOwner,
  insertGmailConnection,
  listEmailActivity,
  lockGmailConnects,
  undoEmailOutcome,
  updateGmailConnection,
  type DataAccess,
  type EmailActivityRow,
  type GmailMode,
} from '@autopilot/db';
import { currentOrigin, writeAudit, type Logger } from '@autopilot/observability';
import * as z from 'zod/v4';
import { createMobileConnect, type MobileFlowStore } from './mobile-connect.js';
import { verifyPush, PushRejected, type JwksSource, type PushConfig } from './push.js';
import {
  GMAIL_MODIFY_SCOPE,
  UNVERIFIED_USER_CAP,
  type GmailApi,
  type GoogleOAuth,
} from './types.js';

/** One-time OAuth state, kept server side for ten minutes. */
export interface OAuthStateStore {
  put(key: string, value: string, ttlSeconds: number): Promise<void>;
  /** Returns the value and deletes it (single use). */
  take(key: string): Promise<string | null>;
}

/** Encrypt-only view of CredentialCipher: the API never decrypts Gmail credentials. */
export interface CredentialSealer {
  encrypt(ref: FieldRef, secret: string): Promise<Ciphertext>;
}

export interface GmailConnectDeps {
  readonly data: DataAccess;
  readonly oauth: GoogleOAuth;
  readonly gmail: Pick<GmailApi, 'getProfile'>;
  readonly sealer: CredentialSealer;
  readonly states: OAuthStateStore;
  readonly push: PushConfig;
  readonly jwks: JwksSource;
  /** The phone's connect flow (T-926); without it the mobile routes answer 503. */
  readonly mobile?: { readonly store: MobileFlowStore; readonly appOrigin: string };
  /** Unverified-app cap; defaults to 100 (D-04). */
  readonly userCap?: number;
  readonly now?: () => Date;
  readonly logger?: Logger;
}

export interface GmailStatusView {
  readonly connected: boolean;
  readonly status: 'not_connected' | 'active' | 'revoked' | 'disconnecting' | 'error';
  readonly mode: GmailMode | null;
  readonly connectedAt: string | null;
  readonly lastSyncAt: string | null;
}

const STATE_TTL_S = 600;
const StoredState = z.object({
  userId: z.uuid(),
  verifier: z.string().min(43).max(128),
  /** Set only on a phone's flow (T-926): the web completion refuses it. */
  client: z.literal('mobile').optional(),
});
const b64url = (b: Buffer) => b.toString('base64url');

export function refreshTokenRef(userId: string, connectionId: string): FieldRef {
  return { userId, table: 'gmail_connections', column: 'enc_refresh_token', rowId: connectionId };
}

export type UndoApplicationOutcome = 'reverted' | 'kept' | 'none';

export function createGmailConnectService(deps: GmailConnectDeps) {
  const now = deps.now ?? (() => new Date());
  const cap = deps.userCap ?? UNVERIFIED_USER_CAP;
  const stateKey = (s: string) => `gmail-oauth:${s}`;

  async function revokeQuietly(token: string): Promise<void> {
    try {
      await deps.oauth.revoke(token);
    } catch {
      deps.logger?.warn('gmail revoke after refused connect failed', { outcome: 'revoke_failed' });
    }
  }

  async function status(userId: string): Promise<GmailStatusView> {
    const c = await deps.data.withUserTx(userId, (tx) => getGmailConnection(tx, userId));
    if (c === null)
      return {
        connected: false,
        status: 'not_connected',
        mode: null,
        connectedAt: null,
        lastSyncAt: null,
      };
    return {
      connected: c.status === 'active',
      status: c.status,
      mode: c.mode,
      connectedAt: c.createdAt.toISOString(),
      lastSyncAt: c.lastSyncAt?.toISOString() ?? null,
    };
  }

  /**
   * The checks and storage both clients share, once a code and its PKCE verifier are in hand:
   * scope, mailbox owner (AB-06), one connection per account, the unverified-app cap, seal, insert.
   */
  async function finish(userId: string, code: string, verifier: string): Promise<GmailStatusView> {
    const tokens = await deps.oauth.exchangeCode(code, verifier);
    const scopes = tokens.scope.split(' ').filter((s) => s !== '');
    const refresh = tokens.refresh_token;
    if (!scopes.includes(GMAIL_MODIFY_SCOPE) || refresh === undefined) {
      await revokeQuietly(refresh ?? tokens.access_token);
      throw new AppError(
        'invalid_request',
        'Autopilot needs permission to label your Gmail. Allow it and try again.',
      );
    }
    const profile = await deps.gmail.getProfile(tokens.access_token);
    const connectionId = uuidv7();
    const enc = await deps.sealer.encrypt(refreshTokenRef(userId, connectionId), refresh);

    const outcome = await deps.data.withUserTx(userId, async (tx) => {
      await lockGmailConnects(tx);
      const owner = await gmailMailboxOwner(tx, profile.emailAddress);
      if (owner !== null && owner !== userId) return 'mailbox_taken' as const;
      if ((await getGmailConnection(tx, userId)) !== null) return 'already_connected' as const;
      if ((await gmailConnectionCount(tx)) >= cap) return 'cap_reached' as const;
      await insertGmailConnection(tx, {
        id: connectionId,
        userId,
        email: profile.emailAddress,
        encRefreshToken: enc,
        scopes,
        historyCursor: profile.historyId,
      });
      await writeAudit(
        tx,
        {
          userId,
          actor: `user:${userId}`,
          action: 'gmail.connect',
          target: { type: 'integration', id: connectionId },
          reason: 'consent_given',
        },
        deps.logger,
      );
      // First sync: starts the Pub/Sub watch and moves the cursor forward. Nothing older than
      // the moment of consent is read.
      await enqueueOutbox(tx, {
        userId,
        topic: 'gmail.sync',
        payload: { userId, historyId: profile.historyId },
        trace: currentOrigin(),
        idempotencyKey: `gmail-sync:${connectionId}:connect`,
      });
      return 'connected' as const;
    });

    if (outcome !== 'connected') {
      await revokeQuietly(refresh);
      deps.logger?.info('gmail connect refused', { userId, outcome });
      throw new AppError(
        'conflict',
        outcome === 'cap_reached'
          ? 'Gmail triage is full during the beta. We will email you when a place opens.'
          : outcome === 'already_connected'
            ? 'A Gmail account is already connected. Disconnect it first.'
            : 'This Gmail account cannot be connected to your Autopilot account.',
      );
    }
    return status(userId);
  }

  const mobile =
    deps.mobile === undefined
      ? undefined
      : createMobileConnect(
          {
            data: deps.data,
            oauth: deps.oauth,
            store: deps.mobile.store,
            appOrigin: deps.mobile.appOrigin,
            logger: deps.logger,
          },
          finish,
          status,
        );
  const needMobile = () => {
    if (mobile === undefined) throw new AppError('unavailable', 'Gmail is not configured');
    return mobile;
  };

  return {
    status,
    startMobileConnect: (userId: string, pairingId: string, clientChallenge: string) =>
      needMobile().startMobileConnect(userId, pairingId, clientChallenge),
    beginFlow: (ticket: string) => needMobile().beginFlow(ticket),
    stashCallback: (
      input: Parameters<ReturnType<typeof createMobileConnect>['stashCallback']>[0],
    ) => needMobile().stashCallback(input),
    completeMobileConnect: (
      userId: string,
      pairingId: string,
      input: { state: string; clientVerifier: string },
    ) => needMobile().completeMobileConnect(userId, pairingId, input),
    cancelMobileConnect: (userId: string, pairingId: string, state: string) =>
      needMobile().cancelMobileConnect(userId, pairingId, state),

    /** Starts consent: returns Google's URL (gmail.modify only, PKCE S256, single-use state). */
    async startConnect(userId: string): Promise<{ url: string }> {
      const state = b64url(randomBytes(24));
      const verifier = b64url(randomBytes(48));
      const challenge = b64url(createHash('sha256').update(verifier).digest());
      await deps.states.put(stateKey(state), JSON.stringify({ userId, verifier }), STATE_TTL_S);
      return { url: deps.oauth.authorizationUrl({ state, codeChallenge: challenge }) };
    },

    /**
     * Finishes consent. Refuses (and revokes the fresh grant) when the scope is missing, the
     * mailbox is connected to another account (AB-06), this account already has one, or the
     * unverified-app cap is reached (AC 4).
     */
    async completeConnect(
      userId: string,
      input: { code: string; state: string },
    ): Promise<GmailStatusView> {
      const raw = await deps.states.take(stateKey(input.state));
      const stored = raw === null ? null : StoredState.safeParse(JSON.parse(raw) as unknown);
      if (stored === null || !stored.success || stored.data.userId !== userId)
        throw new AppError('forbidden', 'The Gmail sign-in link expired. Start again.');

      if (stored.data.client !== undefined)
        throw new AppError('forbidden', 'The Gmail sign-in link expired. Start again.');
      return finish(userId, input.code, stored.data.verifier);
    },

    /** Dry run (default) records what would happen; active applies labels. */
    async setMode(userId: string, mode: GmailMode): Promise<GmailStatusView> {
      await deps.data.withUserTx(userId, async (tx) => {
        const c = await getGmailConnection(tx, userId);
        if (c === null || c.status !== 'active')
          throw new AppError('not_found', 'No Gmail account is connected.');
        await updateGmailConnection(tx, userId, { mode });
      });
      return status(userId);
    },

    async activity(userId: string, limit = 50): Promise<EmailActivityRow[]> {
      return deps.data.withUserTx(userId, (tx) => listEmailActivity(tx, userId, limit));
    },

    /**
     * Queues an undo for one applied action within 30 days. Says what happened to the application
     * the email moved (T-728): `reverted`, `kept` (it has moved since, so only the labels go
     * back), or `none` (the email moved no application).
     */
    async requestUndo(userId: string, emailEventId: string): Promise<UndoApplicationOutcome> {
      return deps.data.withUserTx(userId, async (tx) => {
        // T-728: the application move an email made is undone here, in the user's own transaction.
        const moved = await undoEmailOutcome(tx, {
          userId,
          emailEventId,
          trace: currentOrigin(),
        });
        const application: UndoApplicationOutcome =
          moved === 'undone' ? 'reverted' : moved === 'refused' ? 'kept' : 'none';
        const t = await getUndoTarget(tx, userId, emailEventId);
        if (t === null) {
          if (moved === 'undone') return application;
          if (moved === 'refused')
            throw new AppError(
              'conflict',
              'The application has changed since; change it from its page.',
            );
          throw new AppError('not_found', 'Nothing to undo for that message.');
        }
        if (t.undoneAt !== null) return application;
        if (t.expiresAt.getTime() <= now().getTime())
          throw new AppError('conflict', 'This action is older than 30 days and cannot be undone.');
        await enqueueOutbox(tx, {
          userId,
          topic: 'gmail.undo',
          payload: { userId, emailEventId },
          trace: currentOrigin(),
          idempotencyKey: `gmail-undo:${t.undoId}`,
        });
        return application;
      });
    },

    /**
     * Stops all processing at once and queues revoke-and-purge for the worker (AC 3). The audit
     * row commits with the request.
     */
    async disconnect(userId: string): Promise<void> {
      await deps.data.withUserTx(userId, async (tx) => {
        const c = await getGmailConnection(tx, userId);
        if (c === null) return;
        if (c.status !== 'disconnecting')
          await updateGmailConnection(tx, userId, { status: 'disconnecting', revokedAt: now() });
        await enqueueOutbox(tx, {
          userId,
          topic: 'gmail.disconnect',
          payload: { userId },
          trace: currentOrigin(),
          idempotencyKey: `gmail-disconnect:${c.id}`,
        });
        await writeAudit(
          tx,
          {
            userId,
            actor: `user:${userId}`,
            action: 'gmail.disconnect',
            target: { type: 'integration', id: c.id },
            reason: 'consent_withdrawn',
          },
          deps.logger,
        );
      });
    },

    /**
     * Pub/Sub push intake (S1, TM-INB-06). Returns normally for anything that should be acked
     * (including unknown mailboxes, so a forged address learns nothing); throws PushRejected when
     * the token or envelope fails verification.
     */
    async handlePush(authorization: string | undefined, body: unknown): Promise<void> {
      let n: Awaited<ReturnType<typeof verifyPush>>;
      try {
        n = await verifyPush(
          authorization,
          body,
          deps.push,
          deps.jwks,
          Math.floor(now().getTime() / 1000),
        );
      } catch (err) {
        if (!(err instanceof PushRejected)) throw err;
        deps.logger?.warn('gmail push rejected', { outcome: err.reason });
        throw new AppError('unauthenticated', 'Authentication required');
      }
      const owner = await deps.data.withSystemTx(
        { scope: 'gmail_mailbox_lookup', reason: 'gmail push', trace: currentOrigin() },
        (tx) => gmailMailboxOwner(tx, n.emailAddress),
      );
      if (owner === null) {
        deps.logger?.info('gmail push for unknown mailbox', { outcome: 'ignored' });
        return;
      }
      await deps.data.withSystemTx(
        { scope: 'gmail_sync', userId: owner, reason: 'gmail push', trace: currentOrigin() },
        async (tx) => {
          const c = await getGmailConnection(tx, owner);
          if (c === null || c.status !== 'active') return;
          await updateGmailConnection(tx, owner, { lastPushAt: now() });
          await enqueueOutbox(tx, {
            userId: owner,
            topic: 'gmail.sync',
            payload: { userId: owner, historyId: n.historyId },
            trace: currentOrigin(),
            idempotencyKey: `gmail-sync:${c.id}:${n.historyId}`,
          });
        },
      );
    },
  };
}

export type GmailConnectService = ReturnType<typeof createGmailConnectService>;
