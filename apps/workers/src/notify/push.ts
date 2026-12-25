/**
 * Web push delivery (T-717 part 3, docs/design/T-717.md sections 4 and 13).
 *
 * - `createWebPushSender`: VAPID plus RFC 8291 encryption through the pinned `web-push` package.
 *   Every send checks the endpoint against the allow-list first (so a stored endpoint that is no
 *   longer allowed is dropped, never POSTed to), follows no redirects (the library does not), and
 *   times out quickly. 404 and 410 answer `gone`; 413 answers `rejected`; 429, 5xx and network
 *   errors throw, so the outbox retries and the claim is released.
 * - `createPushTargetLoader`: reads the user's subscriptions and opens each auth secret with
 *   `kms:Decrypt` on the notify key, under the context it was sealed with. The key is never the
 *   user's data key, so the workers role keeps no data-key grant (ADR-0026). A secret that does
 *   not open is skipped, not fatal for the other devices.
 * - Endpoints are S2: nothing here logs one, and errors carry the host only.
 */
import { parsePushEndpoint } from '@autopilot/contracts';
import type { KeyManagementService } from '@autopilot/crypto';
import { anySwitchOn, pushSubscriptions, type DataAccess } from '@autopilot/db';
import { and, asc, eq, sql } from 'drizzle-orm';
import { sendNotification, WebPushError } from 'web-push';
import type { PushResult, PushSender, PushTarget, WebPushTarget } from './senders.js';

import { currentOrigin, writeAudit } from '@autopilot/observability';
export interface VapidConfig {
  /** `mailto:` or https contact the push services can reach. */
  readonly subject: string;
  readonly publicKey: string;
  readonly privateKey: string;
}

/** One request to a push service; replaceable in tests so CI never reaches a provider. */
export type PushTransport = (
  target: WebPushTarget,
  payload: string,
  options: {
    readonly ttlSeconds: number;
    readonly urgency: 'high' | 'normal';
    readonly timeoutMs: number;
    /** The `Topic` header: a newer message with the same topic replaces one the device still holds. */
    readonly topic?: string;
  },
) => Promise<void>;

export const PUSH_TIMEOUT_MS = 5000;
export const PUSH_TTL_SECONDS = 24 * 60 * 60;

/** The real transport. A non-2xx answer rejects with a `WebPushError` carrying the status. */
export function webPushTransport(vapid: VapidConfig): PushTransport {
  return async (target, payload, o) => {
    await sendNotification(
      { endpoint: target.endpoint, keys: { p256dh: target.p256dh, auth: target.authSecret } },
      payload,
      {
        vapidDetails: vapid,
        TTL: o.ttlSeconds,
        urgency: o.urgency,
        timeout: o.timeoutMs,
        contentEncoding: 'aes128gcm',
        ...(o.topic === undefined ? {} : { topic: o.topic }),
      },
    );
  };
}

function statusOf(error: unknown): number | undefined {
  if (error instanceof WebPushError) return error.statusCode;
  const status = (error as { statusCode?: unknown } | null)?.statusCode;
  return typeof status === 'number' ? status : undefined;
}

export function createWebPushSender(transport: PushTransport): PushSender {
  return {
    async send(target, message) {
      if (target.provider !== 'webpush') return 'rejected';
      // Checked on every send: a row stored under an older list, or edited in the database, still
      // cannot turn the worker into a request forger.
      const url = parsePushEndpoint(target.endpoint);
      if (url === null) return 'gone';
      // Minimal notice: the text the tripwire already cleared, and the app link to open.
      const payload = JSON.stringify({
        title: message.title,
        body: message.body,
        link: message.link,
      });
      try {
        await transport(target, payload, {
          ttlSeconds: PUSH_TTL_SECONDS,
          urgency: message.urgency ?? 'normal',
          timeoutMs: PUSH_TIMEOUT_MS,
          // A Topic is at most 32 URL-safe characters: the notification id without its dashes.
          topic: message.idempotencyKey.replaceAll('-', '').slice(0, 32),
        });
        return 'sent' satisfies PushResult;
      } catch (error) {
        const status = statusOf(error);
        if (status === 404 || status === 410) return 'gone';
        if (status === 413) return 'rejected';
        // Never put the endpoint in the message or the cause (a WebPushError carries it, and it is S2):
        // say which service failed, and why.
        throw new Error(
          `push to ${url.hostname} failed${status === undefined ? '' : ` with status ${String(status)}`}`,
          // eslint-disable-next-line preserve-caught-error
          { cause: error instanceof Error ? error.name : undefined },
        );
      }
    },
  };
}

