import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import {
  CLAIM_FLAGS,
  decideClaim,
  isFreeMailDomain,
  isLookAlike,
  type ClaimCase,
  type ClaimEvidence,
  type ClaimFlag,
} from './verification.js';
import { decodeLabel } from './punycode.js';
import { editDistance, skeleton } from './verification.js';

const all: ClaimEvidence = { workEmail: true, control: true, business: true };
interface RowOptions {
  readonly evidence?: Partial<ClaimEvidence>;
  readonly flags?: readonly ClaimFlag[];
  readonly domainVerifiedByOther?: boolean;
}
const row = (over: RowOptions = {}): ClaimCase => ({
  evidence: { ...all, ...over.evidence },
  flags: over.flags ?? [],
  domainVerifiedByOther: over.domainVerifiedByOther ?? false,
});

describe('T-966 truth table for the review rules', () => {
  // One row per line of design section 3, plus one for every overlap between two rules, so the
  // order of the rules is pinned (build condition 1 on #744): disputed, pending, review, verified.
  const table: readonly [string, ClaimCase, string][] = [
    ['all three pieces and no flag', row(), 'verified'],
    ['E3 missing', row({ evidence: { business: false }, flags: ['no_business_record'] }), 'review'],
    ['E3 missing, no flag raised', row({ evidence: { business: false } }), 'review'],
    ['control and a flag', row({ flags: ['look_alike'] }), 'review'],
    ['no work email, control proved', row({ evidence: { workEmail: false } }), 'review'],
    ['free mail', row({ evidence: { workEmail: false }, flags: ['free_mail'] }), 'review'],
    ['no control', row({ evidence: { control: false } }), 'pending'],
    [
      'no control and a flag',
      row({ evidence: { control: false }, flags: ['look_alike'] }),
      'pending',
    ],
    [
      'no control, no work email, no business record',
      row({ evidence: { control: false, workEmail: false, business: false } }),
      'pending',
    ],
    ['a verified holder', row({ domainVerifiedByOther: true }), 'disputed'],
    [
      'a verified holder beats missing control',
      row({ domainVerifiedByOther: true, evidence: { control: false } }),
      'disputed',
    ],
    [
      'a verified holder beats a flag',
      row({ domainVerifiedByOther: true, flags: ['already_claimed', 'look_alike'] }),
      'disputed',
    ],
    ['already_claimed with no verified holder', row({ flags: ['already_claimed'] }), 'review'],
  ];

  it.each(table)('%s', (_name, claim, outcome) => {
    expect(decideClaim(claim)).toBe(outcome);
  });

  it('T-966 AC 2: a look-alike never verifies on its own, however much is proved', () => {
    expect(decideClaim(row({ flags: ['look_alike'] }))).toBe('review');
  });

  it('T-966 AC 3: a claim on a domain another organisation verified is a dispute', () => {
    expect(decideClaim(row({ domainVerifiedByOther: true }))).toBe('disputed');
  });

  it('property: only a complete, flag-free claim on a free domain verifies; control missing waits; a verified holder disputes', async () => {
    const flag = fc.constantFrom<ClaimFlag>(...CLAIM_FLAGS);
    const evidence = fc.record({
      workEmail: fc.boolean(),
      control: fc.boolean(),
      business: fc.boolean(),
    });
    await fc.assert(
      fc.property(evidence, fc.array(flag, { maxLength: 5 }), fc.boolean(), (e, flags, other) => {
        const clean = e.workEmail && e.control && e.business && flags.length === 0 && !other;
        expect(
          decideClaim({ evidence: e, flags, domainVerifiedByOther: other }) === 'verified',
        ).toBe(clean);
      }),
    );
    await fc.assert(
      fc.property(evidence, fc.array(flag, { maxLength: 5 }), (e, flags) => {
        const held = decideClaim({ evidence: e, flags, domainVerifiedByOther: true });
        const free = decideClaim({ evidence: e, flags, domainVerifiedByOther: false });
        expect(held).toBe('disputed');
        expect(free === 'pending').toBe(!e.control);
      }),
    );
  });
});

describe('T-966 look-alike domains', () => {
  const known = ['acme.com'];

  it('T-966 AC 2: near spellings, confusable letters and added words are look-alikes of a known domain', () => {
    for (const d of [
      'acrne.com', // rn reads as m
      'acme.co', // another suffix
      'acmee.com', // one letter added
      'acne.com', // one letter changed
      'acme-careers.com',
      'careers-acme.com',
      'аcme.com', // a Cyrillic а
      'xn--cme-5cd.com', // the same, as it arrives after IDNA
    ])
      expect(isLookAlike(d, { known }), d).toBe(true);
  });

  it('T-966 AC 2: the punycode form of a Cyrillic look-alike is found through its decoded letters', () => {
    // `аcme` with a Cyrillic а is xn--cme-5cd (RFC 3492); its skeleton is that of `acme`.
    expect(decodeLabel('xn--cme-5cd')).toBe('аcme');
    expect(decodeLabel('xn--80ak6aa92e')).toBe('аррӏе');
    expect(decodeLabel('xn--ggle-55da')).toBe('gооgle');
    expect(decodeLabel('plain')).toBe('plain');
    expect(isLookAlike('xn--cme-5cd.com', { known })).toBe(true);
    expect(isLookAlike('xn--ggle-55da.com', { known: ['google.com'] })).toBe(true);
    expect(isLookAlike('xn--ggle-55da.net', { known: [] })).toBe(true);
  });

  it('the company itself is not a look-alike, and unrelated or short names are left alone', () => {
    expect(isLookAlike('acme.com', { known })).toBe(false);
    expect(isLookAlike('stripe.com', { known: [] })).toBe(false); // exactly a top employer
    expect(isLookAlike('zebra-labs.com', { known })).toBe(false);
    expect(isLookAlike('box.com', { known: ['fox.com'] })).toBe(false); // short labels: skeleton only
    expect(isLookAlike('str1pe.com', { known: [] })).toBe(true); // a digit for a letter, vs top list
  });

  it('skeletons and distances', () => {
    expect(skeleton('acrne')).toBe(skeleton('acme'));
    expect(skeleton('g00gle')).toBe(skeleton('google'));
    expect(editDistance('acme', 'acem')).toBe(1); // a swap is one edit
    expect(editDistance('acme', 'acme')).toBe(0);
    expect(editDistance('acme', 'zzzz')).toBe(4);
  });

  it('free mail is a flag raised for the provider domains on the list', () => {
    expect(isFreeMailDomain('gmail.com')).toBe(true);
    expect(isFreeMailDomain('acme.com')).toBe(false);
  });
});
