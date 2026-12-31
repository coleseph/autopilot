/** T-307 on real Postgres: fingerprinting, duplicate links, reposts, ghost scores and closed detection. */
import { type DataAccess } from '@autopilot/db';
import {
  createTestDatabase,
  DATABASE_URL,
  TEST_TERMS_FLAGS,
  type TestDatabase,
  loginDataAccess,
} from '@autopilot/db/testing';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it as vitestIt } from 'vitest';
import { runDedupePass } from './pass.js';

import { originIt } from '@autopilot/observability/testing';

const it = originIt(vitestIt);
const TEXT = (n: number) =>
  Array.from(
    { length: 30 },
    (_, i) =>
      `Responsibility ${String((i * 7 + n) % 53)} covers service ${String((i * 11 + n) % 41)}.`,
  ).join(' ');

describe.skipIf(DATABASE_URL === undefined)('dedupe pass (T-307)', () => {
  let tdb: TestDatabase;
  let data: DataAccess;
  let company: string;
  let board: string;
  const q = (text: string, params: unknown[] = []) => tdb.pool.query(text, params);
  const job = async (o: {
    title?: string;
    location?: string;
    text?: string;
    url?: string;
    firstSeen?: string;
    closed?: string | null;
    board?: string;
  }): Promise<string> =>
    (
      (
        await q(
          `INSERT INTO jobs (company_id, board_id, external_id, canonical_url, title, normalized_title,
                             location, description_text, first_seen_at, last_seen_at, closed_at, posted_at, terms_flags)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8, ($9)::timestamptz, ($9)::timestamptz, ($10)::timestamptz, ($9)::timestamptz, $11::jsonb)
           RETURNING id`,
          [
            company,
            o.board ?? board,
            randomUUID(),
            o.url ?? 'https://boards.greenhouse.io/acme/jobs/1',
            o.title ?? 'Senior Backend Engineer',
            (o.title ?? 'Senior Backend Engineer').toLowerCase(),
            o.location ?? 'Austin, TX',
            o.text ?? TEXT(1),
            o.firstSeen ?? new Date().toISOString(),
            o.closed ?? null,
            JSON.stringify(TEST_TERMS_FLAGS),
          ],
        )
      ).rows[0] as { id: string }
    ).id;
  const row = async (id: string) =>
    (
      await q(
        'SELECT duplicate_of, repost_count, ghost_score, ghost_reasons, dedupe_fingerprint FROM jobs WHERE id = $1',
        [id],
      )
    ).rows[0] as {
      duplicate_of: string | null;
      repost_count: number;
      ghost_score: number;
      ghost_reasons: string[];
      dedupe_fingerprint: string | null;
    };

  beforeAll(async () => {
    tdb = await createTestDatabase();
    data = await loginDataAccess(tdb, 'worker', { max: 4 });
    company = (
      (
        await q(
          `INSERT INTO companies (name, domain) VALUES ('Acme Robotics, Inc.','acme.com') RETURNING id`,
        )
      ).rows[0] as { id: string }
    ).id;
    board = (
      (
        await q(
          `INSERT INTO company_boards (ats, slug, company_id) VALUES ('greenhouse','acme',$1) RETURNING id`,
          [company],
        )
      ).rows[0] as { id: string }
    ).id;
  });
  afterAll(async () => {
    await data.close();
    await tdb.drop();
  });

  it('fingerprints a normalized job and scores a fresh trusted posting as live', async () => {
    const id = await job({ text: TEXT(100) });
    const s = await runDedupePass(data);
    expect(s.fingerprinted).toBeGreaterThanOrEqual(1);
    const r = await row(id);
    expect(r.dedupe_fingerprint).toMatch(/^[0-9a-f]{16}:[0-9a-f]{16}$/);
    expect(r).toMatchObject({ duplicate_of: null, repost_count: 0, ghost_score: 0 });
  });

  it('links a newer open copy to the oldest posting, and never merges another location', async () => {
    const older = await job({
      text: TEXT(200),
      firstSeen: '2026-12-01T00:00:00Z',
      title: 'Staff Engineer',
    });
    const newer = await job({
      text: `${TEXT(200)} Apply soon.`,
      firstSeen: '2026-12-05T00:00:00Z',
      title: 'Staff Engineer',
    });
    const elsewhere = await job({
      text: TEXT(200),
      firstSeen: '2026-12-06T00:00:00Z',
      title: 'Staff Engineer',
      location: 'Denver, CO',
    });
    await runDedupePass(data);
    expect((await row(older)).duplicate_of).toBeNull();
    expect((await row(newer)).duplicate_of).toBe(older);
    expect((await row(elsewhere)).duplicate_of).toBeNull();
  });

  it("T-894 AC 2: a posting of an unconfirmed board is never a copy of the real company's posting, even under the same name", async () => {
    const same = TEXT(300);
    const real = await job({
      text: same,
      firstSeen: '2026-12-01T00:00:00Z',
      title: 'Principal Engineer',
    });
    await q("UPDATE company_boards SET confirmed_via = 'import' WHERE id = $1", [board]);
    const fakeCompany = (
      (await q(`INSERT INTO companies (name) VALUES ('Acme Robotics, Inc.') RETURNING id`))
        .rows[0] as { id: string }
    ).id;
    const fakeBoard = (
      (
        await q(
          `INSERT INTO company_boards (ats, slug, company_id) VALUES ('greenhouse','acme-typed',$1) RETURNING id`,
          [fakeCompany],
        )
      ).rows[0] as { id: string }
    ).id;
    const fake = await job({
      text: same,
      firstSeen: '2026-12-02T00:00:00Z',
      title: 'Principal Engineer',
      board: fakeBoard,
    });
    await q('UPDATE jobs SET company_id = $2 WHERE id = $1', [fake, fakeCompany]);
    const fakeToo = await job({
      text: same,
      firstSeen: '2026-12-03T00:00:00Z',
      title: 'Principal Engineer',
      board: fakeBoard,
    });
    await q('UPDATE jobs SET company_id = $2 WHERE id = $1', [fakeToo, fakeCompany]);
    await runDedupePass(data);
    expect((await row(real)).duplicate_of).toBeNull();
    expect((await row(fake)).duplicate_of).toBeNull();
    // Two postings of the same unconfirmed board are still copies of each other.
    expect((await row(fakeToo)).duplicate_of).toBe(fake);
    await q('UPDATE company_boards SET confirmed_via = NULL WHERE id = $1', [board]);
  });

  it('T-952: a third copy points at the original, never at another copy (no chains)', async () => {
    const root = await job({
      text: TEXT(250),
      firstSeen: '2026-12-01T00:00:00Z',
      title: 'QA Lead',
    });
    const second = await job({
      text: TEXT(250),
      firstSeen: '2026-12-02T00:00:00Z',
      title: 'QA Lead',
    });
    await runDedupePass(data);
    const third = await job({
      text: TEXT(250),
      firstSeen: '2026-12-03T00:00:00Z',
      title: 'QA Lead',
    });
    await runDedupePass(data);
    expect((await row(second)).duplicate_of).toBe(root);
    expect((await row(third)).duplicate_of).toBe(root);
    // Fingerprinted out of order: the oldest posting arrives last and the copies are repointed.
    const late = await job({ text: TEXT(260), firstSeen: '2026-12-09T00:00:00Z', title: 'PM' });
    const early = await job({ text: TEXT(260), firstSeen: '2026-12-04T00:00:00Z', title: 'PM' });
    await runDedupePass(data);
    const rows = [await row(late), await row(early)];
    expect(rows.map((r) => r.duplicate_of).filter((d) => d !== null)).toHaveLength(1);
    const target = rows.find((r) => r.duplicate_of !== null)?.duplicate_of;
    expect((await row(target as string)).duplicate_of).toBeNull();
  });

  it('T-824: an original read again after its text changed is never made a copy of itself', async () => {
    // Both arrive in one listing, so they were first seen at the same moment.
    const both = { firstSeen: '2026-12-03T00:00:00Z', title: 'Kernel Engineer' };
    const ids = [await job({ ...both, text: TEXT(400) }), await job({ ...both, text: TEXT(400) })];
    await runDedupePass(data);
    const rows = await Promise.all(ids.map(row));
    const at = rows.findIndex((r) => r.duplicate_of === null);
    const original = ids[at] as string;
    const copy = ids[1 - at] as string;
    expect((await row(copy)).duplicate_of).toBe(original);

    // What the crawl writes when the text of a stored posting changes.
    await q('UPDATE jobs SET description_text = $2, dedupe_fingerprint = NULL WHERE id = $1', [
      original,
      `${TEXT(400)} Apply soon.`,
    ]);
    expect(await runDedupePass(data)).toMatchObject({ fingerprinted: 1, setAside: 0 });
    expect(await row(original)).toMatchObject({ duplicate_of: null });
    expect((await row(original)).dedupe_fingerprint).not.toBeNull();
    expect((await row(copy)).duplicate_of).toBe(original);
  });

  /** What the crawl writes when the text of a stored posting changes. */
  const rewrite = (id: string, text: string) =>
    q('UPDATE jobs SET description_text = $2, dedupe_fingerprint = NULL WHERE id = $1', [id, text]);
  /** The links and roles of these jobs, after a pass that must not fail. */
  const settled = async (ids: readonly string[]) => {
    expect(await runDedupePass(data)).toMatchObject({ setAside: 0, drained: true });
    const res = await q('SELECT id, duplicate_of, role_id FROM jobs WHERE id = ANY($1::uuid[])', [
      ids,
    ]);
    const rows = res.rows as { id: string; duplicate_of: string | null; role_id: string }[];
    return ids.map((id) => {
      const found = rows.find((x) => x.id === id);
      if (found === undefined) throw new Error('no such job');
      return found;
    });
  };

  it('T-824: a copy stands on its own again when its original becomes a different job', async () => {
    const title = 'Compiler Engineer';
    const a = await job({ title, text: TEXT(500), firstSeen: '2026-12-01T00:00:00Z' });
    const b = await job({ title, text: TEXT(500), firstSeen: '2026-12-02T00:00:00Z' });
    const before = await settled([a, b]);
    expect(before.map((x) => x.duplicate_of)).toEqual([null, a]);
    await rewrite(
      a,
      'We look after a fleet of vans in the north and need somebody who likes rain.',
    );
    const after = await settled([a, b]);
    expect(after.map((x) => x.duplicate_of)).toEqual([null, null]);
    // The original keeps its role and the copy gets one of its own.
    expect(after[0]?.role_id).toBe(before[0]?.role_id);
    expect(after[1]?.role_id).not.toBe(before[0]?.role_id);
  });

  it('T-824: when an original becomes a copy, its copies never point at it, and no two jobs point at each other', async () => {
    const title = 'Database Engineer';
    const other = 'We look after a fleet of vans in the north and need somebody who likes rain.';
    const a = await job({ title, text: other, firstSeen: '2026-12-01T00:00:00Z' });
    const q1 = await job({ title, text: TEXT(600), firstSeen: '2026-12-02T00:00:00Z' });
    const p1 = await job({ title, text: TEXT(600), firstSeen: '2026-12-03T00:00:00Z' });
    expect((await settled([a, q1, p1])).map((x) => x.duplicate_of)).toEqual([null, null, q1]);
    await rewrite(q1, other);
    expect((await settled([a, q1, p1])).map((x) => x.duplicate_of)).toEqual([null, a, null]);
    // Now the oldest one becomes what the last one is.
    await rewrite(a, TEXT(600));
    expect((await settled([a, q1, p1])).map((x) => x.duplicate_of)).toEqual([null, null, a]);
  });

  it('T-824: an older posting that takes over an original takes its copies too', async () => {
    const title = 'Network Engineer';
    const b = await job({ title, text: TEXT(700), firstSeen: '2026-12-02T00:00:00Z' });
    const c = await job({ title, text: TEXT(700), firstSeen: '2026-12-03T00:00:00Z' });
    expect((await settled([b, c])).map((x) => x.duplicate_of)).toEqual([null, b]);
    // A copy whose text is a little too far from the newcomer's, though it is near its original's.
    await q(
      'UPDATE jobs SET dedupe_fingerprint = left(dedupe_fingerprint, 17) || $2 WHERE id = $1',
      [c, 'ffffffffffffffff'],
    );
    const a = await job({ title, text: TEXT(700), firstSeen: '2026-12-01T00:00:00Z' });
    const after = await settled([a, b, c]);
    expect(after.map((x) => x.duplicate_of)).toEqual([null, a, a]);
    expect(new Set(after.map((x) => x.role_id)).size).toBe(1);
  });

  it('counts a republished posting and raises its ghost score', async () => {
    const first = await job({
      text: TEXT(300),
      title: 'Data Engineer',
      firstSeen: '2026-06-01T00:00:00Z',
      closed: '2026-07-01T00:00:00Z',
    });
    const again = await job({
      text: TEXT(300),
      title: 'Data Engineer',
      firstSeen: '2026-12-10T00:00:00Z',
    });
    await runDedupePass(data, { now: () => new Date('2026-12-19T00:00:00Z') });
    expect((await row(first)).repost_count).toBe(0);
    const r = await row(again);
    expect(r.duplicate_of).toBeNull();
    expect(r.repost_count).toBe(1);
    expect(r.ghost_reasons).toContain('reposted');
    expect(r.ghost_score).toBeGreaterThan(0);
  });

  it('flags an apply link off the ATS and the company domain', async () => {
    const id = await job({
      text: TEXT(400),
      title: 'ML Engineer',
      url: 'https://acme-careers.attacker.test/apply',
    });
    await runDedupePass(data);
    const r = await row(id);
    expect(r.ghost_score).toBeGreaterThanOrEqual(0.8);
    expect(r.ghost_reasons).toContain('untrusted_apply_url');
    const own = await job({
      text: TEXT(401),
      title: 'SRE',
      url: 'https://careers.acme.com/jobs/9',
    });
    await runDedupePass(data);
    expect((await row(own)).ghost_score).toBe(0);
  });
});
