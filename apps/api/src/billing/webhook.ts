/**
 * Stripe webhook intake (T-508 section 4, AC 1, TM-BIL-01). Verify the signature over the raw
 * bytes, read only ids from the event, store it once, and queue a sync for its user. The payload is
 * never used as state: the sync re-fetches the customer from Stripe, so a replayed or reordered
 * event cannot grant anything.
 */
import { createHash } from 'node:crypto';
import {
  eventCustomerId,
  StripeEventEnvelope,
  SYNC_EVENT_TYPES,
  verifySignature,
} from '@autopilot/billing';
import { currentOrigin } from '@autopilot/observability';
import { AppError } from '@autopilot/contracts';
import {
  enqueueOutbox,
  lookupBillingCustomer,
  recordStripeEvent,
  type DataAccess,
  type StripeEventRecord,
} from '@autopilot/db';
import type { Logger } from '../deps';

export type WebhookOutcome = 'queued' | 'stored' | 'replay' | 'ignored_mode';

export interface StripeWebhookOptions {
  readonly data: Pick<DataAccess, 'withSystemTx'>;
  /** Current and next endpoint secrets (two during a rotation). */
  readonly secrets: readonly string[];
  /** Live events are accepted only in prod; test-mode events only elsewhere. */
  readonly livemode: boolean;
  readonly logger: Logger;
  readonly now?: () => Date;
}

export function createStripeWebhook(opts: StripeWebhookOptions) {
  const now = () => opts.now?.() ?? new Date();

  return async function receive(
    rawBody: Buffer | undefined,
    signature: string | undefined,
  ): Promise<WebhookOutcome> {
    const body = rawBody ?? Buffer.alloc(0);
    const verified = verifySignature(
      body,
      signature,
      opts.secrets,
      Math.floor(now().getTime() / 1000),
    );
    if (!verified.ok) {
      opts.logger.info(
        { event: 'billing.webhook_rejected', reason: verified.reason },
        'stripe webhook rejected',
      );
      throw new AppError('invalid_request', 'Invalid signature');
    }
    let json: unknown;
    try {
      json = JSON.parse(body.toString('utf8'));
    } catch {
      throw new AppError('invalid_request', 'Invalid event');
    }
    const parsed = StripeEventEnvelope.safeParse(json);
    if (!parsed.success) {
      opts.logger.info(
        { event: 'billing.webhook_rejected', reason: 'envelope' },
        'stripe webhook rejected',
      );
      throw new AppError('invalid_request', 'Invalid event');
    }
    const e = parsed.data;
    if (e.livemode !== opts.livemode) {
      // Answered 200 so Stripe stops retrying an endpoint that is wired to the wrong mode.
      opts.logger.error(
        { event: 'billing.webhook_wrong_mode', eventId: e.id },
        'stripe event mode mismatch',
      );
      return 'ignored_mode';
    }
    const customerId = eventCustomerId(e);
    const record: StripeEventRecord = {
      stripeEventId: e.id,
      type: e.type,
      payloadSha256: createHash('sha256').update(body).digest('hex'),
      stripeCreated: new Date(e.created * 1000),
      customerId,
    };
    const userId =
      customerId === null
        ? null
        : await opts.data.withSystemTx(
            {
              scope: 'billing_customer_lookup',
              reason: 'route a Stripe webhook',
              trace: currentOrigin(),
            },
            (tx) => lookupBillingCustomer(tx, customerId),
          );
    if (userId === null || !SYNC_EVENT_TYPES.has(e.type)) {
      const fresh = await opts.data.withSystemTx(
        {
          scope: 'billing_customer_lookup',
          reason: 'store a Stripe webhook',
          trace: currentOrigin(),
        },
        (tx) => recordStripeEvent(tx, record),
      );
      if (fresh && userId === null && customerId !== null)
        opts.logger.info(
          { event: 'billing.webhook_unknown_customer', eventId: e.id },
          'stripe customer not linked',
        );
      return fresh ? 'stored' : 'replay';
    }
    // Store and queue together for the user. The outbox key is the event id: a replay is a no-op,
    // and every later event queues its own sync (never collapsed into one that already ran).
    return opts.data.withSystemTx(
      { scope: 'billing_sync', userId, reason: 'queue a billing sync', trace: currentOrigin() },
      async (tx) => {
        const fresh = await recordStripeEvent(tx, record);
        await enqueueOutbox(tx, {
          userId,
          topic: 'billing.sync',
          payload: { userId, stripeEventId: e.id },
          trace: currentOrigin(),
          idempotencyKey: `stripe:${e.id}`,
        });
        return fresh ? 'queued' : 'replay';
      },
    );
  };
}

export type StripeWebhookReceiver = ReturnType<typeof createStripeWebhook>;
