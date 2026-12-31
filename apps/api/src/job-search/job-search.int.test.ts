/**
 * T-961 part 3 on real Postgres, through the app role's grants and row security: one result per
 * role with every place it was posted (AC 1), paging that stays put while jobs arrive (AC 4), the
 * signed cursor, the radius lookup, and a ranking that is the same for everyone (D6).
 */
import {
  AppError,
  type JobSearchPort,
  type JobSearchQuery,
  type JobSearchResult,
} from '@autopilot/contracts';
import { backfillRolesBatch, mergeRoles, refreshRoleSearch, type DataAccess } from '@autopilot/db';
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
import { decodeCursor, encodeCursor } from './cursor.js';
import { createJobSearchService } from './service.js';

const it = originIt(vitestIt);

const KEYS = { cursor: Buffer.alloc(32, 7), filter: Buffer.alloc(32, 9) };
const A = randomUUID();
const B = randomUUID();

describe.skipIf(DATABASE_URL === undefined)('job search (T-961 part 3)', () => {
  let tdb: TestDatabase;
  let app: DataAccess;
  let worker: DataAccess;
  let company: string;
  let ownBoard: string;
  let museBoard: string;
  let svc: JobSearchPort;
  const q = <T extends object = Record<string, unknown>>(text: string, args: unknown[] = []) =>
    tdb.pool.query<T>(text, args);
  const id = async (text: string, args: unknown[] = []) =>
    (await q<{ id: string }>(text, args)).rows[0]?.id ?? '';
  let n = 0;

  const job = (o: {
    title: string;
    board?: string;
    description?: string;
    duplicateOf?: string;
    daysAgo?: number;
    pay?: number | null;
    location?: string;
    url?: string;
    remote?: string;
  }) =>
    id(
      `INSERT INTO jobs (company_id, board_id, external_id, title, normalized_title, location,
                         description_text, remote_type, comp_min, comp_max, comp_currency,
                         comp_period, comp_source, first_seen_at, last_seen_at, posted_at,
                         terms_flags, duplicate_of, content_changed_at, canonical_url)
       VALUES ($1, $2, $3, $4, lower($4), $11, $5, $12, $8, $8, 'USD', 'year',
               CASE WHEN $8::int IS NULL THEN NULL ELSE 'ats' END,
               now() - make_interval(secs => $9), now(), now() - make_interval(secs => $9),
               $6::jsonb, $7, now(), $10)
       RETURNING id`,
      [
        company,
        o.board ?? ownBoard,
        randomUUID(),
        o.title,
        o.description ?? 'We build robots for factories.',
        JSON.stringify(TEST_TERMS_FLAGS),
        o.duplicateOf ?? null,
        o.pay === undefined ? 100_000 : o.pay,
        (o.daysAgo ?? 2) * 86_400 + n++,
        o.url ?? `https://boards.example/${randomUUID()}`,
        o.location ?? 'Austin, TX',
        o.remote ?? 'onsite',
      ],
    );
  const roleOf = (jobId: string) => id('SELECT role_id AS id FROM jobs WHERE id = $1', [jobId]);
  const backfill = async () => {
    for (;;) {
      const done = await worker.withSystemTx(
        { scope: 'discovery', reason: 'test', trace: currentOrigin() },
        (t) => backfillRolesBatch(t, { limit: 200, traceId: currentOrigin().traceId }),
      );
      if (done === 0) return;
    }
  };
  const search = (user: string, input: JobSearchQuery = {}): Promise<JobSearchResult> =>
    app.withUserTx(user, (tx) => svc.search(input, { userId: user, tx }));
  const code = async (p: Promise<unknown>) => {
    try {
      await p;
      return 'ok';
    } catch (e) {
      return e instanceof AppError ? e.code : 'other';
    }
  };
  /** Every page of a search, following the cursor, as role ids in order. */
  const walk = async (user: string, input: JobSearchQuery, limit: number) => {
    const ids: string[] = [];
    let cursor: string | undefined;
    do {
      const page = await search(user, { ...input, limit, ...(cursor ? { cursor } : {}) });
      ids.push(...page.results.map((r) => r.roleId));
      cursor = page.next ?? undefined;
    } while (cursor !== undefined);
    return ids;
  };

  beforeAll(
    originHook(async () => {
      tdb = await createTestDatabase();
      app = await loginDataAccess(tdb, 'app');
      worker = await loginDataAccess(tdb, 'worker', { max: 4 });
      svc = createJobSearchService(KEYS);
      for (const [u, name] of [
        [A, 'a'],
        [B, 'b'],
      ] as const)
        await q('INSERT INTO users (id, workos_user_id, email) VALUES ($1, $2, $3)', [
          u,
          `w_${name}${u.slice(0, 6)}`,
          `${name}@x.test`,
        ]);
      company = await id(`INSERT INTO companies (name) VALUES ('Acme Robotics') RETURNING id`);
      ownBoard = await id(
        `INSERT INTO company_boards (ats, slug, company_id, confirmed_via) VALUES ('greenhouse','acme',$1,'import') RETURNING id`,
        [company],
      );
      museBoard = await id(
        `INSERT INTO company_boards (ats, slug, company_id, confirmed_via) VALUES ('the_muse','muse',$1,'import') RETURNING id`,
        [company],
      );
    }),
  );
  afterAll(async () => {
    await app.close();
    await worker.close();
    await tdb.drop();
  });

  it('T-961 AC 1: a role is one result and lists every place it was posted', async () => {
    const own = await job({ title: 'Zyx Welder', url: 'https://boards.greenhouse.io/acme/jobs/1' });
    await job({
      title: 'Zyx Welder',
      board: museBoard,
      duplicateOf: own,
      url: 'http://muse.example/1',
    });
    await job({ title: 'Zyx Welder', board: museBoard, duplicateOf: own, daysAgo: 0 });
    await backfill();
    const found = await search(A, { q: 'zyx welder' });
    expect(found.results).toHaveLength(1);
    const role = found.results[0];
    expect(role?.roleId).toBe(await roleOf(own));
    expect(role?.postings).toHaveLength(3);
    expect(role?.postings[0]).toMatchObject({
      tier: 'company_site',
      url: 'https://boards.greenhouse.io/acme/jobs/1',
    });
    // An address that is not https is shown as text, never as a link (D10).
    expect(role?.postings.map((p) => p.url)).toContain(null);
    expect(role?.company).toMatchObject({ name: 'Acme Robotics' });
    expect(role?.pay).toMatchObject({ min: 100_000, max: 100_000, source: 'ats' });
    // The earliest listing, so the repost does not look new.
    expect(Date.now() - Date.parse(role?.firstListedAt ?? '')).toBeGreaterThan(2 * 86_400_000);
  });

  it('T-961 AC 5: a crawled copy whose link is on another https host is shown as text', async () => {
    const own = await job({ title: 'Lnk Rigger', url: 'https://boards.greenhouse.io/acme/jobs/2' });
    await job({
      title: 'Lnk Rigger',
      duplicateOf: own,
      daysAgo: 1,
      url: 'https://evil.example/phish',
    });
    await job({
      title: 'Lnk Rigger',
      duplicateOf: own,
      daysAgo: 1,
      url: 'https://boards.greenhouse.io.evil.example/x',
    });
    await backfill();
    const role = (await search(A, { q: 'lnk rigger' })).results[0];
    const links = role?.postings.map((p) => p.url) ?? [];
    expect(links.filter((u) => u !== null)).toEqual(['https://boards.greenhouse.io/acme/jobs/2']);
    expect(links).toHaveLength(3);
  });

  it('T-961 AC 1: a merged role id resolves to its survivor', async () => {
    const j1 = await job({ title: 'Qwv Painter' });
    const j2 = await job({ title: 'Qwv Painter', board: museBoard });
    await backfill();
    const [survivor, loser] = [await roleOf(j1), await roleOf(j2)];
    expect(survivor).not.toBe(loser);
    await worker.withSystemTx({ scope: 'discovery', reason: 'test', trace: currentOrigin() }, (t) =>
      mergeRoles(t, {
        survivor,
        losers: [loser],
        reason: 'test',
        traceId: currentOrigin().traceId,
      }),
    );
    const detail = await app.withUserTx(A, (tx) => svc.role(loser, { userId: A, tx }));
    expect(detail).toMatchObject({ roleId: loser, resolvedRoleId: survivor, open: true });
    expect(detail?.role?.roleId).toBe(survivor);
    expect(await app.withUserTx(A, (tx) => svc.role(randomUUID(), { userId: A, tx }))).toBeNull();
    // One result for the merged role, not two.
    expect((await search(A, { q: 'qwv painter' })).results).toHaveLength(1);
  });

  it('a closed role is gone from search and the detail says so', async () => {
    const j = await job({ title: 'Plm Closer' });
    await backfill();
    const role = await roleOf(j);
    expect((await search(A, { q: 'plm closer' })).results).toHaveLength(1);
    await q(`UPDATE jobs SET closed_at = now() WHERE id = $1`, [j]);
    await q(`UPDATE job_roles SET open = false WHERE id = $1`, [role]);
    await worker.withSystemTx({ scope: 'discovery', reason: 'test', trace: currentOrigin() }, (t) =>
      refreshRoleSearch(t, [role]),
    );
    expect((await search(A, { q: 'plm closer' })).results).toHaveLength(0);
    const detail = await app.withUserTx(A, (tx) => svc.role(role, { userId: A, tx }));
    expect(detail).toMatchObject({ open: false, role: null });
  });

  describe('filters', () => {
    let nyc: string;
    let brooklyn: string;
    let la: string;
    beforeAll(
      originHook(async () => {
        const place = (name: string, lat: number, lon: number) =>
          id(
            `INSERT INTO geo_places (name, ascii_name, region, country, lat, lon, population)
           VALUES ($1, $1, 'US-X', 'US', $2, $3, 1000) RETURNING id`,
            [name, lat, lon],
          );
        nyc = await place('Nyc', 40.71, -74.0);
        brooklyn = await place('Brooklyn', 40.65, -73.95);
        la = await place('Lax', 34.05, -118.24);
        const at = async (
          title: string,
          geo: string,
          extra: Parameters<typeof job>[0] = { title },
        ) => {
          const j = await job({ ...extra, title });
          await q(
            `INSERT INTO job_locations (job_id, country, kind, geo_place_id) VALUES ($1, 'US', 'onsite', $2)`,
            [j, geo],
          );
          return j;
        };
        await at('Fil Nurse', nyc, { title: 'Fil Nurse', pay: 150_000 });
        await at('Fil Nurse Aide', la, { title: 'Fil Nurse Aide', pay: 60_000 });
        await job({ title: 'Fil Remote Nurse', remote: 'remote', pay: null });
        await backfill();
      }),
    );

    it('radius: a place and a distance find roles at places inside it', async () => {
      const near = await search(A, { q: 'fil', place: brooklyn, radiusKm: 30 });
      expect(near.results.map((r) => r.title)).toEqual(['Fil Nurse']);
      const far = await search(A, { q: 'fil', place: brooklyn, radiusKm: 5 });
      expect(far.results).toHaveLength(0);
      expect(await code(search(A, { place: randomUUID() }))).toBe('invalid_request');
      expect(await code(search(A, { radiusKm: 10 }))).toBe('invalid_request');
    });

    it('pay, remote and the other filters', async () => {
      const rich = await search(A, { q: 'fil', minPay: 100_000 });
      expect(rich.results.map((r) => r.title)).toEqual(['Fil Nurse']);
      const remote = await search(A, { q: 'fil', remote: ['remote'] });
      expect(remote.results.map((r) => r.title)).toEqual(['Fil Remote Nurse']);
      expect((await search(A, { q: 'fil', tier: ['employer_posted'] })).results).toHaveLength(0);
      expect((await search(A, { q: 'fil', postedWithin: 1 })).results).toHaveLength(0);
      expect((await search(A, { q: 'fil', postedWithin: 7 })).results.length).toBe(3);
    });

    it('text goes in as a bound query: operators and quotes are plain text', async () => {
      for (const text of [`') OR 1=1 --`, '& | ! ( ) :*', '"unbalanced', '\\']) {
        expect(await code(search(A, { q: text }))).toBe('ok');
      }
    });
  });

  describe('paging (AC 4) and ranking (D6)', () => {
    const initial: string[] = [];
    beforeAll(
      originHook(async () => {
        for (let i = 0; i < 45; i++) {
          const j = await job({
            title: `Pgx Operator ${i}`,
            description: `Operate pgx machine number ${i}. ${'pgx '.repeat(i % 5)}`,
            daysAgo: 10 + i,
            pay: i % 4 === 0 ? null : 50_000 + (i % 7) * 10_000,
          });
          initial.push(j);
        }
        await backfill();
      }),
    );

    for (const sort of ['newest', 'pay', 'relevant'] as const) {
      it(`T-961 AC 4: a ${sort} walk neither repeats nor skips while jobs arrive and others are touched`, async () => {
        const input: JobSearchQuery = { q: 'pgx', sort };
        const first = await search(A, { ...input, limit: 10 });
        const snapshot = await walk(A, input, 10);
        expect(new Set(snapshot).size).toBe(snapshot.length);
        const total = await id(
          `SELECT count(*)::text AS id FROM job_search WHERE doc @@ websearch_to_tsquery('english', 'pgx')`,
        );
        expect(snapshot).toHaveLength(Number(total));
        const second = await search(A, { ...input, limit: 10, cursor: first.next ?? '' });
        // Thirty new roles arrive and thirty known ones are touched by the crawl.
        for (let i = 0; i < 30; i++) await job({ title: `Pgx Newcomer ${sort} ${i}`, daysAgo: 0 });
        await q(
          `UPDATE jobs SET last_seen_at = now() + interval '1 minute' WHERE id = ANY($1::uuid[])`,
          [initial.slice(0, 30)],
        );
        await backfill();
        const touched = await Promise.all(initial.slice(0, 30).map((j) => roleOf(j)));
        await worker.withSystemTx(
          { scope: 'discovery', reason: 'test', trace: currentOrigin() },
          (t) => refreshRoleSearch(t, touched),
        );
        const rest: string[] = [];
        let cursor = second.next ?? undefined;
        while (cursor !== undefined) {
          const page = await search(A, { ...input, limit: 10, cursor });
          rest.push(...page.results.map((r) => r.roleId));
          cursor = page.next ?? undefined;
        }
        const seen = [...first.results, ...second.results].map((r) => r.roleId).concat(rest);
        expect(seen).toEqual(snapshot);
      });
    }

    it('the same query gives byte-identical results for two users', async () => {
      for (const sort of ['newest', 'pay', 'relevant'] as const) {
        const a = await walk(A, { q: 'pgx', sort }, 20);
        const b = await walk(B, { q: 'pgx', sort }, 20);
        expect(JSON.stringify(a)).toBe(JSON.stringify(b));
        const pa = await search(A, { q: 'pgx', sort, limit: 5 });
        const pb = await search(B, { q: 'pgx', sort, limit: 5 });
        expect(JSON.stringify(pa.results)).toBe(JSON.stringify(pb.results));
      }
    });

    it('for_me puts the roles the caller matched first, and reads only the caller’s matches', async () => {
      const ids = await Promise.all(
        initial.slice(0, 3).map((j) => id('SELECT role_id AS id FROM jobs WHERE id = $1', [j])),
      );
      await q(
        `INSERT INTO matches (user_id, job_id, score, status, policy_version)
         VALUES ($1, $2, 91, 'scored', 'v1'), ($1, $3, 95, 'scored', 'v1'), ($4, $2, 99, 'scored', 'v1')`,
        [A, initial[2], initial[1], B],
      );
      const mine = await search(A, { q: 'pgx', sort: 'for_me', limit: 3 });
      expect(mine.results.map((r) => r.roleId).slice(0, 2)).toEqual([ids[1], ids[2]]);
      const theirs = await search(B, { q: 'pgx', sort: 'for_me', limit: 3 });
      expect(theirs.results[0]?.roleId).toBe(ids[2]);
      // Its cursor works for the caller who got it, and is refused for anyone else.
      const walked = await walk(A, { q: 'pgx', sort: 'for_me' }, 10);
      expect(walked.slice(0, 2)).toEqual([ids[1], ids[2]]);
      expect(new Set(walked).size).toBe(walked.length);
      const page = await search(A, { q: 'pgx', sort: 'for_me', limit: 3 });
      expect(
        await code(search(B, { q: 'pgx', sort: 'for_me', limit: 3, cursor: page.next ?? '' })),
      ).toBe('invalid_request');
    });

    it('refuses a cursor that was tampered with, is for another search or has no signature', async () => {
      const page = await search(A, { q: 'pgx', limit: 5 });
      const cursor = page.next ?? '';
      expect(cursor.length).toBeGreaterThan(0);
      expect(cursor.length).toBeLessThanOrEqual(512);
      expect(await code(search(A, { q: 'pgx', limit: 5, cursor }))).toBe('ok');
      const [body = '', mac = ''] = cursor.split('.');
      const flipped = `${body.slice(0, -2)}${body.endsWith('AA') ? 'BB' : 'AA'}.${mac}`;
      for (const bad of [
        flipped,
        `${body}.${mac.slice(0, -2)}AA`,
        body,
        'x.y',
        `${cursor}.z`,
        '',
      ]) {
        expect(await code(search(A, { q: 'pgx', limit: 5, cursor: bad || 'x' }))).toBe(
          'invalid_request',
        );
      }
      // Another filter set, another text query, another sort.
      expect(await code(search(A, { q: 'pgx', minPay: 1, limit: 5, cursor }))).toBe(
        'invalid_request',
      );
      expect(await code(search(A, { q: 'operator', limit: 5, cursor }))).toBe('invalid_request');
      expect(await code(search(A, { q: 'pgx', sort: 'pay', limit: 5, cursor }))).toBe(
        'invalid_request',
      );
      // A bad cursor never echoes itself.
      try {
        await search(A, { q: 'pgx', cursor: flipped });
      } catch (e) {
        expect((e as Error).message).not.toContain(body);
      }
    });

    it('stops 1,000 results deep, and the depth cannot be reset', async () => {
      const page = await search(A, { q: 'pgx', limit: 5 });
      const c = decodeCursor(page.next ?? '', KEYS.cursor);
      const deep = encodeCursor({ ...c, depth: 1_000 }, KEYS.cursor);
      expect(await search(A, { q: 'pgx', limit: 5, cursor: deep })).toEqual({
        results: [],
        next: null,
      });
      const almost = encodeCursor({ ...c, depth: 999 }, KEYS.cursor);
      const last = await search(A, { q: 'pgx', limit: 50, cursor: almost });
      expect(last.results).toHaveLength(1);
      expect(last.next).toBeNull();
      // A cursor signed with another key is refused outright.
      const forged = encodeCursor({ ...c, depth: 1 }, Buffer.alloc(32, 1));
      expect(await code(search(A, { q: 'pgx', cursor: forged }))).toBe('invalid_request');
    });
  });
});
