/**
 * T-953 AC 2 and AC 4: the register lint. Every entry parses; each system and employer appears
 * once; every auto_allowed entry has its terms URL, read date and a re-read date at most 180 days
 * on; every terms URL is on the system's own domain; the register never names LinkedIn, Indeed or
 * Glassdoor; and the version moves whenever an entry's content does (the hashes of every version
 * are kept in submission-terms.hashes.json, and an old version's hashes are never edited).
 */
import {
  HIRING_SYSTEMS,
  REREAD_MAX_DAYS,
  TERMS_HOSTS,
  TermsEntrySchema,
  daysBetween,
  hostIsUnder,
  type TermsEntry,
} from '@autopilot/contracts';
import { describe, expect, it } from 'vitest';
import snapshotFile from './submission-terms.hashes.json';
import {
  TERMS_REGISTER,
  TERMS_REGISTER_VERSION,
  canonicalTermsJson,
  entryContentHash,
} from './submission-terms.js';

const entryKey = (e: Pick<TermsEntry, 'system' | 'employer'>): string =>
  e.employer === undefined ? e.system : `${e.system}/${e.employer}`;

const SNAPSHOT: Record<string, Record<string, string>> = snapshotFile;

function lintEntry(e: TermsEntry): string[] {
  const key = entryKey(e);
  const problems: string[] = [];
  const gap = daysBetween(e.readOn, e.rereadBy);
  if (e.verdict === 'auto_allowed' && (gap < 1 || gap > REREAD_MAX_DAYS)) {
    problems.push(`${key}: re-read date out of range`);
  }
  const host = new URL(e.termsUrl).hostname;
  if (!TERMS_HOSTS[e.system].some((d) => hostIsUnder(host, d))) {
    problems.push(`${key}: terms host ${host} is not the system's`);
  }
  return problems;
}

/** What the lint says about a register; empty when it is clean. */
function lintRegister(entries: readonly unknown[]): string[] {
  const problems: string[] = [];
  const seen = new Set<string>();
  for (const [i, raw] of entries.entries()) {
    const parsed = TermsEntrySchema.safeParse(raw);
    if (!parsed.success) {
      problems.push(`entry ${String(i)} does not parse: ${parsed.error.issues[0]?.message ?? '?'}`);
      continue;
    }
    const key = entryKey(parsed.data);
    if (seen.has(key)) problems.push(`${key} appears twice`);
    seen.add(key);
    problems.push(...lintEntry(parsed.data));
  }
  if (/linkedin|indeed|glassdoor/iu.test(JSON.stringify(entries))) {
    problems.push('names a site that is never automated');
  }
  return problems;
}

const GOOD = TERMS_REGISTER[0] as TermsEntry;

