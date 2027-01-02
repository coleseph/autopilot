/**
 * T-754 D15 (docs/design/T-754.md section 5): the terms verdict for "we fill, you send" is its own
 * register and its own resolver. Nothing about sending is ever read as permission to fill, and
 * anything unread, barred, expired, unconfirmed or unreadable is not allowed.
 */
import {
  FILL_COUNSEL_ALWAYS,
  FILL_TERMS_HOSTS,
  FILL_TERMS_REASONS,
  FILL_TERMS_REASON_TEXT,
  FillTermsEntrySchema,
  PERSON_SENDS_S3_KEYS,
  PERSON_SENDS_SYSTEMS,
  type FillTermsEntry,
  type PersonSendsSystem,
} from '@autopilot/contracts';
import { describe, expect, it } from 'vitest';
import snapshotFile from './fill-terms.hashes.json';
import {
  FILL_EARLY_SAVING_DECIDED,
  FILL_TERMS_REGISTER,
  FILL_TERMS_REGISTER_VERSION,
  fillEntryContentHash,
  resolveFillTerms,
} from './fill-terms.js';
import { sha256Hex } from './sha256.js';
import { TERMS_REGISTER, canonicalTermsJson, entryContentHash } from './submission-terms.js';

const SNAPSHOT: Record<string, Record<string, string>> = snapshotFile;
const TODAY = '2027-01-10';

const entry = (over: Partial<FillTermsEntry> = {}): FillTermsEntry => ({
  system: 'workable',
  verdict: 'fill_allowed',
  termsUrl: 'https://www.workable.com/terms',
  readOn: '2027-01-02',
  readBy: 'session',
  rereadBy: '2027-06-30',
  needs: 'owner',
  ...over,
});

const confirmation = (e: FillTermsEntry, over: Record<string, unknown> = {}) => ({
  subject: 'fill',
  system: e.system,
  entryHash: fillEntryContentHash(e),
  capacity: 'owner',
  confirmedBy: 'staff-1',
  withdrawnAt: null,
  ...over,
});

const ask = (over: Record<string, unknown> = {}) => ({
  system: 'workable',
  audience: 'owner',
  today: TODAY,
  register: { version: 'fill-terms-v1', entries: [entry()] },
  confirmations: [confirmation(entry())],
  ...over,
});

