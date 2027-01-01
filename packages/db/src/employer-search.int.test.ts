/**
 * T-975 part 2 (docs/design/T-975.md D4, D6, D7): the employer search. Tests 3 (k = 10 live, blocked
 * cards do not count, no negative filters, the 41st filter set), 4 (a blocked company's claimer, a
 * verified-domain holder and a work e-mail on the blocked domain all get nothing), 7 (ids differ
 * between organisations and with the key) and the attacker half of 6.
 */
import { randomBytes, randomUUID } from 'node:crypto';
import type pg from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createTestDatabase, DATABASE_URL, type TestDatabase } from './__tests__/db.js';

const DENIED = '42501';
const INVALID = '22023';
const BUDGET = '54000';
const KEY = randomBytes(32);
const FAMILY = randomUUID();

describe.skipIf(DATABASE_URL === undefined)('T-975 part 2: employer search', () => {
  let db: TestDatabase;
  let admin: pg.Pool;
  let employer: pg.Client;
  let n = 0;
  let user: string;
  let org: string;
  const acmeId = randomUUID();

  beforeAll(async () => {
    db = await createTestDatabase();
    admin = db.pool;
    employer = new (await import('pg')).default.Client({
      connectionString: await db.loginUrl('employer'),
    });
    await employer.connect();
    await admin.query(
      `INSERT INTO companies (id, name, normalized_name, domain) VALUES ($1, 'Acme', 'acme', 'acme.com')`,
      [acmeId],
    );
  });
  afterAll(async () => {
    await employer.end();
    await db.drop();
  });
  beforeEach(async () => {
    await admin.query(
      'TRUNCATE shared_candidate_cards, employer_domain_claims, employer_memberships, employer_orgs, employer_users CASCADE',
    );
    ({ user, org } = await employerOrg('agency.example', 'owner'));
  });

  async function employerOrg(
    emailDomain: string,
    role: string,
    status = 'verified',
    domains: string[] = [],
  ) {
    const u = randomUUID();
    const o = randomUUID();
    await admin.query(`INSERT INTO employer_users (id, provider_sub, email) VALUES ($1, $2, $3)`, [
      u,
      `sub-${u}`,
      `r${n++}@${emailDomain}`,
    ]);
    await admin.query(
      `INSERT INTO employer_orgs (id, name, created_by, verification_status) VALUES ($1, $2, $3, $4)`,
      [o, `Org ${o}`, u, status],
    );
    await admin.query(
      `INSERT INTO employer_memberships (org_id, employer_user_id, role) VALUES ($1, $2, $3)`,
      [o, u, role],
    );
    for (const d of domains)
      await admin.query(
        `INSERT INTO employer_domain_claims (org_id, domain, method, token_hash, status, expires_at, verified_at)
         VALUES ($1, $2, 'dns', $3, 'verified', now() + interval '14 days', now())`,
        [o, d, randomBytes(32)],
      );
    return { user: u, org: o };
  }

  async function cards(
    count: number,
    extra: {
      blockedDomains?: string[];
      blockedCompanies?: string[];
      visible?: boolean;
      expires?: string;
      skills?: string[];
      region?: string;
    } = {},
  ) {
    for (let i = 0; i < count; i++)
      await admin.query(
        `INSERT INTO shared_candidate_cards (card_id, role_family_id, level_band, skill_keys, region_code, work_modes, active_this_month,
                                             visible, expires_at, blocked_company_ids, blocked_domains)
         VALUES ($1, $2, 'senior', $3, $4, ARRAY['remote'], $5, $6, now() + $7::interval, $8::uuid[], $9::text[])`,
        [
          randomUUID(),
          FAMILY,
          extra.skills ?? ['python'],
          extra.region ?? 'US/TX',
          i % 2 === 0,
          extra.visible ?? true,
          extra.expires ?? '30 days',
          extra.blockedCompanies ?? [],
          extra.blockedDomains ?? [],
        ],
      );
  }

  const search = async (
    who: { user: string; org: string } | null,
    filters: unknown,
    opts: { key?: Buffer; page?: number } = {},
  ) => {
    await employer.query('BEGIN');
    try {
      if (who !== null) {
        await employer.query(
          `SELECT set_config('app.employer_user_id', $1, true), set_config('app.employer_org_id', $2, true)`,
          [who.user, who.org],
        );
      }
      const res = await employer.query<{
        r: { countBucket: string; page: number; cards: { id: string }[] };
      }>('SELECT employer_search_cards($1, $2::jsonb, $3, $4) AS r', [
        opts.key ?? KEY,
        JSON.stringify(filters),
        opts.page ?? 0,
        'trace:t975-search',
      ]);
      await employer.query('COMMIT');
      return { ok: res.rows[0]?.r, code: null as string | null };
    } catch (err) {
      await employer.query('ROLLBACK');
      return { ok: undefined, code: (err as { code?: string }).code ?? 'unknown' };
    }
  };
  const me = () => ({ user, org });
  const F = () => ({ roleFamilies: [FAMILY] });

  it('T-975 AC 3: 10 live matches return cards, 9 return none and only the bucket', async () => {
    await cards(9);
    expect((await search(me(), F())).ok).toMatchObject({ countBucket: 'under_10', cards: [] });
    await cards(1);
    const r = (await search(me(), F())).ok;
    expect(r?.countBucket).toBe('10_24');
    expect(r?.cards).toHaveLength(10);
    expect(Object.keys(r?.cards[0] ?? {}).sort()).toEqual([
      'activeThisMonth',
      'id',
      'levelBand',
      'region',
      'relocationOk',
      'roleFamilyId',
      'skills',
      'workModes',
    ]);
  });

  it('k is live: cards that are held back or expired never count', async () => {
    await cards(6);
    await cards(6, { visible: false });
    await cards(6, { expires: '-1 minute' });
    expect((await search(me(), F())).ok).toMatchObject({ countBucket: 'under_10', cards: [] });
    await cards(4);
    expect((await search(me(), F())).ok?.cards).toHaveLength(10);
  });

  it('T-975 AC 3: with 12 matching and 3 blocked for this organisation the result is empty', async () => {
    await cards(9);
    await cards(3, { blockedDomains: ['agency.example'] });
    expect((await search(me(), F())).ok).toMatchObject({ countBucket: 'under_10', cards: [] });
    const other = await employerOrg('other.example', 'recruiter');
    expect((await search(other, F())).ok?.cards).toHaveLength(12);
  });

  it('T-975 AC 3: negative filters, unknown keys, empty and oversize filters, bad values and pages are refused', async () => {
    await cards(10);
    for (const bad of [
      { notSkills: ['python'] },
      { without: { skills: ['x'] } },
      {},
      { skills: [] },
      { skills: 'python' },
      { skills: Array.from({ length: 11 }, (_, i) => `skill ${String.fromCharCode(97 + i)}`) },
      { skills: ['acme.com'] },
      { skills: ['12345'] },
      { levelBands: ['intern'] },
      { roleFamilies: ['x'] },
      { regions: ['US//TX'] },
      { workModes: ['moon'] },
      { roleFamilies: [FAMILY, 5] },
    ])
      expect((await search(me(), bad)).code, JSON.stringify(bad)).toBe(INVALID);
    expect((await search(me(), F(), { page: 40 })).code).toBe(INVALID);
    expect((await search(me(), F(), { key: Buffer.from('short') })).code).toBe(INVALID);
  });

  it('T-975 AC 3: the 41st distinct filter set in a day is refused; a repeated set is not', async () => {
    await cards(10);
    for (let i = 0; i < 40; i++)
      expect(
        (
          await search(me(), {
            skills: [`skill ${String.fromCharCode(97 + (i % 26))}${i < 26 ? '' : 'z'}`],
          })
        ).code,
      ).toBeNull();
    expect((await search(me(), { skills: ['one more'] })).code).toBe(BUDGET);
    expect((await search(me(), { skills: ['skill a'] })).code).toBeNull();
    const other = await employerOrg('other.example', 'owner');
    expect((await search(other, { skills: ['one more'] })).code).toBeNull();
  });

  it('only a verified organisation, and only an owner or recruiter, may search; nothing in the arguments names a user', async () => {
    await cards(10);
    const unverified = await employerOrg('x.example', 'owner', 'unverified');
    expect((await search(unverified, F())).code).toBe(DENIED);
    const viewer = await employerOrg('y.example', 'viewer');
    expect((await search(viewer, F())).code).toBe(DENIED);
    // Another user's id in the settings does not make a non-member a member.
    expect((await search({ user: viewer.user, org }, F())).code).toBe(DENIED);
    expect((await search(null, F())).code).toBe(DENIED);
    expect((await search(me(), F())).code).toBeNull();
    const a = await admin.query<{ employer_user_id: string; org_id: string; action: string }>(
      `SELECT employer_user_id, org_id, action FROM employer_audit_events WHERE action = 'visibility.search' AND org_id = $1`,
      [org],
    );
    expect(a.rows).toEqual([{ employer_user_id: user, org_id: org, action: 'visibility.search' }]);
  });

  it('T-975 AC 4: a blocked company gets nothing, by claim, by verified domain and by the searcher’s work e-mail', async () => {
    await cards(12, { blockedCompanies: [acmeId], blockedDomains: ['acme.com'] });
    const claimer = await employerOrg('x.example', 'owner', 'verified', ['acme.com']);
    expect((await search(claimer, F())).ok).toMatchObject({ countBucket: 'under_10', cards: [] });
    const sub = await employerOrg('x.example', 'owner', 'verified', ['jobs.acme.com']);
    expect((await search(sub, F())).ok?.cards).toEqual([]);
    const viaEmail = await employerOrg('agency.example', 'recruiter');
    await admin.query(`UPDATE employer_users SET email = 'jo@careers.acme.com' WHERE id = $1`, [
      viaEmail.user,
    ]);
    expect((await search(viaEmail, F())).ok?.cards).toEqual([]);
    expect((await search(me(), F())).ok?.cards).toHaveLength(12);
    const lookalike = await employerOrg('notacme.com', 'owner', 'verified', ['notacme.com']);
    expect((await search(lookalike, F())).ok?.cards).toHaveLength(12);
  });

  it('test 7: ids differ between organisations, hold for one organisation and change with the key', async () => {
    await cards(12);
    const other = await employerOrg('other.example', 'owner');
    const ids = async (who: { user: string; org: string }, key = KEY) =>
      ((await search(who, F(), { key })).ok?.cards ?? []).map((c) => c.id).sort();
    const mine = await ids(me());
    expect(mine).toHaveLength(12);
    expect(await ids(me())).toEqual(mine);
    const theirs = await ids(other);
    expect(theirs.filter((i) => mine.includes(i))).toEqual([]);
    expect((await ids(me(), randomBytes(32))).filter((i) => mine.includes(i))).toEqual([]);
    const stored = await admin.query<{ card_id: string }>(
      'SELECT card_id FROM shared_candidate_cards',
    );
    for (const r of stored.rows) expect([...mine, ...theirs]).not.toContain(r.card_id);
  });

  it('test 6, the attacker: no allowed filter set the attacker can afford returns fewer than 10 cards or isolates a person', async () => {
    // A population in which the target sits in a small corner: 5 cards share its skills and region.
    await cards(40, { skills: ['python', 'sql'], region: 'US/CA' });
    await cards(5, { skills: ['rust', 'sql', 'kafka'], region: 'US/WA' });
    const tries: object[] = [];
    for (const skills of [['rust'], ['rust', 'sql'], ['rust', 'sql', 'kafka'], ['kafka'], ['sql']])
      for (const regions of [undefined, ['US/WA'], ['US'], ['US/CA']])
        tries.push({
          roleFamilies: [FAMILY],
          levelBands: ['senior'],
          skills,
          ...(regions ? { regions } : {}),
        });
    const seen: number[] = [];
    for (const f of tries.slice(0, 40)) {
      const r = (await search(me(), f)).ok;
      expect(r).toBeDefined();
      const size = r?.cards.length ?? 0;
      seen.push(size);
      expect(size === 0 || size >= 10, JSON.stringify(f)).toBe(true);
      if (JSON.stringify(f).includes('rust')) expect(size).toBe(0);
    }
    expect(seen.some((s) => s >= 10)).toBe(true);
  });
});
