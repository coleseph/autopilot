/**
 * Stripe webhook signature check (T-508 section 4, AC 1, TM-BIL-01). No SDK: the algorithm is
 * Stripe's documented one. `Stripe-Signature: t=<unix>,v1=<hex>[,v1=<hex>...]`, where v1 is
 * HMAC-SHA256(endpoint secret, `${t}.${rawBody}`). Two secrets are accepted during a rotation.
 */
import { createHmac, timingSafeEqual } from 'node:crypto';
import { z } from 'zod';

export const SIGNATURE_TOLERANCE_S = 300;
const MAX_SIGNATURES = 5;
const MAX_HEADER_LENGTH = 1024;

export type SignatureFailure =
  | 'missing_header'
  | 'malformed_header'
  | 'no_secret'
  | 'timestamp_out_of_tolerance'
  | 'no_matching_signature';

export type SignatureResult =
  | { readonly ok: true; readonly timestamp: number }
  | { readonly ok: false; readonly reason: SignatureFailure };

function parseHeader(header: string): { t: number; v1: string[] } | null {
  if (header.length > MAX_HEADER_LENGTH) return null;
  let t: number | null = null;
  const v1: string[] = [];
  for (const part of header.split(',')) {
    const eq = part.indexOf('=');
    if (eq <= 0) return null;
    const key = part.slice(0, eq).trim();
    const value = part.slice(eq + 1).trim();
    if (key === 't') {
      if (t !== null || !/^\d{1,12}$/.test(value)) return null;
      t = Number(value);
    } else if (key === 'v1') {
      if (!/^[0-9a-f]{64}$/.test(value)) return null;
      v1.push(value);
    }
    // Other schemes (v0 test signatures) are ignored, as Stripe recommends.
  }
  if (t === null || v1.length === 0 || v1.length > MAX_SIGNATURES) return null;
  return { t, v1 };
}

export function signPayload(secret: string, timestamp: number, rawBody: Buffer): string {
  return createHmac('sha256', secret)
    .update(`${String(timestamp)}.`)
    .update(rawBody)
    .digest('hex');
}

export function verifySignature(
  rawBody: Buffer,
  header: string | undefined,
  secrets: readonly string[],
  nowS: number,
): SignatureResult {
  if (header === undefined || header === '') return { ok: false, reason: 'missing_header' };
  const usable = secrets.filter((s) => s.length > 0);
  if (usable.length === 0) return { ok: false, reason: 'no_secret' };
  const parsed = parseHeader(header);
  if (parsed === null) return { ok: false, reason: 'malformed_header' };
  if (Math.abs(nowS - parsed.t) > SIGNATURE_TOLERANCE_S)
    return { ok: false, reason: 'timestamp_out_of_tolerance' };
  let matched = false;
  for (const secret of usable) {
    const expected = Buffer.from(signPayload(secret, parsed.t, rawBody), 'hex');
    for (const sig of parsed.v1) {
      // Every comparison runs; equal lengths are guaranteed by the header regex.
      if (timingSafeEqual(expected, Buffer.from(sig, 'hex'))) matched = true;
    }
  }
  return matched
    ? { ok: true, timestamp: parsed.t }
    : { ok: false, reason: 'no_matching_signature' };
}

const StripeId = (prefix: string) => z.string().regex(new RegExp(`^${prefix}_[A-Za-z0-9]{1,250}$`));

/**
 * The only fields read from a verified event: ids and routing. Everything else is re-fetched from
 * the Stripe API by the sync (the payload is never trusted for state).
 */
export const StripeEventEnvelope = z.object({
  id: StripeId('evt'),
  type: z.string().regex(/^[a-z0-9_.]{1,100}$/),
  created: z.int().min(0),
  livemode: z.boolean(),
  data: z.object({
    object: z.object({
      id: z.string().max(255).optional(),
      object: z.string().max(100).optional(),
      customer: z
        .union([StripeId('cus'), z.object({ id: StripeId('cus') }).transform((c) => c.id)])
        .nullable()
        .optional(),
    }),
  }),
});
export type StripeEventEnvelope = z.infer<typeof StripeEventEnvelope>;

/** Event types that trigger a sync of the customer's state. Others are stored and ignored. */
export const SYNC_EVENT_TYPES = new Set([
  'checkout.session.completed',
  'customer.subscription.created',
  'customer.subscription.updated',
  'customer.subscription.deleted',
  'customer.subscription.paused',
  'customer.subscription.resumed',
  'invoice.paid',
  'invoice.payment_failed',
  'payment_method.attached',
]);

/** The customer an event is about: `data.object.customer`, or the object itself for customer.*. */
export function eventCustomerId(e: StripeEventEnvelope): string | null {
  const c = e.data.object.customer;
  if (typeof c === 'string') return c;
  const id = e.data.object.id;
  return e.data.object.object === 'customer' && id !== undefined && /^cus_[A-Za-z0-9]+$/.test(id)
    ? id
    : null;
}