describe('resolveFillTerms (T-754 D15)', () => {
  it('allows the owner on an allowed, current entry the owner confirmed', () => {
    expect(resolveFillTerms(ask())).toEqual({
      allowed: true,
      reason: 'fill_terms_allow',
      entryHash: fillEntryContentHash(entry()),
      registerVersion: 'fill-terms-v1',
    });
  });

  it('no entry is unread, and unread is not allowed', () => {
    const r = resolveFillTerms(ask({ register: { version: 'fill-terms-v1', entries: [] } }));
    expect(r).toMatchObject({ allowed: false, reason: 'fill_terms_unread' });
    const other = resolveFillTerms(ask({ system: 'smartrecruiters' }));
    expect(other).toMatchObject({ allowed: false, reason: 'fill_terms_unread' });
  });

  it('a barred entry is checked first: expired, confirmed by counsel or unparseable, it stays barred', () => {
    const barred = entry({ verdict: 'fill_barred' });
    const cases = [
      ask({
        register: { version: 'fill-terms-v1', entries: [barred] },
        confirmations: [confirmation(barred, { capacity: 'counsel' })],
      }),
      ask({ register: { version: 'fill-terms-v1', entries: [barred] }, today: '2028-01-01' }),
      ask({
        register: {
          version: 'fill-terms-v1',
          entries: [{ system: 'workable', verdict: 'fill_barred', junk: true }],
        },
      }),
      ask({ register: { version: 'fill-terms-v1', entries: [entry(), barred] } }),
    ];
    for (const c of cases)
      expect(resolveFillTerms(c)).toMatchObject({ allowed: false, reason: 'fill_terms_barred' });
  });

  it('past its re-read date it is not allowed, on the day itself it still is', () => {
    expect(resolveFillTerms(ask({ today: '2027-07-01' }))).toMatchObject({
      allowed: false,
      reason: 'fill_terms_expired',
    });
    expect(resolveFillTerms(ask({ today: '2027-06-30' })).allowed).toBe(true);
  });

  it('needs a live confirmation of the exact content', () => {
    const unconfirmed = { allowed: false, reason: 'fill_terms_unconfirmed' };
    expect(resolveFillTerms(ask({ confirmations: [] }))).toMatchObject(unconfirmed);
    const withdrawn = confirmation(entry(), { withdrawnAt: '2027-01-05T00:00:00Z' });
    expect(resolveFillTerms(ask({ confirmations: [withdrawn] }))).toMatchObject(unconfirmed);
    const edited = confirmation(entry({ termsUrl: 'https://www.workable.com/terms-old' }));
    expect(resolveFillTerms(ask({ confirmations: [edited] }))).toMatchObject(unconfirmed);
    const otherSystem = confirmation(entry(), { system: 'smartrecruiters' });
    expect(resolveFillTerms(ask({ confirmations: [otherSystem] }))).toMatchObject(unconfirmed);
  });

  it('a confirmation about sending never counts for filling', () => {
    const unconfirmed = { allowed: false, reason: 'fill_terms_unconfirmed' };
    const send = confirmation(entry(), { subject: 'send' });
    expect(resolveFillTerms(ask({ confirmations: [send] }))).toMatchObject(unconfirmed);
    const noSubject: Record<string, unknown> = confirmation(entry());
    delete noSubject['subject'];
    expect(resolveFillTerms(ask({ confirmations: [noSubject] }))).toMatchObject(unconfirmed);
    // A send confirmation of the send register's own entry for the same system does not count.
    const sendEntry = TERMS_REGISTER.find((e) => e.system === 'workable');
    expect(sendEntry).toBeDefined();
    if (sendEntry === undefined) return;
    const sendRow = {
      system: 'workable',
      employer: null,
      entryHash: entryContentHash(sendEntry),
      capacity: 'counsel',
      confirmedBy: 'staff-1',
      withdrawnAt: null,
    };
    expect(resolveFillTerms(ask({ confirmations: [sendRow] }))).toMatchObject(unconfirmed);
  });

  it('everyone needs counsel, whatever the entry says', () => {
    expect(resolveFillTerms(ask({ audience: 'everyone' }))).toMatchObject({
      allowed: false,
      reason: 'fill_terms_need_counsel',
    });
    const byCounsel = confirmation(entry(), { capacity: 'counsel' });
    expect(
      resolveFillTerms(ask({ audience: 'everyone', confirmations: [byCounsel] })).allowed,
    ).toBe(true);
    // Counsel's confirmation also serves the owner's audience.
    expect(resolveFillTerms(ask({ confirmations: [byCounsel] })).allowed).toBe(true);
  });

  it('an entry that needs counsel is not opened by the owner, for any audience', () => {
    const e = entry({ needs: 'counsel' });
    const register = { version: 'fill-terms-v1', entries: [e] };
    expect(resolveFillTerms(ask({ register, confirmations: [confirmation(e)] }))).toMatchObject({
      allowed: false,
      reason: 'fill_terms_need_counsel',
    });
  });

  it.each([...FILL_COUNSEL_ALWAYS])('%s always needs counsel (ADR-0040)', (system) => {
    const e = entry({
      system,
      needs: 'counsel',
      termsUrl: `https://www.${FILL_TERMS_HOSTS[system][0] ?? ''}/terms`,
    });
    const register = { version: 'fill-terms-v1', entries: [e] };
    const owner = resolveFillTerms(ask({ system, register, confirmations: [confirmation(e)] }));
    expect(owner).toMatchObject({ allowed: false, reason: 'fill_terms_need_counsel' });
    const counsel = confirmation(e, { capacity: 'counsel' });
    expect(resolveFillTerms(ask({ system, register, confirmations: [counsel] })).allowed).toBe(
      true,
    );
    // The schema refuses an entry that claims the owner is enough there.
    expect(FillTermsEntrySchema.safeParse({ ...e, needs: 'owner' }).success).toBe(false);
  });

  it('fails closed on anything unusable', () => {
    const bad: unknown[] = [
      null,
      undefined,
      42,
      {},
      ask({ system: 'greenhouse' }),
      ask({ system: 'linkedin' }),
      ask({ audience: 'nobody' }),
      ask({ today: 'tomorrow' }),
      ask({ register: { version: 'terms-v1', entries: [entry()] } }),
      ask({ register: null }),
      ask({ confirmations: null }),
      ask({ extra: true }),
      ask({
        register: { version: 'fill-terms-v1', entries: [{ ...entry(), rereadBy: '2029-01-01' }] },
      }),
      ask({ register: { version: 'fill-terms-v1', entries: [entry(), entry()] } }),
    ];
    for (const raw of bad) {
      const r = resolveFillTerms(raw);
      expect(r.allowed).toBe(false);
      expect(r.reason).toBe('fill_terms_unread');
    }
    const throws = new Proxy(
      {},
      {
        get() {
          throw new Error('boom');
        },
      },
    );
    expect(resolveFillTerms(throws)).toEqual({
      allowed: false,
      reason: 'fill_terms_unread',
      registerVersion: FILL_TERMS_REGISTER_VERSION,
    });
  });

  it('an unusable input still reports a barred entry as barred', () => {
    const barred = { system: 'workable', verdict: 'fill_barred' };
    const r = resolveFillTerms({ system: 'workable', today: 'x', register: { entries: [barred] } });
    expect(r).toMatchObject({ allowed: false, reason: 'fill_terms_barred' });
  });

  it('names the entry it decided on, and names none when there is none to name', () => {
    const allowed = entry();
    const barred = entry({ verdict: 'fill_barred' });
    const reg = (entries: unknown[]) => ({ version: 'fill-terms-v1', entries });
    expect(resolveFillTerms(ask()).entryHash).toBe(fillEntryContentHash(allowed));
    expect(resolveFillTerms(ask({ register: reg([barred]) })).entryHash).toBe(
      fillEntryContentHash(barred),
    );
    // Listed twice: the hash is the barred row's, wherever it stands.
    expect(resolveFillTerms(ask({ register: reg([allowed, barred]) })).entryHash).toBe(
      fillEntryContentHash(barred),
    );
    const unread = resolveFillTerms(ask({ register: reg([]) }));
    expect(unread.reason).toBe('fill_terms_unread');
    expect('entryHash' in unread).toBe(false);
    const junk = resolveFillTerms(
      ask({ register: reg([{ system: 'workable', verdict: 'fill_barred', junk: true }]) }),
    );
    expect('entryHash' in junk).toBe(false);
  });

  it('an unreadable confirmation in the list neither counts nor spoils a readable one', () => {
    const e = entry();
    const r = resolveFillTerms(ask({ confirmations: [{ junk: true }, null, confirmation(e)] }));
    expect(r).toMatchObject({ allowed: true, reason: 'fill_terms_allow' });
  });

  it('counsel among several live confirmations is enough where counsel is needed', () => {
    const e = entry();
    const r = resolveFillTerms(
      ask({
        audience: 'everyone',
        confirmations: [confirmation(e), confirmation(e, { capacity: 'counsel' })],
      }),
    );
    expect(r).toMatchObject({ allowed: true, reason: 'fill_terms_allow' });
  });

  it('an unusable input finds the barred row among others, and only for the system asked', () => {
    const barred = { system: 'workable', verdict: 'fill_barred' };
    const other = { system: 'smartrecruiters', verdict: 'fill_allowed' };
    const bad = (system: string, entries: unknown[]) =>
      resolveFillTerms({ system, today: 'x', register: { entries } });
    expect(bad('workable', [null, other, barred]).reason).toBe('fill_terms_barred');
    expect(bad('smartrecruiters', [other, barred]).reason).toBe('fill_terms_unread');
    expect(bad('workable', [other]).reason).toBe('fill_terms_unread');
  });

  it('is exhaustive over system, audience and capacity: allowed only in the rows the rule names', () => {
    for (const system of PERSON_SENDS_SYSTEMS) {
      const always = FILL_COUNSEL_ALWAYS.includes(system);
      const e = entry({
        system,
        needs: always ? 'counsel' : 'owner',
        termsUrl: `https://www.${FILL_TERMS_HOSTS[system][0] ?? ''}/terms`,
      });
      const register = { version: 'fill-terms-v1', entries: [e] };
      for (const audience of ['owner', 'everyone'] as const)
        for (const capacity of ['owner', 'counsel'] as const) {
          const confirmations = [confirmation(e, { capacity })];
          const r = resolveFillTerms(ask({ system, audience, register, confirmations }));
          const expected = capacity === 'counsel' || (audience === 'owner' && !always);
          expect(r.allowed, `${system} ${audience} ${capacity}`).toBe(expected);
        }
    }
  });
});

