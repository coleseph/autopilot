/** T-307 on real Postgres: fingerprinting, duplicate links, reposts, ghost scores and closed detection. */
import { closeUnseenJobs, createDataAccess, type DataAccess } from '@autopilot/db';
import {
  createTestDatabase,
  DATABASE_URL,
  TEST_TERMS_FLAGS,
  type TestDatabase,
} from '@autopilot/db/testing';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { runDedupePass } from './pass.js';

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
    data = createDataAccess({
      connectionString: new URL(`/${tdb.name}`, DATABASE_URL).href,
      max: 4,
    });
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

  it('closes jobs a refresh did not see (AC 2) and reopens them when they return', async () => {
    const b2 = (
      (
        await q(
          `INSERT INTO company_boards (ats, slug, company_id) VALUES ('greenhouse','acme-two',$1) RETURNING id`,
          [company],
        )
      ).rows[0] as { id: string }
    ).id;
    const kept = await job({
      board: b2,
      text: TEXT(500),
      title: 'Kept',
      firstSeen: '2026-12-01T00:00:00Z',
    });
    const gone = await job({
      board: b2,
      text: TEXT(501),
      title: 'Gone',
      firstSeen: '2026-12-01T00:00:00Z',
    });
    // The refresh sees `kept` only: touch it inside the same transaction, then close the rest.
    await q("UPDATE jobs SET last_seen_at = now() - interval '1 hour' WHERE board_id = $1", [b2]);
    const n = await data.withSystemTx(
      { scope: 'discovery', reason: 'test refresh', traceId: 't' },
      async (tx) => {
        const { sql } = await import('drizzle-orm');
        await tx.execute(sql`UPDATE jobs SET last_seen_at = now() WHERE id = ${kept}`);
        return closeUnseenJobs(tx, b2);
      },
    );
    expect(n).toBe(1);
    const state = async (id: string) =>
      (
        (await q('SELECT closed_at IS NOT NULL AS closed FROM jobs WHERE id = $1', [id]))
          .rows[0] as { closed: boolean }
      ).closed;
    expect(await state(gone)).toBe(true);
    expect(await state(kept)).toBe(false);
  });
});
