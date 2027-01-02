/** T-975 part 3: the visibility API against real Postgres 16. Skipped when DATABASE_URL is unset. */
import { randomUUID } from 'node:crypto';
import type { VisibilityView } from '@autopilot/contracts';
import { type DataAccess } from '@autopilot/db';
import {
  createTestDatabase,
  DATABASE_URL,
  type TestDatabase,
  loginDataAccess,
} from '@autopilot/db/testing';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { testDeps } from '../../test/helpers';
import { buildApp } from '../app';
import { createVisibilityService } from './service';

const A = randomUUID();
const B = randomUUID();
const FACTS = {
  skills: false,
  region: true,
  workModes: false,
  relocationOk: false,
  activeThisMonth: false,
};

describe.skipIf(DATABASE_URL === undefined)('T-975 visibility API (real Postgres)', () => {
  let tdb: TestDatabase;
  let data: DataAccess;
  let app: FastifyInstance;
  let acme = '';
  const view = (r: { json(): unknown }): VisibilityView => r.json() as VisibilityView;
  const cards = async (): Promise<number> =>
    Number(
      (await tdb.pool.query<{ n: string }>('SELECT count(*) AS n FROM shared_candidate_cards'))
        .rows[0]?.n,
    );
  const call = (user: string, method: string, url: string, payload?: object) =>
    app.inject({
      method: method as 'GET',
      url,
      headers: { 'x-test-user': user, 'x-csrf-token': 'csrf-1' },
      ...(payload === undefined ? {} : { payload }),
    });
  /** A save from a screen that shows the person's current state, unless `seen` says otherwise. */
  const put = async (user: string, blocks: object[] = [], seen?: object) => {
    const now = view(await call(user, 'GET', '/v1/visibility'));
    return call(user, 'PUT', '/v1/visibility', {
      chosenFacts: FACTS,
      blocks,
      warningAcknowledged: true,
      seen: seen ?? { status: now.status, blockedCompanyIds: now.blocks.map((b) => b.companyId) },
    });
  };
  const state = async (user: string) => view(await call(user, 'GET', '/v1/visibility'));

  beforeAll(async () => {
    tdb = await createTestDatabase();
    data = await loginDataAccess(tdb, 'app');
    for (const [id, n] of [
      [A, 'a'],
      [B, 'b'],
    ] as const) {
      await tdb.pool.query('INSERT INTO users (id, workos_user_id, email) VALUES ($1, $2, $3)', [
        id,
        `w_${n}`,
        `${n}@x.test`,
      ]);
      const family = randomUUID();
      await tdb.pool.query('INSERT INTO title_families (id, name) VALUES ($1, $2)', [
        family,
        `Backend ${n}`,
      ]);
      const profile = (
        await tdb.pool.query<{ id: string }>(
          `INSERT INTO profiles (user_id, name, is_default) VALUES ($1, 'main', true) RETURNING id`,
          [id],
        )
      ).rows[0]?.id;
      const title = (
        await tdb.pool.query<{ id: string }>(
          `INSERT INTO title_catalog (title, normalized, family_id, source) VALUES ($1, $1, $2, 'test') RETURNING id`,
          [`Engineer ${n}`, family],
        )
      ).rows[0]?.id;
      const level = (
        await tdb.pool.query<{ id: string }>(
          `INSERT INTO seniority_levels (key, label, rank, track) VALUES ($1, 'Senior', 3, 'ic') RETURNING id`,
          [`senior-${n}`],
        )
      ).rows[0]?.id;
      await tdb.pool.query(
        `INSERT INTO profile_titles (user_id, profile_id, title_id, seniority_level_id, priority) VALUES ($1, $2, $3, $4, 1)`,
        [id, profile, title, level],
      );
      await tdb.pool.query(
        `INSERT INTO profile_preferences (user_id, profile_id, locations, work_modes)
         VALUES ($1, $2, $3::jsonb, ARRAY['remote'])`,
        [
          id,
          profile,
          JSON.stringify([
            { text: 'Austin, TX', kind: 'city', city: 'Austin', region: 'TX', country: 'US' },
          ]),
        ],
      );
    }
    acme = String(
      (
        await tdb.pool.query<{ id: string }>(
          `INSERT INTO companies (name, normalized_name) VALUES ('Acme Route Co', 'acme route') RETURNING id`,
        )
      ).rows[0]?.id,
    );
    await tdb.pool.query(
      `INSERT INTO experience_items (user_id, employer, title, is_current) VALUES ($1, 'Acme Route Co.', 'Dev', true), ($1, 'NoSuchCo', 'Dev', false)`,
      [A],
    );
    app = await buildApp(
      testDeps({
        db: { withUserTx: (u, fn) => data.withUserTx(u, fn), ping: () => Promise.resolve() },
        visibility: createVisibilityService(),
        principals: {
          resolve: (h) =>
            Promise.resolve(
              typeof h['x-test-user'] === 'string'
                ? {
                    userId: h['x-test-user'],
                    audience: 'web',
                    csrfToken: 'csrf-1',
                    authTime: Math.floor(Date.now() / 1000),
                  }
                : null,
            ),
        },
      }),
    );
  });
  afterAll(async () => {
    await app.close();
    await data.close();
    await tdb.drop();
  });

  it('T-975: a block on a company that does not exist is a 400, not a database error', async () => {
    const res = await put(A, [
      { companyId: '00000000-0000-4000-8000-000000000000', source: 'added' },
    ]);
    expect(res.statusCode).toBe(400);
  });

  it('T-975 AC 1: a person who has not opted in is off and has no card', async () => {
    const res = await call(A, 'GET', '/v1/visibility');
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ status: 'off', card: null, expiresAt: null, blocks: [] });
    expect(await cards()).toBe(0);
  });

  it('T-975 AC 4: block suggestions come from the person’s own experience', async () => {
    const res = await call(A, 'GET', '/v1/visibility/block-suggestions');
    expect(res.json()).toEqual({
      matches: [{ companyId: acme, name: 'Acme Route Co', source: 'current_job' }],
      unmatched: ['NoSuchCo'],
    });
    expect((await call(B, 'GET', '/v1/visibility/block-suggestions')).json()).toEqual({
      matches: [],
      unmatched: [],
    });
  });

  it('T-975 AC 2: opt in, preview the card, renew with a new id, stop with no card left', async () => {
    const on = await put(A, [{ companyId: acme, source: 'current_job' }]);
    expect(on.statusCode).toBe(200);
    const v = view(on);
    expect(v.status).toBe('active');
    expect(v.blocks).toEqual([{ companyId: acme, name: 'Acme Route Co', source: 'current_job' }]);
    expect(v.card).toMatchObject({ roleFamily: 'Backend a', levelBand: 'senior' });
    // Fewer than ten in the group: held, so no employer sees it, and the person is told why.
    expect(v.card?.shown).toBe(false);
    expect(v.heldReason).toBe('too_few_in_group');
    expect(new Date(v.expiresAt ?? '').getTime() - Date.now()).toBeGreaterThan(
      59 * 24 * 3600 * 1000,
    );
    const before = (
      await tdb.pool.query<{ card_id: string }>(
        'SELECT card_id FROM candidate_visibility WHERE user_id = $1',
        [A],
      )
    ).rows[0]?.card_id;
    expect((await call(A, 'POST', '/v1/visibility/renew')).statusCode).toBe(200);
    const after = (
      await tdb.pool.query<{ card_id: string }>(
        'SELECT card_id FROM candidate_visibility WHERE user_id = $1',
        [A],
      )
    ).rows[0]?.card_id;
    expect(after).not.toBe(before);
    const off = await call(A, 'POST', '/v1/visibility/withdraw');
    expect(off.json()).toMatchObject({ status: 'withdrawn', card: null });
    expect(await cards()).toBe(0);
    expect((await call(A, 'POST', '/v1/visibility/renew')).statusCode).toBe(409);
    expect(view(await call(A, 'POST', '/v1/visibility/withdraw')).status).toBe('withdrawn');
  });

  it('T-975: another person’s visibility is never reachable, and the warning must be acknowledged', async () => {
    expect(view(await put(B)).status).toBe('active');
    expect(view(await call(A, 'GET', '/v1/visibility')).status).toBe('withdrawn');
    const refused = await call(A, 'PUT', '/v1/visibility', {
      chosenFacts: FACTS,
      blocks: [],
      warningAcknowledged: false,
      seen: { status: 'withdrawn', blockedCompanyIds: [] },
    });
    expect(refused.statusCode).toBe(400);
    const audit = await tdb.pool.query<{ reason: string }>(
      `SELECT reason FROM audit_events WHERE user_id = $1 AND action LIKE 'visibility.%'`,
      [A],
    );
    expect(audit.rows.map((r) => r.reason).join(' ')).not.toContain(acme);
  });

  it('T-975 V1: a save from an old screen never turns visibility back on or drops a newer block', async () => {
    // A block added on the website is still there after the phone saves from before it.
    expect((await put(B, [{ companyId: acme, source: 'added' }])).statusCode).toBe(200);
    const stale = await put(B, [], { status: 'active', blockedCompanyIds: [] });
    expect(stale.statusCode).toBe(409);
    expect(JSON.stringify(stale.json())).toContain('changed_elsewhere');
    expect((await state(B)).blocks.map((b) => b.companyId)).toEqual([acme]);
    // Stopped elsewhere: the old "On" screen cannot start it again, and no card is made.
    expect((await call(B, 'POST', '/v1/visibility/withdraw')).statusCode).toBe(200);
    const afterStop = await put(B, [], { status: 'active', blockedCompanyIds: [acme] });
    expect(afterStop.statusCode).toBe(409);
    expect((await state(B)).status).toBe('withdrawn');
    expect(await cards()).toBe(0);
    // Expired elsewhere: same.
    await tdb.pool.query(`UPDATE candidate_visibility SET status = 'expired' WHERE user_id = $1`, [
      B,
    ]);
    const afterExpiry = await put(B, [], { status: 'active', blockedCompanyIds: [acme] });
    expect(afterExpiry.statusCode).toBe(409);
    expect((await state(B)).status).toBe('expired');
    expect(await cards()).toBe(0);
    // A screen that shows the truth still turns it on.
    expect((await put(B)).statusCode).toBe(200);
  });
});