const request = (userId: string, reason: string) =>
  ({
    scope: 'notification_send' as const,
    userId,
    reason,
    trace: currentOrigin(),
  }) as const;

export interface PushTargetLoaderOptions {
  readonly data: DataAccess;
  readonly kms: KeyManagementService;
  readonly notifyKeyId: string;
  /** Called with the count of subscriptions skipped because their secret did not open. */
  readonly onSkipped?: (count: number) => void;
}

type TargetRow = {
  readonly id: string;
  readonly provider: string | null;
  readonly endpoint: string | null;
  readonly p256dh: string | null;
  readonly sealed: Uint8Array | null;
  readonly sealedToken: Uint8Array | null;
  readonly apnsEnv: string | null;
  readonly pairingLive: boolean;
};

/**
 * The user's subscriptions with, for a native one, whether its phone's pairing is live (T-934 D2):
 * the current refresh row is neither used, revoked nor expired, and its family started after the
 * `pairings.not_before` floor that `ops:revoke pairings` sets (that floor sets no `revoked_at`).
 * This stops the next send even if a revoke path missed deleting the row.
 * The columns are written out: drizzle drops the table name from a single-table select, and a bare
 * `pairing_id` would bind to the subquery's own table and match every row.
 */
function readTargetRows(data: DataAccess, userId: string): Promise<readonly TargetRow[]> {
  return data.withSystemTx(request(userId, 'load push targets'), (tx) =>
    tx
      .select({
        id: pushSubscriptions.id,
        provider: pushSubscriptions.provider,
        endpoint: pushSubscriptions.endpoint,
        p256dh: pushSubscriptions.p256dh,
        sealed: pushSubscriptions.encAuthSecret,
        sealedToken: pushSubscriptions.encDeviceToken,
        apnsEnv: pushSubscriptions.apnsEnv,
        pairingLive: sql<boolean>`(push_subscriptions.pairing_id IS NOT NULL AND EXISTS (
          SELECT 1 FROM extension_pairings ep
           WHERE ep.pairing_id = push_subscriptions.pairing_id AND ep.user_id = push_subscriptions.user_id
             AND ep.audience = 'mobile' AND ep.used_at IS NULL AND ep.revoked_at IS NULL
             AND ep.expires_at > now()
             AND COALESCE((SELECT min(f.created_at) FROM extension_pairings f WHERE f.refresh_family_id = ep.refresh_family_id), ep.created_at)
                 >= COALESCE((SELECT (ff.default_value #>> '{}')::timestamptz FROM feature_flags ff
                               WHERE ff.key = 'pairings.not_before'), '-infinity'::timestamptz)))`,
      })
      .from(pushSubscriptions)
      .where(eq(pushSubscriptions.userId, userId))
      .orderBy(asc(pushSubscriptions.createdAt), asc(pushSubscriptions.id)),
  );
}

type Opened = { readonly target: PushTarget | null; readonly skipped: boolean };
const SKIP: Opened = { target: null, skipped: true };
const NONE: Opened = { target: null, skipped: false };

