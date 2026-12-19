import { describe, expect, it } from 'vitest';
import {
  eventCustomerId,
  signPayload,
  StripeEventEnvelope,
  SIGNATURE_TOLERANCE_S,
  verifySignature,
} from './webhook.js';

const SECRET = 'whsec_test_current';
const NEXT = 'whsec_test_next';
const NOW = 1_797_000_000;
const body = Buffer.from('{"id":"evt_1","type":"invoice.paid"}');
const header = (secret: string, t = NOW, payload = body) =>
  `t=${String(t)},v1=${signPayload(secret, t, payload)}`;

describe('verifySignature', () => {
  it('accepts a valid signature, and the next secret during a rotation', () => {
    expect(verifySignature(body, header(SECRET), [SECRET], NOW)).toEqual({
      ok: true,
      timestamp: NOW,
    });
    expect(verifySignature(body, header(NEXT), [SECRET, NEXT], NOW).ok).toBe(true);
  });

  it('matches the documented algorithm: HMAC-SHA256 over "t.body", hex', async () => {
    const { createHmac } = await import('node:crypto');
    const expected = createHmac('sha256', SECRET)
      .update(`${String(NOW)}.${body.toString()}`)
      .digest('hex');
    expect(signPayload(SECRET, NOW, body)).toBe(expected);
  });

  it.each([
    ['missing header', undefined, 'missing_header'],
    ['empty header', '', 'missing_header'],
    ['no v1', `t=${String(NOW)}`, 'malformed_header'],
    ['no t', `v1=${'a'.repeat(64)}`, 'malformed_header'],
    ['two t', `t=1,t=2,v1=${'a'.repeat(64)}`, 'malformed_header'],
    ['short v1', `t=${String(NOW)},v1=abc`, 'malformed_header'],
    ['garbage', 'hello', 'malformed_header'],
    [
      'too long',
      `t=${String(NOW)},${'v1='.concat('a'.repeat(64)).concat(',').repeat(20)}`,
      'malformed_header',
    ],
  ] as const)('rejects %s', (_name, h, reason) => {
    expect(verifySignature(body, h, [SECRET], NOW)).toEqual({ ok: false, reason });
  });

  it('rejects a wrong secret, a tampered body and a stale or future timestamp', () => {
    expect(verifySignature(body, header('whsec_other'), [SECRET], NOW)).toEqual({
      ok: false,
      reason: 'no_matching_signature',
    });
    const tampered = Buffer.from(body.toString().replace('evt_1', 'evt_2'));
    expect(verifySignature(tampered, header(SECRET), [SECRET], NOW).ok).toBe(false);
    const old = NOW - SIGNATURE_TOLERANCE_S - 1;
    expect(verifySignature(body, header(SECRET, old), [SECRET], NOW)).toEqual({
      ok: false,
      reason: 'timestamp_out_of_tolerance',
    });
    expect(
      verifySignature(body, header(SECRET, NOW + SIGNATURE_TOLERANCE_S + 1), [SECRET], NOW).ok,
    ).toBe(false);
    expect(
      verifySignature(body, header(SECRET, NOW - SIGNATURE_TOLERANCE_S), [SECRET], NOW).ok,
    ).toBe(true);
  });

  it('accepts when any of several v1 signatures matches, ignores v0, and fails closed with no secret', () => {
    const good = signPayload(SECRET, NOW, body);
    const h = `t=${String(NOW)},v0=${'0'.repeat(64)},v1=${'b'.repeat(64)},v1=${good}`;
    expect(verifySignature(body, h, [SECRET], NOW).ok).toBe(true);
    expect(verifySignature(body, header(SECRET), [], NOW)).toEqual({
      ok: false,
      reason: 'no_secret',
    });
    expect(verifySignature(body, header(SECRET), [''], NOW)).toEqual({
      ok: false,
      reason: 'no_secret',
    });
  });
});

describe('StripeEventEnvelope', () => {
  const event = (object: Record<string, unknown>, extra: Record<string, unknown> = {}) => ({
    id: 'evt_1Abc',
    type: 'customer.subscription.updated',
    created: NOW,
    livemode: false,
    data: { object },
    ...extra,
  });

  it('reads the customer id from data.object.customer or a customer object', () => {
    const sub = StripeEventEnvelope.parse(
      event({ id: 'sub_1', object: 'subscription', customer: 'cus_A1' }),
    );
    expect(eventCustomerId(sub)).toBe('cus_A1');
    const expanded = StripeEventEnvelope.parse(
      event({ object: 'invoice', customer: { id: 'cus_B2', email: 'x' } }),
    );
    expect(eventCustomerId(expanded)).toBe('cus_B2');
    const cust = StripeEventEnvelope.parse(event({ id: 'cus_C3', object: 'customer' }));
    expect(eventCustomerId(cust)).toBe('cus_C3');
    expect(
      eventCustomerId(StripeEventEnvelope.parse(event({ id: 'pi_1', object: 'payment_intent' }))),
    ).toBeNull();
  });

  it('rejects ids of the wrong shape', () => {
    expect(StripeEventEnvelope.safeParse(event({}, { id: 'not-an-event' })).success).toBe(false);
    expect(StripeEventEnvelope.safeParse(event({ customer: "cus_x'; drop" })).success).toBe(false);
    expect(StripeEventEnvelope.safeParse(event({}, { type: 'Bad Type' })).success).toBe(false);
  });
});
