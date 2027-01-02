/**
 * T-854 part 3b on real Postgres, through the app role's grants and row security: a person who chose
 * a stage sees the roles of the kinds that stage prefers first when they just browse (AC 1), and
 * nobody else's order moves: no stage, a stage that prefers nothing, a sort they asked for, or a
 * graduation month alone.
 */
import { type JobSearchPort, type JobSearchQuery } from '@autopilot/contracts';
import { backfillRolesBatch, type DataAccess } from '@autopilot/db';
import {
  createTestDatabase,
  DATABASE_URL,
  TEST_TERMS_FLAGS,
  type TestDatabase,
  loginDataAccess,
} from '@autopilot/db/testing';
import { currentOrigin } from '@autopilot/observability';
import { randomUUID } from 'node:crypto';
import { originHook, originIt } from '@autopilot/observability/testing';
import { afterAll, beforeAll, describe, expect, it as vitestIt } from 'vitest';
import { createJobSearchService } from './service.js';

const it = originIt(vitestIt);
const KEYS = { cursor: Buffer.alloc(32, 7), filter: Buffer.alloc(32, 9) };

describe.skipIf(DATABASE_URL === undefined)('search order by stage (T-854 part 3b)', () => {
  let tdb: TestDatabase;
  let app: DataAccess;
  let worker: DataAccess;
  let svc: JobSearchPort;
  let board: string;
  let company: string;
  const byTitle = new Map<string, string>();
  const q = <T extends object = Record<string, unknown>>(text: string, args: unknown[] = []) =>
    tdb.pool.query<T>(text, args);
  const id = async (text: string, args: unknown[] = []) =>
    (await q<{ id: string }>(text, args)).rows[0]?.id ?? '';
  let n = 0;

  const user = async (stage: string | null, graduation: string | null = null) => {
    const u = randomUUID();
    await q('INSERT INTO users (id, workos_user_id, email) VALUES ($1, $2, $3)', [
      u,
      `w_${u.slice(0, 8)}`,
      `${u.slice(0, 8)}@x.test`,
    ]);
    const profile = await id(
      `INSERT INTO profiles (user_id, name, is_default) VALUES ($1, 'Main', true) RETURNING id`,
      [u],
    );
    await q(
      `INSERT INTO profile_preferences (user_id, profile_id, career_stage, graduation_month)
       VALUES ($1, $2, $3, $4)`,
      [u, profile, stage, graduation],
    );
    return u;
  };
  const job = async (title: string, daysAgo: number, kind: string | null, tooMuch = false) => {
    const jobId = await id(
      `INSERT INTO jobs (company_id, board_id, external_id, title, normalized_title, location,
                         description_text, comp_currency, first_seen_at, last_seen_at, posted_at,
                         terms_flags, content_changed_at, canonical_url,
                         early_career_kind, early_career_asked_too_much)
       VALUES ($1, $2, $3, $4, lower($4), 'Austin, TX', 'We build robots for factories.', 'USD',
               now() - make_interval(secs => $5), now(), now() - make_interval(secs => $5),
               $6::jsonb, now(), $7, $8, $9)
       RETURNING id`,
      [
        company,
        board,
        randomUUID(),
        title,
        daysAgo * 86_400 + n++,
        JSON.stringify(TEST_TERMS_FLAGS),
        `https://boards.example/${randomUUID()}`,
        kind,
        kind === null ? null : tooMuch,
      ],
    );
    byTitle.set(title, jobId);
    return jobId;
  };
  const backfill = async () => {
    for (;;) {
      const done = await worker.withSystemTx(
        { scope: 'discovery', reason: 'test', trace: currentOrigin() },
        (t) => backfillRolesBatch(t, { limit: 200, traceId: currentOrigin().traceId }),
      );
      if (done === 0) return;
    }
  };
  const titlesOf = async (u: string, input: JobSearchQuery = {}, limit = 50) => {
    const out: string[] = [];
    let cursor: string | undefined;
    do {
      const page = await app.withUserTx(u, (tx) =>
        svc.search({ ...input, limit, ...(cursor ? { cursor } : {}) }, { userId: u, tx }),
      );
      out.push(...page.results.map((r) => r.title));
      cursor = page.next ?? undefined;
    } while (cursor !== undefined);
    return out;
  };

  beforeAll(
    originHook(async () => {
      tdb = await createTestDatabase();
      app = await loginDataAccess(tdb, 'app');
      worker = await loginDataAccess(tdb, 'worker', { max: 4 });
      svc = createJobSearchService(KEYS);
      company = await id(`INSERT INTO companies (name) VALUES ('Acme Robotics') RETURNING id`);
      board = await id(
        `INSERT INTO company_boards (ats, slug, company_id, confirmed_via) VALUES ('greenhouse','acme',$1,'import') RETURNING id`,
        [company],
      );
      // Eight experienced roles, newest of all; then the early-career ones, older.
      for (let i = 0; i < 8; i++) await job(`Staff Engineer ${i}`, 1, null);
      await job('Summer Intern', 20, 'internship');
      await job('Robotics Co-op', 21, 'co_op');
      await job('Junior Welder', 22, 'entry_level');
      await job('Junior Welder Five Years', 2, 'entry_level', true);
      await job('Graduate Programme', 5, 'graduate_program');
      await job('Winter Intern', 40, 'internship');
      await backfill();
    }),
  );
  afterAll(async () => {
    await app.close();
    await worker.close();
    await tdb.drop();
  });

  it('T-854 AC 1: a student browsing sees internships, then co-ops and honest entry-level roles, first', async () => {
    const s = await user('student');
    const order = await titlesOf(s);
    expect(order.slice(0, 4)).toEqual([
      'Summer Intern',
      'Winter Intern',
      'Robotics Co-op',
      'Junior Welder',
    ]);
    // An entry-level role that asks for five years does not lead; it still shows.
    expect(order.indexOf('Junior Welder Five Years')).toBeGreaterThan(3);
    expect(order).toHaveLength(14);
  });

  it('T-854 AC 1: a recent graduate sees graduate programmes first, and paging keeps the order', async () => {
    const g = await user('recent_graduate');
    expect((await titlesOf(g)).slice(0, 2)).toEqual(['Graduate Programme', 'Junior Welder']);
    // The same list page by page (three to a page) is the same list.
    expect(await titlesOf(g, {}, 3)).toEqual(await titlesOf(g, {}, 50));
  });

  it('T-854 AC 1: nobody else, and nobody who asked for an order, is reordered', async () => {
    const newest = await titlesOf(await user(null), {}, 50);
    expect(newest.slice(0, 8).every((t) => t.startsWith('Staff Engineer'))).toBe(true);
    // A stage that prefers nothing, and a graduation month with no stage, change nothing.
    expect(await titlesOf(await user('working'))).toEqual(newest);
    expect(await titlesOf(await user(null, '2027-05'))).toEqual(newest);
    // A student who asks for newest gets newest.
    expect(await titlesOf(await user('student'), { sort: 'newest' })).toEqual(newest);
    // A student who searches words gets the words' order (relevance), not the stage order.
    const words = await titlesOf(await user('student'), { q: 'intern' });
    expect(words).toContain('Summer Intern');
  });
});
