/**
 * SES bounce and complaint events (T-717 section 6). The configuration set publishes to SNS, which
 * feeds a KMS-encrypted SQS queue. A loop long-polls it, parses every event with zod and acts only
 * on a permanent bounce, a complaint, or a transient bounce (which only counts). The address is
 * hashed on arrival and never stored, logged or audited; the queue message is deleted after the
 * database commit.
 */
import { recordSoftBounce, suppressEmail, type DataAccess } from '@autopilot/db';
import { currentTraceId } from '@autopilot/observability';
import { z } from 'zod';
import { addressHashes, currentKey, messageIdHash, type NotifyKey } from './hash.js';

const Recipient = z.object({ emailAddress: z.string().min(3).max(320) });

const Bounce = z.object({
  eventType: z.literal('Bounce'),
  mail: z.object({ messageId: z.string().min(1).max(200) }),
  bounce: z.object({
    bounceType: z.enum(['Permanent', 'Transient', 'Undetermined']),
    bouncedRecipients: z.array(Recipient).min(1).max(50),
  }),
});
const Complaint = z.object({
  eventType: z.literal('Complaint'),
  mail: z.object({ messageId: z.string().min(1).max(200) }),
  complaint: z.object({ complainedRecipients: z.array(Recipient).min(1).max(50) }),
});
/** Anything else SES publishes (Delivery, Reject, DeliveryDelay, Send): parsed only to ignore it. */
const Other = z.object({ eventType: z.string().min(1).max(40) });

export const SesEvent = z.union([Bounce, Complaint, Other]);

/** An SNS envelope around the event, as delivered through SQS; raw delivery sends the event bare. */
const Envelope = z.object({ Message: z.string().max(256_000) });

export type EventOutcome =
  'hard_bounce' | 'complaint' | 'soft_bounce' | 'soft_bounce_suppressed' | 'ignored';

export function parseSesEvent(body: string): z.infer<typeof SesEvent> {
  const outer: unknown = JSON.parse(body);
  const wrapped = Envelope.safeParse(outer);
  const inner: unknown = wrapped.success ? JSON.parse(wrapped.data.Message) : outer;
  return SesEvent.parse(inner);
}

export interface EventDeps {
  readonly data: DataAccess;
  readonly keys: readonly NotifyKey[];
  /** Metric hook; counts only, never an address. */
  readonly onMetric?: (name: string) => void;
}

/** Applies one parsed event. Returns what it did, per recipient. */
export async function handleSesEvent(
  deps: EventDeps,
  event: z.infer<typeof SesEvent>,
): Promise<EventOutcome[]> {
  const key = currentKey(deps.keys);
  const request = {
    scope: 'notification_suppress' as const,
    reason: 'ses event',
    traceId: currentTraceId() ?? 'notify-events',
  };
  if ('bounce' in event) {
    const permanent = event.bounce.bounceType === 'Permanent';
    const source = messageIdHash(key, event.mail.messageId);
    return deps.data.withSystemTx(request, async (tx) => {
      const out: EventOutcome[] = [];
      for (const r of event.bounce.bouncedRecipients) {
        const hash = addressHashes([key], r.emailAddress)[0]?.hash;
        if (hash === undefined) continue;
        if (permanent) {
          await suppressEmail(tx, hash, 'hard_bounce', source, key.version);
          out.push('hard_bounce');
        } else {
          deps.onMetric?.('notify.email.soft_bounce');
          const suppressed = await recordSoftBounce(tx, hash, source, key.version);
          out.push(suppressed ? 'soft_bounce_suppressed' : 'soft_bounce');
        }
      }
      return out;
    });
  }
  if ('complaint' in event) {
    const source = messageIdHash(key, event.mail.messageId);
    return deps.data.withSystemTx(request, async (tx) => {
      const out: EventOutcome[] = [];
      for (const r of event.complaint.complainedRecipients) {
        const hash = addressHashes([key], r.emailAddress)[0]?.hash;
        if (hash === undefined) continue;
        await suppressEmail(tx, hash, 'complaint', source, key.version);
        out.push('complaint');
      }
      return out;
    });
  }
  return ['ignored'];
}

/** The slice of an SQS client the loop needs. */
export interface QueueLike {
  receive(): Promise<readonly { readonly id: string; readonly body: string }[]>;
  delete(id: string): Promise<void>;
}

/**
 * One poll: handle each message, delete it only after its database commit. A message that cannot
 * be parsed or applied is left for SQS to redeliver; after the redrive count it lands on the DLQ,
 * which has an alarm. Returns how many were deleted.
 */
export async function pollEventsOnce(deps: EventDeps, queue: QueueLike): Promise<number> {
  let done = 0;
  for (const message of await queue.receive()) {
    try {
      await handleSesEvent(deps, parseSesEvent(message.body));
      await queue.delete(message.id);
      done += 1;
    } catch {
      deps.onMetric?.('notify.events.failed');
    }
  }
  return done;
}
