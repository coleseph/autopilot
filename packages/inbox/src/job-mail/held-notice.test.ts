import { describe, expect, it } from 'vitest';
import { buildHeldNotice, MAX_LISTED, senderWords, type HeldItem } from './held-notice.js';

// The same tripwire the notification sender applies (apps/workers/src/notify/safety.ts).
const clean = (s: string): boolean =>
  !/@/u.test(s) &&
  !/\d{9,}/u.test(s) &&
  !/\b(ssn|date of birth|dob|passport|ethnicity|disability|veteran|salary)\b/iu.test(s);

const item = (domain: string | null, over: Partial<HeldItem> = {}): HeldItem => ({
  domain,
  verified: true,
  reason: 'spam',
  goesOn: new Date('2027-01-20T00:00:00Z'),
  ...over,
});

describe('buildHeldNotice (T-1016 section 6)', () => {
  it('shows a domain in xn-- form and never as a link', () => {
    expect(senderWords('acme.com')).toBe('acme[.]com');
    expect(senderWords('ACME.com')).toBe('acme[.]com');
    expect(senderWords('bücher.example')).toBe('xn--bcher-kva[.]example');
  });

  it('a hostile set of names is never shown as given', () => {
    const hostile = [
      'evil.com/path?x=1',
      'a@b.example',
      'user:pass@evil.example',
      '123456789012.example',
      'x'.repeat(200) + '.example',
      'ssn.example\nBcc: x',
      'http://evil.example',
      '<script>.example',
      'evil example.com',
      '',
      'localhost',
      '[::1]',
      '\u202eevil.com',
      'a.b..c',
    ];
    for (const d of hostile) {
      const text = buildHeldNotice([item(d)]);
      expect(clean(`${text.title}\n${text.body}`), d).toBe(true);
      expect(text.body).not.toMatch(/https?:|\/\/|<|\n[A-Za-z-]+: /u);
    }
  });

  it('lists 20, counts the rest, and says when a sender is not verified', () => {
    const many = Array.from({ length: 23 }, (_, i) => item(`s${String(i)}.example`));
    const t = buildHeldNotice(many);
    expect(t.body.split('\n').filter((l) => l.startsWith('- '))).toHaveLength(MAX_LISTED);
    expect(t.body).toContain('And 3 more.');
    expect(buildHeldNotice([item('acme.com', { verified: false })]).body).toContain(
      '(not verified)',
    );
    expect(buildHeldNotice([item('acme.com')]).title).toBe('A reply is waiting in the app');
  });

  it('every reason has words and the whole text passes the sender tripwire', () => {
    for (const reason of [
      'spam',
      'virus',
      'old_address',
      'too_many',
      'one_sender',
      'unhandled',
      'rejection',
      'refused',
    ] as const) {
      const t = buildHeldNotice([item('acme.com', { reason })]);
      expect(clean(t.body)).toBe(true);
      expect(t.body).toMatch(/acme\[\.\]com: [a-z]/u);
    }
  });
});