describe('the fill register lint (T-754 D15)', () => {
  const lint = (entries: readonly unknown[]): string[] => {
    const problems: string[] = [];
    const seen = new Set<string>();
    for (const [i, raw] of entries.entries()) {
      const parsed = FillTermsEntrySchema.safeParse(raw);
      if (!parsed.success) {
        problems.push(`entry ${String(i)} does not parse`);
        continue;
      }
      if (seen.has(parsed.data.system)) problems.push(`${parsed.data.system} appears twice`);
      seen.add(parsed.data.system);
    }
    if (/linkedin|indeed|glassdoor/iu.test(JSON.stringify(entries)))
      problems.push('names a site that is never automated');
    return problems;
  };

  it('early saving is decided (cole, 2027-01-01): fill, but never the sensitive answers', () => {
    expect(FILL_EARLY_SAVING_DECIDED).toBe(true);
    expect(PERSON_SENDS_S3_KEYS).toEqual([]);
  });

  it('the shipped register is clean', () => {
    expect(lint(FILL_TERMS_REGISTER)).toEqual([]);
  });

  it('ships no verdict a build session made up: a system appears only after its look step', () => {
    for (const e of FILL_TERMS_REGISTER) expect(e.readBy).not.toBe(undefined);
    for (const system of PERSON_SENDS_SYSTEMS) {
      const r = resolveFillTerms({
        system,
        audience: 'owner',
        today: TODAY,
        register: { version: FILL_TERMS_REGISTER_VERSION, entries: FILL_TERMS_REGISTER },
        confirmations: [],
      });
      expect(r.allowed, system).toBe(false);
    }
  });

  it('each rule fails on a register that breaks it', () => {
    expect(lint([entry(), entry()])).toEqual(['workable appears twice']);
    expect(lint([entry({ termsUrl: 'https://example.com/terms' })])).toHaveLength(1);
    expect(lint([entry({ termsUrl: 'http://www.workable.com/terms' })])).toHaveLength(1);
    expect(lint([entry({ rereadBy: '2027-07-02' })])).toHaveLength(1);
    expect(lint([entry({ rereadBy: '2027-01-02' })])).toHaveLength(1);
    expect(lint([{ ...entry(), system: 'greenhouse' }])).toHaveLength(1);
    expect(lint([{ ...entry(), system: 'linkedin' }]).length).toBeGreaterThan(0);
    expect(lint([{ ...entry(), verdict: 'auto_allowed' }])).toHaveLength(1);
    expect(lint([{ ...entry(), extra: 1 }])).toHaveLength(1);
    expect(lint([entry({ rereadBy: '2027-07-01' })])).toEqual([]);
  });

  it('every system has its own terms hosts, and none is a site we never automate', () => {
    expect(Object.keys(FILL_TERMS_HOSTS).sort()).toEqual([...PERSON_SENDS_SYSTEMS].sort());
    for (const hosts of Object.values(FILL_TERMS_HOSTS)) {
      expect(hosts.length).toBeGreaterThan(0);
      for (const h of hosts) expect(h).not.toMatch(/linkedin|indeed|glassdoor/u);
    }
  });

  it('the version moves whenever an entry changes (hashes of every version are kept)', () => {
    const now: Record<string, string> = {};
    for (const e of FILL_TERMS_REGISTER) now[e.system] = fillEntryContentHash(e);
    expect(SNAPSHOT[FILL_TERMS_REGISTER_VERSION]).toEqual(now);
  });

  it('a changed entry changes its hash, notes do not, and a fill hash is never a send hash', () => {
    const a = entry();
    expect(fillEntryContentHash({ ...a, notes: 'x' })).toBe(fillEntryContentHash(a));
    expect(fillEntryContentHash({ ...a, needs: 'counsel' })).not.toBe(fillEntryContentHash(a));
    expect(fillEntryContentHash({ ...a, verdict: 'fill_barred' })).not.toBe(
      fillEntryContentHash(a),
    );
    // The subject is part of what is hashed, so the same words about sending hash differently.
    expect(fillEntryContentHash(a)).toBe(sha256Hex(canonicalTermsJson({ subject: 'fill', ...a })));
    const sendHashes = TERMS_REGISTER.map(entryContentHash);
    expect(sendHashes).not.toContain(fillEntryContentHash(a));
  });

  it('every reason has one sentence, and none promises a send', () => {
    const systems: readonly PersonSendsSystem[] = PERSON_SENDS_SYSTEMS;
    expect(systems.length).toBe(7);
    for (const reason of FILL_TERMS_REASONS) {
      const text = FILL_TERMS_REASON_TEXT[reason];
      expect(text.length).toBeGreaterThan(20);
      expect(text).not.toMatch(/send for you|we(’|')ll send/iu);
    }
  });
});
