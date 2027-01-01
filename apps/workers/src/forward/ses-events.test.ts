import { describe, expect, it } from 'vitest';
import { readSesEvent } from './ses-events.js';

const now = new Date('2027-01-01T10:00:00Z');
const ID = '11111111-1111-4111-8111-111111111111';
const ev = (o: Record<string, unknown>) => ({
  mail: { tags: { forward: [ID], try: ['2'] }, headers: [{ name: 'Subject', value: 'secret' }] },
  ...o,
});

describe('readSesEvent', () => {
  it('reads each kind and keeps only the kind and the tags', () => {
    for (const kind of ['Send', 'Delivery', 'DeliveryDelay', 'Reject', 'Complaint'] as const) {
      const r = readSesEvent(JSON.stringify(ev({ eventType: kind })), now);
      expect(r).toEqual({ messageId: ID, event: { kind, try: 2, at: now } });
      expect(JSON.stringify(r)).not.toContain('secret');
    }
  });
  it('reads a bounce with its type, and an SNS envelope', () => {
    const inner = ev({
      eventType: 'Bounce',
      bounce: {
        bounceType: 'Permanent',
        bounceSubType: 'General',
        bouncedRecipients: [{ emailAddress: 'a@b.c' }],
      },
    });
    const r = readSesEvent(
      JSON.stringify({ Type: 'Notification', Message: JSON.stringify(inner) }),
      now,
    );
    expect(r?.event).toEqual({
      kind: 'Bounce',
      try: 2,
      at: now,
      type: 'Permanent',
      subType: 'General',
    });
    expect(JSON.stringify(r)).not.toContain('a@b.c');
  });
  it('an event it cannot read is null, never a throw', () => {
    for (const body of [
      'not json',
      '{}',
      JSON.stringify(ev({ eventType: 'Open' })),
      JSON.stringify({ eventType: 'Send', mail: { tags: { forward: ['x'], try: ['1'] } } }),
      JSON.stringify({ eventType: 'Send', mail: { tags: { forward: [ID], try: ['0'] } } }),
      JSON.stringify({ Message: 'not json' }),
    ])
      expect(readSesEvent(body, now)).toBeNull();
  });
});
