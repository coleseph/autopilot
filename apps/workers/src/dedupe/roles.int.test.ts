/**
 * T-961 part 1 on real Postgres: roles follow the dedupe groups (AC 1's identity tests), merges and
 * splits keep history, the backfill and the dedupe pass never act on one group at once (design
 * section 9, condition 8), and the invariants hold after every case.
 */
import {
  backfillRolesBatch,
  refreshRole,
  mergeRoles,
  resolveRole,
  createRole,
  type DataAccess,
} from '@autopilot/db';
import {
  createTestDatabase,
  DATABASE_URL,
  TEST_TERMS_FLAGS,
  type TestDatabase,
  loginDataAccess,
} from '@autopilot/db/testing';
import { sql } from 'drizzle-orm';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it as vitestIt } from 'vitest';
import { runDedupePass } from './pass.js';
import { runRoleBackfill } from './role-backfill.js';

import { originIt } from '@autopilot/observability/testing';
import { currentOrigin } from '@autopilot/observability';

const it = originIt(vitestIt);
const TEXT = (n: number) =>
  Array.from(
    { length: 30 },
    (_, i) =>
      `Responsibility ${String((i * 7 + n) % 53)} covers service ${String((i * 11 + n) % 41)}.`,
  ).join(' ');

describe.skipIf(DATABASE_URL === undefined)('job roles (T-961 part 1)', () => {
  let tdb: TestDatabase;
  let data: DataAccess;
  let company: string;
  let ownBoard: string;
  let aggregatorBoard: string;
  const q = (text: string, params: unknown[] = []) => tdb.pool.query(text, params);
  const one = async <T>(text: string, params: unknown[] = []): Promise<T> =>
    (await q(text, params)).rows[0] as T;

  const job = async (o: {
    title: string;
    text: string;
    firstSeen: string;
    board?: string;
    closed?: string | null;
    duplicateOf?: string | null;
  }): Promise<string> =>
    (
      (
        await q(
          `INSERT INTO jobs (company_id, board_id, external_id, canonical_url, title, normalized_title,
                             location, description_text, first_seen_at, last_seen_at, closed_at, posted_at,
                             terms_flags, duplicate_of)
           VALUES ($1,$2,$3,'https://boards.greenhouse.io/acme/jobs/1',$4,$5,'Austin, TX',$6,
                   ($7)::timestamptz, ($7)::timestamptz, ($8)::timestamptz, ($7)::timestamptz, $9::jsonb, $10)
           RETURNING id`,
          [
            company,
            o.board ?? ownBoard,
            randomUUID(),
            o.title,
            o.title.toLowerCase(),
            o.text,
            o.firstSeen,
            o.closed ?? null,
            JSON.stringify(TEST_TERMS_FLAGS),
            o.duplicateOf ?? null,
          ],
        )
      ).rows[0] as { id: string }
    ).id;
  const roleOf = async (id: string) =>
    (await one<{ role_id: string | null }>('SELECT role_id FROM jobs WHERE id = $1', [id])).role_id;
  const events = async (roleId: string) =>
    (
      await q(
        'SELECT kind, other_role_id, other_job_id FROM job_role_events WHERE role_id = $1 ORDER BY id',
        [roleId],
      )
    ).rows as { kind: string; other_role_id: string | null; other_job_id: string | null }[];

  /** The invariants of design section 6: they run after every case. */
  const invariants = async () => {
    const wrongRole = await q(`
      WITH RECURSIVE r(id, root) AS (
        SELECT id, id FROM jobs WHERE duplicate_of IS NULL
        UNION ALL SELECT j.id, r.root FROM jobs j JOIN r ON j.duplicate_of = r.id)
      SELECT j.id FROM jobs j JOIN r ON r.id = j.id JOIN jobs rt ON rt.id = r.root
      WHERE j.role_id IS DISTINCT FROM rt.role_id`);
    expect(wrongRole.rows).toEqual([]);
    const chains = await q(
      `SELECT a.id FROM job_roles a JOIN job_roles b ON a.merged_into = b.id WHERE b.merged_into IS NOT NULL`,
    );
    expect(chains.rows).toEqual([]);
    const onMerged = await q(
      `SELECT j.id FROM jobs j JOIN job_roles r ON r.id = j.role_id WHERE r.merged_into IS NOT NULL`,
    );
    expect(onMerged.rows).toEqual([]);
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
    ownBoard = (
      (
        await q(
          `INSERT INTO company_boards (ats, slug, company_id) VALUES ('greenhouse','acme',$1) RETURNING id`,
          [company],
        )
      ).rows[0] as { id: string }
    ).id;
    aggregatorBoard = (
      (
        await q(
          `INSERT INTO company_boards (ats, slug, company_id) VALUES ('the_muse','muse',$1) RETURNING id`,
          [company],
        )
      ).rows[0] as { id: string }
    ).id;
  });
  afterAll(async () => {
    await data.close();
    await tdb.drop();
  });

  it('T-961 AC 1: three copies of one role share one role id, and the company board copy is primary', async () => {
    const aggregator = await job({
      title: 'Platform Engineer',
      text: TEXT(300),
      firstSeen: '2026-12-01T00:00:00Z',
      board: aggregatorBoard,
    });
    const onSite = await job({
      title: 'Platform Engineer',
      text: TEXT(300),
      firstSeen: '2026-12-02T00:00:00Z',
    });
    const repost = await job({
      title: 'Platform Engineer',
      text: `${TEXT(300)} Apply soon.`,
      firstSeen: '2026-12-03T00:00:00Z',
    });
    await runDedupePass(data);
    const role = await roleOf(aggregator);
    expect(role).not.toBeNull();
    expect(await roleOf(onSite)).toBe(role);
    expect(await roleOf(repost)).toBe(role);
    const r = await one<{ open: boolean; primary_job_id: string }>(
      'SELECT open, primary_job_id FROM job_roles WHERE id = $1',
      [role],
    );
    expect(r.open).toBe(true);
    // The company's own copies outrank the aggregator copy that was seen first; the newer one wins the tie.
    expect(r.primary_job_id).toBe(repost);
    expect((await events(role as string)).map((e) => e.kind)[0]).toBe('created');
    await invariants();
  });

  it('T-961 AC 1: an older posting fingerprinted later takes over as root and the role id does not change', async () => {
    const newer = await job({
      title: 'Data Engineer',
      text: TEXT(310),
      firstSeen: '2026-12-05T00:00:00Z',
    });
    const copy = await job({
      title: 'Data Engineer',
      text: `${TEXT(310)} Hybrid.`,
      firstSeen: '2026-12-06T00:00:00Z',
    });
    await runDedupePass(data);
    const before = await roleOf(newer);
    expect(before).not.toBeNull();
    expect(await roleOf(copy)).toBe(before);
    const older = await job({
      title: 'Data Engineer',
      text: `${TEXT(310)} Remote ok.`,
      firstSeen: '2026-12-01T00:00:00Z',
    });
    await runDedupePass(data);
    expect(
      (await one<{ duplicate_of: string }>('SELECT duplicate_of FROM jobs WHERE id = $1', [newer]))
        .duplicate_of,
    ).toBe(older);
    expect(await roleOf(older)).toBe(before);
    expect(await roleOf(newer)).toBe(before);
    expect(await roleOf(copy)).toBe(before);
    await invariants();
  });

  it('T-961 AC 1: merging two roles keeps the first, closes the other, and the old id resolves to the survivor', async () => {
    const a = await job({ title: 'Merge A', text: TEXT(320), firstSeen: '2026-12-01T00:00:00Z' });
    const b = await job({ title: 'Merge B', text: TEXT(321), firstSeen: '2026-12-01T00:00:00Z' });
    const c = await job({ title: 'Merge C', text: TEXT(322), firstSeen: '2026-12-01T00:00:00Z' });
    const { first, second, third } = await data.withSystemTx(
      { scope: 'discovery', reason: 'test merge', trace: currentOrigin() },
      async (tx) => {
        const trace = currentOrigin().traceId;
        const x = await createRole(tx, { jobId: a, traceId: trace, reason: 'test' });
        const y = await createRole(tx, { jobId: b, traceId: trace, reason: 'test' });
        const z = await createRole(tx, { jobId: c, traceId: trace, reason: 'test' });
        await tx.execute(sqlUpdate(a, x));
        await tx.execute(sqlUpdate(b, y));
        await tx.execute(sqlUpdate(c, z));
        await mergeRoles(tx, { survivor: y, losers: [z], reason: 'test', traceId: trace });
        // x is merged into y after z already points at y: nothing may form a chain.
        await mergeRoles(tx, { survivor: y, losers: [x], reason: 'test', traceId: trace });
        return { first: x, second: y, third: z };
      },
    );
    const resolved = await data.withSystemTx(
      { scope: 'discovery', reason: 'test resolve', trace: currentOrigin() },
      async (tx) => [
        await resolveRole(tx, first),
        await resolveRole(tx, third),
        await resolveRole(tx, second),
      ],
    );
    expect(resolved).toEqual([second, second, second]);
    expect(await roleOf(a)).toBe(second);
    expect(await roleOf(c)).toBe(second);
    const merged = await one<{ open: boolean; merged_into: string }>(
      'SELECT open, merged_into FROM job_roles WHERE id = $1',
      [first],
    );
    expect(merged).toEqual({ open: false, merged_into: second });
    expect((await events(first)).map((e) => e.kind)).toContain('merged');
    await invariants();
  });

  it('a copy whose text changes until it matches nothing leaves its group in a new role that remembers where it came from', async () => {
    const root = await job({
      title: 'Support Engineer',
      text: TEXT(330),
      firstSeen: '2026-12-01T00:00:00Z',
    });
    const copy = await job({
      title: 'Support Engineer',
      text: `${TEXT(330)} Nights.`,
      firstSeen: '2026-12-02T00:00:00Z',
    });
    await runDedupePass(data);
    const old = await roleOf(root);
    expect(await roleOf(copy)).toBe(old);
    await q(
      `UPDATE jobs SET title = 'Cook', normalized_title = 'cook', description_text = $2, dedupe_fingerprint = NULL WHERE id = $1`,
      [copy, TEXT(999)],
    );
    await runDedupePass(data);
    const fresh = await roleOf(copy);
    expect(fresh).not.toBeNull();
    expect(fresh).not.toBe(old);
    expect(await roleOf(root)).toBe(old);
    expect(
      (await one<{ split_from: string }>('SELECT split_from FROM job_roles WHERE id = $1', [fresh]))
        .split_from,
    ).toBe(old);
    expect((await events(fresh as string)).map((e) => e.kind)).toContain('split');
    await invariants();
  });

  it('the role closes when its company copy closes, even though an aggregator copy is still open (D3)', async () => {
    const aggregator = await job({
      title: 'Closing Role',
      text: TEXT(340),
      firstSeen: '2026-12-01T00:00:00Z',
      board: aggregatorBoard,
    });
    const onSite = await job({
      title: 'Closing Role',
      text: TEXT(340),
      firstSeen: '2026-12-02T00:00:00Z',
    });
    await runDedupePass(data);
    const role = (await roleOf(onSite)) as string;
    expect(
      (await one<{ open: boolean }>('SELECT open FROM job_roles WHERE id = $1', [role])).open,
    ).toBe(true);
    await q('UPDATE jobs SET closed_at = now() WHERE id = $1', [onSite]);
    await data.withSystemTx(
      { scope: 'discovery', reason: 'test refresh', trace: currentOrigin() },
      (tx) => refreshRole(tx, { roleId: role, reason: 'closed', traceId: currentOrigin().traceId }),
    );
    expect(
      (await one<{ open: boolean }>('SELECT open FROM job_roles WHERE id = $1', [role])).open,
    ).toBe(false);
    expect((await events(role)).map((e) => e.kind)).toContain('closed');
    expect(
      (
        await one<{ closed_at: Date | null }>('SELECT closed_at FROM jobs WHERE id = $1', [
          aggregator,
        ])
      ).closed_at,
    ).toBeNull();
  });

  it('the backfill gives every group one role and every posting a tier, and a second run does nothing', async () => {
    const root = await job({
      title: 'Legacy Role',
      text: TEXT(350),
      firstSeen: '2026-11-01T00:00:00Z',
    });
    const copy = await job({
      title: 'Legacy Role',
      text: TEXT(350),
      firstSeen: '2026-11-02T00:00:00Z',
      board: aggregatorBoard,
      duplicateOf: root,
    });
    const closedCopy = await job({
      title: 'Legacy Role',
      text: TEXT(350),
      firstSeen: '2026-11-03T00:00:00Z',
      closed: '2026-11-10T00:00:00Z',
      duplicateOf: copy,
    });
    const alone = await job({
      title: 'Lonely Role',
      text: TEXT(351),
      firstSeen: '2026-11-01T00:00:00Z',
    });
    const first = await runRoleBackfill(data);
    expect(first.remaining).toBe(0);
    expect(first.roots).toBeGreaterThanOrEqual(2);
    const role = await roleOf(root);
    expect(role).not.toBeNull();
    expect(await roleOf(copy)).toBe(role);
    expect(await roleOf(closedCopy)).toBe(role);
    expect(await roleOf(alone)).not.toBe(role);
    const tiers = await q('SELECT id, source_tier FROM jobs WHERE id = ANY($1::uuid[])', [
      [root, copy, closedCopy],
    ]);
    const tierOf = (id: string) =>
      (tiers.rows as { id: string; source_tier: string }[]).find((r) => r.id === id)?.source_tier;
    expect(tierOf(root)).toBe('company_site');
    expect(tierOf(copy)).toBe('job_board');
    const again = await runRoleBackfill(data);
    expect(again).toMatchObject({ roots: 0, remaining: 0 });
    await invariants();
  });

  it('the backfill and the dedupe pass can run at the same time without breaking a group', async () => {
    const roots: string[] = [];
    for (let i = 0; i < 12; i += 1) {
      const root = await job({
        title: `Race ${String(i)}`,
        text: TEXT(400 + i),
        firstSeen: '2026-10-01T00:00:00Z',
      });
      roots.push(root);
      await job({
        title: `Race ${String(i)}`,
        text: TEXT(400 + i),
        firstSeen: '2026-10-02T00:00:00Z',
        duplicateOf: root,
      });
    }
    // New, unfingerprinted candidates for the pass, repeating some of the same groups' text.
    for (let i = 0; i < 12; i += 1) {
      await job({
        title: `Race ${String(i)}`,
        text: `${TEXT(400 + i)} Extra.`,
        firstSeen: '2026-10-03T00:00:00Z',
      });
    }
    await Promise.all([
      runRoleBackfill(data, { batch: 3 }),
      runDedupePass(data),
      runRoleBackfill(data, { batch: 5 }),
    ]);
    await runRoleBackfill(data);
    const missing = await one<{ n: number }>(
      'SELECT count(*)::int AS n FROM jobs WHERE role_id IS NULL',
    );
    expect(missing.n).toBe(0);
    await invariants();
  });

  it('role history cannot be changed or removed', async () => {
    const id = (await one<{ id: string }>('SELECT id FROM job_role_events LIMIT 1')).id;
    await expect(q(`UPDATE job_role_events SET reason = 'x' WHERE id = $1`, [id])).rejects.toThrow(
      /append-only/,
    );
    await expect(q('DELETE FROM job_role_events WHERE id = $1', [id])).rejects.toThrow(
      /append-only/,
    );
  });

  it('a batch of the backfill with no roots left returns zero', async () => {
    const n = await data.withSystemTx(
      { scope: 'discovery', reason: 'test batch', trace: currentOrigin() },
      (tx) => backfillRolesBatch(tx, { limit: 10, traceId: currentOrigin().traceId }),
    );
    expect(n).toBe(0);
  });
});

function sqlUpdate(jobId: string, roleId: string) {
  return sql`UPDATE jobs SET role_id = ${roleId} WHERE id = ${jobId}`;
}
