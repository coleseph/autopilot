import { describe, expect, it } from 'vitest';
import { checkWorkEmail, isNewDomain, judgeClaim, type ClaimFacts } from './claim-checks.js';

const onDomain = (host: string, domain: string): boolean =>
  host === domain || host.endsWith(`.${domain}`);
const NOW = new Date('2026-12-26T12:00:00Z');
const OLD = { registeredAt: new Date('2015-01-01T00:00:00Z') };

describe('checkWorkEmail (build condition 3)', () => {
  const ok = { email: 'dana@acme.com', emailVerified: true };
  it('T-966 part 2: accepts a provider-verified address on the domain, and on a subdomain', () => {
    expect(checkWorkEmail(ok, 'acme.com', onDomain)).toBe('ok');
    expect(checkWorkEmail({ ...ok, email: 'dana@eu.mail.ACME.com' }, 'acme.com', onDomain)).toBe(
      'ok',
    );
  });
  it('refuses an address the provider did not verify', () => {
    expect(checkWorkEmail({ ...ok, emailVerified: false }, 'acme.com', onDomain)).toBe(
      'email_not_verified',
    );
  });
  it('matches a subdomain only on a label boundary', () => {
    expect(checkWorkEmail({ ...ok, email: 'dana@evilacme.com' }, 'acme.com', onDomain)).toBe(
      'wrong_domain',
    );
    expect(checkWorkEmail({ ...ok, email: 'dana@acme.com.evil.io' }, 'acme.com', onDomain)).toBe(
      'wrong_domain',
    );
  });
  it('never counts free mail, even when that is the claimed domain', () => {
    expect(checkWorkEmail({ ...ok, email: 'dana@gmail.com' }, 'acme.com', onDomain)).toBe(
      'free_mail',
    );
    expect(checkWorkEmail({ ...ok, email: 'dana@gmail.com' }, 'gmail.com', onDomain)).toBe(
      'free_mail',
    );
  });
  it.each(['dana', '@acme.com', 'da na@acme.com', 'a@b@acme.com', 'dana@'])(
    'refuses %j as malformed',
    (email) => {
      expect(checkWorkEmail({ ...ok, email }, 'acme.com', onDomain)).toBe('malformed');
    },
  );
});

describe('isNewDomain', () => {
  it('flags a young, a dateless and an unreadable record, and passes an old one', () => {
    expect(isNewDomain({ registeredAt: new Date('2026-09-01T00:00:00Z') }, NOW)).toBe(true);
    expect(isNewDomain({ registeredAt: null }, NOW)).toBe(true);
    expect(isNewDomain(null, NOW)).toBe(true);
    expect(isNewDomain(OLD, NOW)).toBe(false);
  });
});

describe('judgeClaim', () => {
  const clean: ClaimFacts = {
    domain: 'zenith-labs.io',
    workEmail: 'ok',
    control: true,
    business: true,
    rdap: OLD,
    knownDomains: ['acme.com'],
    verifiedByOther: false,
    pendingByOther: false,
  };
  it('T-966 AC 2: verifies only when all three pieces are present and no flag is raised', () => {
    expect(judgeClaim(clean, NOW).outcome).toBe('verified');
  });
  it.each([
    ['look-alike', { domain: 'acrne.com', knownDomains: ['acme.com'] }, 'look_alike'],
    ['new domain', { rdap: { registeredAt: new Date('2026-12-01T00:00:00Z') } }, 'new_domain'],
    ['unreadable RDAP', { rdap: null }, 'new_domain'],
    ['no business record', { business: false }, 'no_business_record'],
    ['free mail', { workEmail: 'free_mail' as const }, 'free_mail'],
    ['a rival pending', { pendingByOther: true }, 'already_claimed'],
  ])('T-966 AC 2: %s goes to review with its flag', (_n, patch, flag) => {
    const v = judgeClaim({ ...clean, ...patch }, NOW);
    expect(v.outcome).toBe('review');
    expect(v.flags).toContain(flag);
  });
  it('waits for control without ever reaching review, and disputes a verified domain', () => {
    expect(judgeClaim({ ...clean, control: false, business: false }, NOW).outcome).toBe('pending');
    const d = judgeClaim({ ...clean, verifiedByOther: true }, NOW);
    expect(d.outcome).toBe('disputed');
    expect(d.flags).toContain('already_claimed');
  });
  it('records the evidence as booleans', () => {
    expect(judgeClaim({ ...clean, workEmail: 'wrong_domain' }, NOW).evidence).toEqual({
      workEmail: false,
      control: true,
      business: true,
    });
  });
});
