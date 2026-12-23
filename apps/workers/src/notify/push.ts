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
import { pushSubscriptions, type DataAccess } from '@autopilot/db';
import { currentTraceId } from '@autopilot/observability';
import { and, asc, eq } from 'drizzle-orm';
import { sendNotification, WebPushError } from 'web-push';
import type { PushResult, PushSender, PushTarget } from './senders.js';

export interface VapidConfig {
  /** `mailto:` or https contact the push services can reach. */
  readonly subject: string;
  readonly publicKey: string;
  readonly privateKey: string;
}

/** One request to a push service; replaceable in tests so CI never reaches a provider. */
export type PushTransport = (
  target: PushTarget,
  payload: string,
  options: {
    readonly ttlSeconds: number;
    readonly urgency: 'high' | 'normal';
    readonly timeoutMs: number;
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
    traceId: currentTraceId() ?? 'notify',
  }) as const;

export interface PushTargetLoaderOptions {
  readonly data: DataAccess;
  readonly kms: KeyManagementService;
  readonly notifyKeyId: string;
  /** Called with the count of subscriptions skipped because their secret did not open. */
  readonly onSkipped?: (count: number) => void;
}

export function createPushTargetLoader(
  opts: PushTargetLoaderOptions,
): (userId: string) => Promise<readonly PushTarget[]> {
  return async (userId) => {
    const rows = await opts.data.withSystemTx(request(userId, 'load push targets'), (tx) =>
      tx
        .select({
          id: pushSubscriptions.id,
          endpoint: pushSubscriptions.endpoint,
          p256dh: pushSubscriptions.p256dh,
          sealed: pushSubscriptions.encAuthSecret,
        })
        .from(pushSubscriptions)
        .where(eq(pushSubscriptions.userId, userId))
        .orderBy(asc(pushSubscriptions.createdAt), asc(pushSubscriptions.id)),
    );
    const targets: PushTarget[] = [];
    let skipped = 0;
    for (const r of rows) {
      if (r.endpoint === null || r.p256dh === null || r.sealed === null) {
        skipped += 1;
        continue;
      }
      // An endpoint that is no longer allowed is handed on as is: the sender answers `gone` and the
      // row is deleted, without spending a KMS call on it.
      if (parsePushEndpoint(r.endpoint) === null) {
        targets.push({
          subscriptionId: r.id,
          endpoint: r.endpoint,
          p256dh: r.p256dh,
          authSecret: '',
        });
        continue;
      }
      try {
        const secret = await opts.kms.decrypt(opts.notifyKeyId, new Uint8Array(r.sealed), {
          user_id: userId,
          subscription_id: r.id,
          purpose: 'push',
        });
        targets.push({
          subscriptionId: r.id,
          endpoint: r.endpoint,
          p256dh: r.p256dh,
          authSecret: Buffer.from(secret).toString('base64url'),
        });
      } catch {
        skipped += 1;
      }
    }
    if (skipped > 0) opts.onSkipped?.(skipped);
    return targets;
  };
}

/** Deletes a subscription the push service reported gone (or whose endpoint is no longer allowed). */
export function createPushGone(
  data: DataAccess,
): (userId: string, target: PushTarget) => Promise<void> {
  return async (userId, target) => {
    if (target.subscriptionId === undefined) return;
    const id = target.subscriptionId;
    await data.withSystemTx(request(userId, 'delete gone push subscription'), async (tx) => {
      await tx
        .delete(pushSubscriptions)
        .where(and(eq(pushSubscriptions.id, id), eq(pushSubscriptions.userId, userId)));
    });
  };
}
