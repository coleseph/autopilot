import { describe, expect, it } from 'vitest';
import { applyEvent, retryAfterMinutes, type ForwardRow, type SesEvent } from './events.js';

const at = new Date('2027-01-01T10:00:00Z');
const row = (o: Partial<ForwardRow> = {}): ForwardRow => ({
  tries: 1,
  acceptedAt: null,
  deliveredAt: null,
  delayedAt: null,
  nextTryAt: null,
  wantsText: false,
  ...o,
});
const bounce = (type: 'Transient' | 'Permanent', subType: string, t = 1): SesEvent => ({
  kind: 'Bounce',
  try: t,
  at,
  type,
  subType,
});

describe('applyEvent (T-1016 section 4)', () => {
  it('Send is accepted once', () => {
    const a = applyEvent(row(), { kind: 'Send', try: 1, at }).row;
    expect(a.acceptedAt).toEqual(at);
    expect(applyEvent(a, { kind: 'Send', try: 1, at: new Date(0) }).row.acceptedAt).toEqual(at);
  });
  it('Delivery forwards, resets refusals, and twice changes nothing more', () => {
    const e = applyEvent(row(), { kind: 'Delivery', try: 1, at });
    expect(e).toMatchObject({ forwarded: true, refusals: 'reset' });
    const again = applyEvent(e.row, { kind: 'Delivery', try: 1, at: new Date(0) });
    expect(again.row.deliveredAt).toEqual(at);
  });
  it('a delivery of try 1 after try 2 was made still counts', () => {
    expect(applyEvent(row({ tries: 2 }), { kind: 'Delivery', try: 1, at }).forwarded).toBe(true);
  });
  it('DeliveryDelay is noted and nothing is sent again', () => {
    const e = applyEvent(row(), { kind: 'DeliveryDelay', try: 1, at });
    expect(e.row.delayedAt).toEqual(at);
    expect(e.failedTry).toBe(false);
    expect(e.row.nextTryAt).toBeNull();
  });
  it('a holiday reply is not a failed try', () => {
    const e = applyEvent(row(), bounce('Transient', 'AutoReply'));
    expect(e.failedTry).toBe(false);
    expect(e.lastResult).toBeNull();
  });
  it('a refused form makes the next try text, at once', () => {
    for (const s of ['ContentRejected', 'AttachmentRejected', 'MessageTooLarge']) {
      const e = applyEvent(row(), bounce('Transient', s));
      expect(e.row.wantsText).toBe(true);
      expect(e.failedTry).toBe(false);
      expect(e.lastResult).toBe('rejected_form');
    }
  });
  it('other transient bounces fail a try, permanent ones also count a refusal', () => {
    expect(applyEvent(row(), bounce('Transient', 'General'))).toMatchObject({
      failedTry: true,
      refusals: null,
    });
    expect(applyEvent(row(), bounce('Permanent', 'General'))).toMatchObject({
      failedTry: true,
      refusals: 'up',
    });
  });
  it('Reject holds as virus', () => {
    expect(applyEvent(row(), { kind: 'Reject', try: 1, at })).toMatchObject({ held: 'virus' });
  });
  it('Complaint pauses, even for an older try', () => {
    expect(applyEvent(row({ tries: 3 }), { kind: 'Complaint', try: 1, at }).complaint).toBe(true);
  });
  it('an older try changes nothing but delivery and complaint', () => {
    const r = row({ tries: 2 });
    for (const e of [
      { kind: 'Send', try: 1, at } as const,
      { kind: 'DeliveryDelay', try: 1, at } as const,
      { kind: 'Reject', try: 1, at } as const,
      bounce('Permanent', 'General', 1),
    ])
      expect(applyEvent(r, e)).toMatchObject({ row: r, failedTry: false, held: null });
  });
  it('a bounce after delivery is ignored', () => {
    const r = row({ deliveredAt: at });
    expect(applyEvent(r, bounce('Permanent', 'General')).failedTry).toBe(false);
  });
  it('retries come after 1, 5, 30 and 120 minutes, then every 6 hours', () => {
    expect([1, 2, 3, 4, 5, 9].map(retryAfterMinutes)).toEqual([1, 5, 30, 120, 360, 360]);
  });
});