describe('T-953 AC 2: the register lint', () => {
  it('T-953 AC 2: the shipped register is clean, and has a terms URL, read date and re-read date on every auto_allowed entry', () => {
    expect(lintRegister(TERMS_REGISTER)).toEqual([]);
    const auto = TERMS_REGISTER.filter((e) => e.verdict === 'auto_allowed');
    expect(auto.map((e) => e.system)).toEqual(['greenhouse', 'lever', 'ashby']);
    for (const e of auto) {
      expect(e.termsUrl.startsWith('https://')).toBe(true);
      expect(daysBetween(e.readOn, e.rereadBy)).toBeLessThanOrEqual(180);
      expect(daysBetween(e.readOn, e.rereadBy)).toBeGreaterThan(0);
    }
  });

  it('T-953 AC 2: seeded entries were read by a session, so none can be zero click without a person', () => {
    expect(TERMS_REGISTER.every((e) => e.readBy === 'session')).toBe(true);
  });

  it('T-953 AC 2: each rule fails on a register that breaks it', () => {
    const cases: [string, unknown[], RegExp][] = [
      ['no terms URL', [{ ...GOOD, termsUrl: undefined }], /does not parse/u],
      ['no read date', [{ ...GOOD, readOn: undefined }], /does not parse/u],
      ['no re-read date', [{ ...GOOD, rereadBy: undefined }], /does not parse/u],
      ['re-read 181 days on', [{ ...GOOD, rereadBy: '2027-06-24' }], /does not parse/u],
      ['re-read before the read', [{ ...GOOD, rereadBy: '2026-12-24' }], /does not parse/u],
      [
        'a terms host that is not the system’s',
        [{ ...GOOD, termsUrl: 'https://example.com/terms' }],
        /does not parse/u,
      ],
      [
        'a plain http URL',
        [{ ...GOOD, termsUrl: 'http://my.greenhouse.io/terms' }],
        /does not parse/u,
      ],
      ['a duplicate', [GOOD, GOOD], /appears twice/u],
      ['a system outside the enum', [{ ...GOOD, system: 'workstream' }], /does not parse/u],
      ['an unknown field', [{ ...GOOD, extra: 1 }], /does not parse/u],
      [
        'an auto_allowed entry with a counsel reason',
        [{ ...GOOD, reason: 'terms_need_counsel' }],
        /does not parse/u,
      ],
      ['a banned name in notes', [{ ...GOOD, notes: 'see LinkedIn' }], /never automated/u],
    ];
    for (const [name, entries, expected] of cases) {
      expect(lintRegister(entries).join('|'), name).toMatch(expected);
    }
  });

  it('T-953 AC 2: a re-read date exactly 180 days on is allowed', () => {
    expect(lintRegister([{ ...GOOD, rereadBy: '2027-06-23' }])).toEqual([]);
  });

  it('T-953 AC 2: the version moves whenever an entry changes (hashes of every version are kept)', () => {
    const current = Object.fromEntries(
      TERMS_REGISTER.map((e) => [entryKey(e), entryContentHash(e)]),
    );
    expect(Object.keys(SNAPSHOT).at(-1)).toBe(TERMS_REGISTER_VERSION);
    expect(SNAPSHOT[TERMS_REGISTER_VERSION]).toEqual(current);
    const versions = Object.keys(SNAPSHOT);
    expect(versions).toEqual(versions.map((_, i) => `terms-v${String(i + 1)}`));
  });

  it('T-953 AC 2: the hash text sorts keys, keeps arrays in order and drops undefined', () => {
    expect(canonicalTermsJson({ b: 1, a: [{ d: undefined, c: null }, 'x'], e: 'y' })).toBe(
      '{"a":[{"c":null},"x"],"b":1,"e":"y"}',
    );
    expect(canonicalTermsJson(null)).toBe('null');
    expect(canonicalTermsJson([])).toBe('[]');
    const reordered = Object.fromEntries(Object.entries(GOOD).reverse()) as TermsEntry;
    expect(entryContentHash(reordered)).toBe(entryContentHash(GOOD));
    expect(entryContentHash({ ...GOOD, employer: undefined })).toBe(entryContentHash(GOOD));
    expect(entryContentHash({ ...GOOD, employer: 'acme' })).not.toBe(entryContentHash(GOOD));
  });

  it('T-953 AC 2: a changed entry changes its hash, and notes do not', () => {
    expect(entryContentHash({ ...GOOD, readBy: 'cole' })).not.toBe(entryContentHash(GOOD));
    expect(entryContentHash({ ...GOOD, rereadBy: '2027-01-01' })).not.toBe(entryContentHash(GOOD));
    expect(entryContentHash({ ...GOOD, notes: 'different' })).toBe(entryContentHash(GOOD));
  });
});

describe('T-953 AC 4: the register can not name a site that is never automated', () => {
  it('T-953 AC 4: the system list and the host table hold none of them', () => {
    expect(JSON.stringify([HIRING_SYSTEMS, TERMS_HOSTS])).not.toMatch(
      /linkedin|indeed|glassdoor/iu,
    );
  });
});