async function openNative(
  r: TargetRow,
  open: (sealed: Uint8Array) => Promise<Uint8Array>,
): Promise<Opened> {
  // A revoked or expired phone is not a target; the row goes when its revoke path ran.
  if (!r.pairingLive) return NONE;
  if (r.sealedToken === null || (r.provider === 'apns' && r.apnsEnv === null)) return SKIP;
  try {
    const token = await open(new Uint8Array(r.sealedToken));
    return {
      skipped: false,
      target: {
        provider: r.provider === 'apns' ? 'apns' : 'fcm',
        subscriptionId: r.id,
        token: Buffer.from(token).toString('utf8'),
        ...(r.provider === 'apns' && r.apnsEnv !== null
          ? { apnsEnv: r.apnsEnv === 'sandbox' ? 'sandbox' : 'production' }
          : {}),
      },
    };
  } catch {
    return SKIP;
  }
}

async function openWeb(
  r: TargetRow,
  open: (sealed: Uint8Array) => Promise<Uint8Array>,
): Promise<Opened> {
  if (r.endpoint === null || r.p256dh === null || r.sealed === null) return SKIP;
  const base = {
    provider: 'webpush' as const,
    subscriptionId: r.id,
    endpoint: r.endpoint,
    p256dh: r.p256dh,
  };
  // An endpoint that is no longer allowed is handed on as is: the sender answers `gone` and the
  // row is deleted, without spending a KMS call on it.
  if (parsePushEndpoint(r.endpoint) === null)
    return { skipped: false, target: { ...base, authSecret: '' } };
  try {
    const secret = await open(new Uint8Array(r.sealed));
    return {
      skipped: false,
      target: { ...base, authSecret: Buffer.from(secret).toString('base64url') },
    };
  } catch {
    return SKIP;
  }
}

export function createPushTargetLoader(
  opts: PushTargetLoaderOptions,
): (userId: string) => Promise<readonly PushTarget[]> {
  return async (userId) => {
    const rows = await readTargetRows(opts.data, userId);
    const targets: PushTarget[] = [];
    let skipped = 0;
    for (const r of rows) {
      const open = (sealed: Uint8Array) =>
        opts.kms.decrypt(opts.notifyKeyId, sealed, {
          user_id: userId,
          subscription_id: r.id,
          purpose: 'push',
        });
      const out =
        r.provider === 'apns' || r.provider === 'fcm'
          ? await openNative(r, open)
          : await openWeb(r, open);
      if (out.target !== null) targets.push(out.target);
      if (out.skipped) skipped += 1;
    }
    if (skipped > 0) opts.onSkipped?.(skipped);
    return targets;
  };
}

/** Deletes a subscription the push service reported gone (or whose endpoint is no longer allowed), and audits it. */
export function createPushGone(
  data: DataAccess,
): (userId: string, target: PushTarget) => Promise<void> {
  return async (userId, target) => {
    if (target.subscriptionId === undefined) return;
    const id = target.subscriptionId;
    await data.withSystemTx(request(userId, 'delete gone push subscription'), async (tx) => {
      const gone = await tx
        .delete(pushSubscriptions)
        .where(and(eq(pushSubscriptions.id, id), eq(pushSubscriptions.userId, userId)))
        .returning({ id: pushSubscriptions.id });
      if (gone.length === 0) return;
      // The id and the provider only: never the token, endpoint or hash.
      await writeAudit(tx, {
        userId,
        actor: 'system:notify',
        action: 'notify.push_gone',
        target: { type: 'push_subscription', id },
        ...(target.provider === 'apns'
          ? { reason: 'push_apns' as const }
          : target.provider === 'fcm'
            ? { reason: 'push_fcm' as const }
            : {}),
      });
    });
  };
}

/**
 * The operator kill switch for native push (`notify.native_push.kill`, T-934): on, or unreadable,
 * means no APNs or FCM send; web push is unaffected. Read fresh before each native send.
 */
export function createNativePushEnabled(
  data: Pick<DataAccess, 'withGlobalReadTx'>,
): () => Promise<boolean> {
  return async () => {
    try {
      return !(await data.withGlobalReadTx((tx) => anySwitchOn(tx, ['notify.native_push.kill'])));
    } catch {
      return false;
    }
  };
}
