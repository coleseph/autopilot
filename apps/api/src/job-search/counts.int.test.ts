/**
 * T-961 part 4 on real Postgres: counts per filter with each facet's own filter left out, the cap,
 * the 60-second cache keyed by a keyed hash, and page text that stays plain data (AC 5).
 */
import type { JobSearchPort, RoleSummary } from '@autopilot/contracts';
import { backfillRolesBatch, countFacets, type DataAccess } from '@autopilot/db';
import {
  createTestDatabase,
  DATABASE_URL,
  TEST_TERMS_FLAGS,
  type TestDatabase,
  loginDataAccess,
} from '@autopilot/db/testing';
import { MemoryKv, type KvStore } from '@autopilot/kv';
import { currentOrigin } from '@autopilot/observability';
import { originHook, originIt } from '@autopilot/observability/testing';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it as vitestIt } from 'vitest';
import { createJobSearchService } from './service.js';

const it = originIt(vitestIt);
const KEYS = { cursor: Buffer.alloc(32, 7), filter: Buffer.alloc(32, 9) };
const A = randomUUID();

/** Every consumer of role text that exists today. T-962, T-963, T-964 and T-917 add theirs here. */
const CONSUMERS: Record<string, (r: RoleSummary) => string> = {
  'API JSON': (r) => JSON.stringify(r),
};

