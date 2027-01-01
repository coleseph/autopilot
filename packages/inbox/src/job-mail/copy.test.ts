import { describe, expect, it } from 'vitest';
import {
  looksLikeSignInMail,
  mayHaveCopy,
  readableCopyOf,
  COPY_TEXT_BYTES,
  type CopyCase,
} from './copy.js';
import type { RawMail } from './raw-mail.js';

const mail = (over: Partial<RawMail> = {}): RawMail => ({
  from: { name: 'Acme Recruiting', address: 'jobs@acme.example' },
  subject: 'Interview with Acme',
  messageId: '<1@acme.example>',
  text: 'We would like to talk on Tuesday at 10:00.',
  calendar: null,
  receivedFor: null,
  cut: false,
  ...over,
});
const base = (over: Partial<CopyCase> = {}): CopyCase => ({
  way: 'application',
  clean: true,
  state: 'waiting',
  heldReason: null,
  category: 'interview_scheduling',
  mail: mail(),
  ...over,
});

describe('which messages get a readable copy (T-1015)', () => {
  it('a clean way 1 message on its way has one', () => {
    expect(mayHaveCopy(base())).toBe(true);
  });

  it('way 2, a virus or spam verdict and a message nobody could read have none', () => {
    expect(mayHaveCopy(base({ way: 'forwarding' }))).toBe(false);
    expect(mayHaveCopy(base({ clean: false }))).toBe(false);
    expect(mayHaveCopy(base({ mail: null }))).toBe(false);
    expect(mayHaveCopy(base({ state: 'sorted' }))).toBe(false);
  });

  it('held mail has none, except a rejection kept for the summary', () => {
    for (const heldReason of [
      'spam',
      'virus',
      'old_address',
      'too_many',
      'one_sender',
      'unhandled',
    ])
      expect(mayHaveCopy(base({ state: 'held', heldReason }))).toBe(false);
    expect(
      mayHaveCopy(base({ state: 'held', heldReason: 'rejection', category: 'rejection' })),
    ).toBe(true);
    expect(mayHaveCopy(base({ state: 'held', heldReason: 'rejection', category: 'other' }))).toBe(
      false,
    );
  });

  it('a code message has none, whatever the classifier called it', () => {
    expect(mayHaveCopy(base({ category: 'verification_code' }))).toBe(false);
    const code = mail({ subject: 'Your sign-in code', text: 'Your code is 482913.' });
    for (const category of ['other', 'interview_scheduling', 'rejection', 'auto_ack'])
      expect(mayHaveCopy(base({ category, mail: code }))).toBe(false);
  });

  it('a reset or verify link has none', () => {
    expect(
      looksLikeSignInMail('Reset', 'Open https://acme.example/reset?token=abc to continue'),
    ).toBe(true);
    expect(looksLikeSignInMail('Hello', 'Visit https://acme.example/jobs')).toBe(false);
  });

  it('an ordinary message with a time of day or a phone number is not taken for a code', () => {
    expect(looksLikeSignInMail('Interview', 'Call 555-0100 or come at 10:00 on 2027-01-05.')).toBe(
      false,
    );
  });
});

describe('what a readable copy holds (T-1015)', () => {
  it('the sender, the subject and plain text cut at 100 KB', () => {
    const c = readableCopyOf(mail({ text: 'x'.repeat(COPY_TEXT_BYTES + 50) }));
    expect(c).toMatchObject({ v: 1, fromName: 'Acme Recruiting', subject: 'Interview with Acme' });
    expect(Buffer.byteLength(c.text)).toBeLessThanOrEqual(COPY_TEXT_BYTES);
    expect(Object.keys(c).sort()).toEqual(['fromAddress', 'fromName', 'subject', 'text', 'v']);
  });
});
