import { describe, expect, it } from 'vitest';
import { bounceWanted } from './bounce.js';
import type { GateMail } from './gate.js';

const mail = (headers: [string, string][] = [], over: Partial<GateMail> = {}): GateMail => ({
  envelopeFrom: 'bounces@mail.acme.example',
  headers: [
    { name: 'From', value: '"Acme Hiring" <jobs@acme.example>' },
    ...headers.map(([name, value]) => ({ name, value })),
  ],
  headersTruncated: false,
  spfPass: true,
  ...over,
});

describe('T-1016 section 8: when one bounce may go', () => {
  it('goes for a plain message with DMARC passing and an envelope in the From domain, or below it', () => {
    expect(bounceWanted(mail(), true)).toBe(true);
    expect(bounceWanted(mail([], { envelopeFrom: 'jobs@acme.example' }), true)).toBe(true);
  });

  it('never goes without DMARC, with an empty envelope sender, or when the host is not the From domain', () => {
    expect(bounceWanted(mail(), false)).toBe(false);
    expect(bounceWanted(mail([], { envelopeFrom: '' }), true)).toBe(false);
    expect(bounceWanted(mail([], { envelopeFrom: 'x@evil.example' }), true)).toBe(false);
    expect(bounceWanted(mail([], { envelopeFrom: 'x@notacme.example' }), true)).toBe(false);
  });

  it('never goes for automatic, bulk or list mail, or when the headers are cut off or doubled', () => {
    expect(bounceWanted(mail([['Auto-Submitted', 'auto-replied']]), true)).toBe(false);
    expect(bounceWanted(mail([['Auto-Submitted', 'no']]), true)).toBe(true);
    for (const v of ['bulk', 'List', 'junk'])
      expect(bounceWanted(mail([['Precedence', v]]), true)).toBe(false);
    expect(bounceWanted(mail([['Precedence', 'first-class']]), true)).toBe(true);
    expect(bounceWanted(mail([['List-Id', '<jobs.acme.example>']]), true)).toBe(false);
    expect(bounceWanted(mail([], { headersTruncated: true }), true)).toBe(false);
    expect(bounceWanted(mail([['From', 'x@acme.example']]), true)).toBe(false);
    expect(
      bounceWanted(
        mail([], { headers: [{ name: 'From', value: 'a@acme.example, b@acme.example' }] }),
        true,
      ),
    ).toBe(false);
  });
});