describe.skipIf(DATABASE_URL === undefined)(
  'job search counts and page text (T-961 part 4)',
  () => {
    let tdb: TestDatabase;
    let app: DataAccess;
    let worker: DataAccess;
    let company: string;
    let board: string;
    let kv: MemoryKv;
    let svc: JobSearchPort;
    const q = (text: string, args: unknown[] = []) => tdb.pool.query<{ id: string }>(text, args);
    const one = async (text: string, args: unknown[] = []) =>
      (await q(text, args)).rows[0]?.id ?? '';
    const job = (o: { title: string; seniority?: string; remote?: string; url?: string }) =>
      one(
        `INSERT INTO jobs (company_id, board_id, external_id, title, normalized_title, location,
                         description_text, remote_type, seniority, first_seen_at, last_seen_at,
                         terms_flags, content_changed_at, canonical_url)
       VALUES ($1, $2, $3, $4, lower($4), 'Austin, TX', 'We build cnt things.', $5, $6, now(), now(),
               $7::jsonb, now(), $8) RETURNING id`,
        [
          company,
          board,
          randomUUID(),
          o.title,
          o.remote ?? 'onsite',
          o.seniority ?? 'mid',
          JSON.stringify(TEST_TERMS_FLAGS),
          o.url ?? 'https://acme.example/job',
        ],
      );
    const backfill = async () => {
      for (;;) {
        const n = await worker.withSystemTx(
          { scope: 'discovery', reason: 'test', trace: currentOrigin() },
          (t) => backfillRolesBatch(t, { limit: 200, traceId: currentOrigin().traceId }),
        );
        if (n === 0) return;
      }
    };
    const counts = (input = {}) =>
      app.withUserTx(A, (tx) => svc.counts({ q: 'cnt', ...input }, { userId: A, tx }));

    beforeAll(
      originHook(async () => {
        tdb = await createTestDatabase();
        app = await loginDataAccess(tdb, 'app');
        worker = await loginDataAccess(tdb, 'worker', { max: 4 });
        kv = new MemoryKv();
        svc = createJobSearchService(KEYS, undefined, kv);
        await q('INSERT INTO users (id, workos_user_id, email) VALUES ($1, $2, $3)', [
          A,
          `w_${A.slice(0, 6)}`,
          'a@x.test',
        ]);
        company = await one(`INSERT INTO companies (name) VALUES ('Acme Counts') RETURNING id`);
        board = await one(
          `INSERT INTO company_boards (ats, slug, company_id, confirmed_via) VALUES ('greenhouse','cnt',$1,'import') RETURNING id`,
          [company],
        );
        for (const [seniority, remote] of [
          ['senior', 'remote'],
          ['senior', 'onsite'],
          ['mid', 'remote'],
          ['junior', 'hybrid'],
        ] as const) {
          await job({ title: `Cnt ${seniority} ${remote}`, seniority, remote });
        }
        await backfill();
      }),
    );
    afterAll(async () => {
      await app.close();
      await worker.close();
      await tdb.drop();
    });

    const byValue = (list: readonly { value: string; count: number }[]) =>
      Object.fromEntries(list.map((c) => [c.value, c.count]));

    it('T-961 D8: each facet is counted with its own filter left out', async () => {
      const all = await counts();
      expect(byValue(all.facets.seniority)).toEqual({ senior: 2, mid: 1, junior: 1 });
      expect(byValue(all.facets.remote)).toEqual({ remote: 2, onsite: 1, hybrid: 1 });
      // Choosing senior narrows remote and tier but leaves the seniority counts as they were.
      const senior = await counts({ seniority: ['senior'] });
      expect(byValue(senior.facets.seniority)).toEqual({ senior: 2, mid: 1, junior: 1 });
      expect(byValue(senior.facets.remote)).toEqual({ remote: 1, onsite: 1 });
      expect(all.facets.tier[0]).toMatchObject({ value: 'company_site', count: 4, capped: false });
    });

    it('T-961 D8: a count stops at the cap and says so', async () => {
      const capped = await app.withUserTx(A, (tx) =>
        countFacets(tx, { sort: 'newest', now: new Date(), limit: 1 }, 2),
      );
      expect(capped.seniority.every((c) => c.capped && c.count <= 2)).toBe(true);
      expect(capped.seniority.length).toBeGreaterThan(0);
    });

    it('T-961 D8: an answer is cached for everyone and the key never shows the text', async () => {
      const first = await counts({ q: 'cnt senior' });
      await q(`UPDATE job_search SET seniority = 'staff'`);
      expect(await counts({ q: 'cnt senior' })).toEqual(first);
      // A search nobody asked in the last minute reads the table again.
      expect(byValue((await counts({ q: 'cnt remote' })).facets.seniority)).toEqual({ staff: 2 });
      const seen: string[] = [];
      const spy = {
        get: (k: string) => (seen.push(k), kv.get(k)),
        set: (k: string, v: string, t: number) => (seen.push(k), kv.set(k, v, t)),
      };
      const spied: KvStore = {
        get: spy.get,
        set: spy.set,
        setNx: (k, v, t) => kv.setNx(k, v, t),
        delete: (k) => kv.delete(k),
        incr: (k, t) => kv.incr(k, t),
        take: (k) => kv.take(k),
        hit: (k, w) => kv.hit(k, w),
        touch: (k, t) => kv.touch(k, t),
        claimMembers: (...a) => kv.claimMembers(...a),
      };
      const s2 = createJobSearchService(KEYS, undefined, spied);
      await app.withUserTx(A, (tx) => s2.counts({ q: 'secret words' }, { userId: A, tx }));
      expect(seen.length).toBeGreaterThan(0);
      for (const k of seen) expect(k).not.toContain('secret');
    });

    it('T-961 AC 5: page text stays plain data and an unsafe link is not a link', async () => {
      const hostile = [
        '<script>alert(1)</script>',
        '"><img src=x onerror=alert(1)>',
        '</script><script>alert(2)</script>',
        'a\u2028b\u2029c',
        `hx ${'x'.repeat(10_000)}`,
      ];
      for (const [i, title] of hostile.entries()) {
        await job({ title: `${title} esc${i}`, url: 'javascript:alert(1)' });
      }
      await backfill();
      const found = await app.withUserTx(A, (tx) =>
        svc.search({ q: 'esc0 OR esc1 OR esc2 OR esc3 OR esc4', limit: 50 }, { userId: A, tx }),
      );
      expect(found.results).toHaveLength(5);
      for (const role of found.results) {
        // Strings arrive exactly as stored: data, never markup; the link is dropped, not rewritten.
        expect(hostile.some((h) => role.title.startsWith(h.slice(0, 20)))).toBe(true);
        expect(role.postings.every((p) => p.url === null)).toBe(true);
        for (const [name, render] of Object.entries(CONSUMERS)) {
          const out = render(role);
          expect(() => {
            JSON.parse(out);
          }, name).not.toThrow();
          expect(out, name).not.toContain('javascript:');
          expect((JSON.parse(out) as RoleSummary).title, name).toBe(role.title);
        }
      }
    });
  },
);
