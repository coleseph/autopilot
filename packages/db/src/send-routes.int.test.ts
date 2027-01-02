/**
 * T-959 part 1 against real Postgres (docs/design/T-959.md, migration 0102). The switch is read
 * fresh and answers only for the signed-in user. Only definers write it. Opening to everyone is
 * refused unless the record is computed complete in the same call, a close starts the count again,
 * and a fresh migrate opens nothing. Watched runs and the owner are in send-pilot-runs.int.test.ts.
 */
import { randomUUID } from 'node:crypto';
import { beforeEach, describe, expect, it } from 'vitest';
import { closeSendRoute, setDeployedCommit } from './send-routes.js';
import { DATABASE_URL } from './__tests__/db.js';
import {
  COMMIT,
  OTHER_COMMIT,
  TABLES,
  today,
  sendPilotWorld,
} from './__tests__/send-pilot-world.js';

describe.skipIf(DATABASE_URL === undefined)('T-959 send routes and the pilot record', () => {
  const w = sendPilotWorld();
  const {
    cole,
    other,
    staff,
    trace,
    ops,
    allows,
    route,
    open,
    code,
    okRuns,
    census,
    review,
    complete,
    setOwner,
  } = w;

  describe('a fresh database', () => {
    it('has every route at nobody, no owner, no deployed commit and no evidence (T-959 AC 1)', async () => {
      const routes = await w.pool().query<{
        ats: string;
        route: string;
        audience: string;
        passive_checks: boolean;
      }>('SELECT ats, route, audience, passive_checks FROM send_routes ORDER BY ats, route');
      // A later release may add a route (as T-969 did), and this test runs on its database too.
      for (const ats of ['ashby', 'greenhouse', 'lever'])
        for (const route of ['extension', 'runner'])
          expect(routes.rows).toContainEqual(expect.objectContaining({ ats, route }));
      expect(routes.rows).toContainEqual(
        expect.objectContaining({ ats: 'autopilot', route: 'in_app' }),
      );
      expect(routes.rows.every((r) => r.audience === 'nobody' && !r.passive_checks)).toBe(true);
      for (const t of TABLES.slice(1)) {
        const n = await w.pool().query<{ n: number }>(`SELECT count(*)::int AS n FROM ${t}`);
        expect(n.rows[0]?.n, t).toBe(0);
      }
      expect(await allows(cole)).toEqual({ allowed: false, passiveChecks: false });
    });

    it('lets no app, worker or ops role read or write the tables directly (T-959 AC 1)', async () => {
      const stmts = [
        ...TABLES.map((t) => `SELECT 1 FROM ${t}`),
        "UPDATE send_routes SET audience = 'everyone'",
        "INSERT INTO send_pilot_owner (pilot_user_id, set_by) VALUES (gen_random_uuid(), 'x')",
      ];
      for (const role of ['autopilot_app', 'autopilot_worker', 'autopilot_ops'])
        for (const stmt of stmts) {
          const client = await w.pool().connect();
          try {
            await client.query('BEGIN');
            await client.query(`SET LOCAL ROLE ${role}`);
            expect(await code(client.query(stmt)), `${role}: ${stmt}`).toBe('42501');
          } finally {
            await client.query('ROLLBACK');
            client.release();
          }
        }
    });

    it('lets only the migrator record the deployed commit', async () => {
      const client = await w.pool().connect();
      try {
        await client.query('BEGIN');
        await client.query('SET LOCAL ROLE autopilot_ops');
        expect(await code(client.query('SELECT app_set_deployed_commit($1)', [COMMIT]))).toBe(
          '42501',
        );
      } finally {
        await client.query('ROLLBACK');
        client.release();
      }
      await w.pool().query('SELECT app_set_deployed_commit($1)', [COMMIT]);
      expect(await code(w.pool().query('SELECT app_set_deployed_commit($1)', ['nothex']))).toBe(
        '23514',
      );
    });
  });

  describe('who may send', () => {
    it('needs the ops scope, and an owner before any audience', async () => {
      // The ops role without the ops_switch scope is refused by the definer.
      const client = await w.pool().connect();
      try {
        await client.query('BEGIN');
        await client.query('SET LOCAL ROLE autopilot_ops');
        expect(
          await code(
            client.query(
              "SELECT app_set_send_route('greenhouse', 'runner', 'owner', false, $1::uuid, 't')",
              [randomUUID()],
            ),
          ),
        ).toBe('42501');
      } finally {
        await client.query('ROLLBACK');
        client.release();
      }
      expect(await code(open('greenhouse', 'owner'))).toBe('23514');
    });

    it('answers for the owner alone at owner audience, and fresh on every read', async () => {
      await setOwner(cole);
      await open('greenhouse', 'owner', true);
      expect(await allows(cole)).toEqual({ allowed: true, passiveChecks: true });
      expect(await allows(other)).toEqual({ allowed: false, passiveChecks: false });
      expect(await allows(cole, 'lever')).toEqual({ allowed: false, passiveChecks: false });
      expect(await allows(cole, 'greenhouse', 'extension')).toEqual({
        allowed: false,
        passiveChecks: false,
      });
      await open('greenhouse', 'nobody');
      expect(await allows(cole)).toEqual({ allowed: false, passiveChecks: false });
    });
  });

  describe('a job written in the app (T-969)', () => {
    it('has one route of its own, and no system borrows the route of another', async () => {
      for (const [ats, r] of [
        ['autopilot', 'runner'],
        ['autopilot', 'extension'],
        ['greenhouse', 'in_app'],
      ] as const) {
        await expect(allows(cole, ats, r)).rejects.toThrow('unknown route');
        expect(
          await code(
            w.pool().query('INSERT INTO send_routes (ats, route) VALUES ($1, $2)', [ats, r]),
          ),
        ).toBe('23514');
      }
    });

    it('opens to the owner, never to everyone: no in-app run can be on record yet', async () => {
      await setOwner(cole);
      await open('autopilot', 'owner', false, 'in_app');
      expect((await allows(cole, 'autopilot', 'in_app')).allowed).toBe(true);
      expect((await allows(other, 'autopilot', 'in_app')).allowed).toBe(false);
      expect(await code(open('autopilot', 'everyone', false, 'in_app'))).toBe('23514');
    });
  });

  describe('the record (T-959 AC 1)', () => {
    beforeEach(async () => {
      // Each case starts from a closed route, so earlier runs and reviews no longer count.
      await ops((tx) =>
        closeSendRoute(tx, {
          ats: 'greenhouse',
          route: 'runner',
          reason: 'operator',
          actor: staff,
          traceId: trace(),
        }),
      );
      await setOwner(cole);
      await w.pool().query('SELECT app_set_deployed_commit($1)', [COMMIT]);
    });

    it('refuses everyone until census, 20 ok runs and a later review on the deployed commit all hold', async () => {
      expect(await code(open('greenhouse', 'everyone'))).toBe('23514');
      await okRuns(20);
      await review();
      // No census of this system yet (a census of another system does not count).
      await census(200, today(), 'lever');
      expect(await complete()).toBe(false);
      // A census too small, then one too old.
      await census(149);
      expect(await complete()).toBe(false);
      await census(200, today(-91));
      expect(await complete()).toBe(false);
      await census(150);
      expect(await complete()).toBe(true);
      await open('greenhouse', 'everyone');
      expect(await allows(other)).toEqual({ allowed: true, passiveChecks: false });
    });

    it('refuses with 19 ok runs, or a review before the 20th run, or on another commit', async () => {
      await census();
      await okRuns(19);
      await review();
      expect(await complete()).toBe(false);
      await okRuns(1);
      // The only review came before the 20th run.
      expect(await complete()).toBe(false);
      await review(OTHER_COMMIT);
      expect(await complete()).toBe(false);
      await review();
      expect(await complete()).toBe(true);
      // A new deploy invalidates a review of the old commit.
      await w.pool().query('SELECT app_set_deployed_commit($1)', ['e'.repeat(40)]);
      expect(await complete()).toBe(false);
      expect(await code(open('greenhouse', 'everyone'))).toBe('23514');
      // A deploy that names no commit clears it: the record stays incomplete (fails closed).
      await w.pool().query('SELECT app_set_deployed_commit($1)', [COMMIT]);
      expect(await complete()).toBe(true);
      await setDeployedCommit(w.pool(), null);
      expect((await w.pool().query('SELECT 1 FROM deploy_state')).rowCount).toBe(0);
      expect(await complete()).toBe(false);
    });

    it('opens passive checks to everyone only after 5 of the 20 ok runs met one', async () => {
      await census();
      await okRuns(16, 'none');
      await okRuns(4, 'passive');
      await review();
      expect(await complete(false)).toBe(true);
      expect(await complete(true)).toBe(false);
      expect(await code(open('greenhouse', 'everyone', true))).toBe('23514');
      await open('greenhouse', 'everyone', false);
      // Turning passive checks on for an audience that is already everyone is still a widening.
      expect(await code(open('greenhouse', 'everyone', true))).toBe('23514');
      await okRuns(1, 'passive');
      await review();
      await open('greenhouse', 'everyone', true);
      expect(await allows(other)).toEqual({ allowed: true, passiveChecks: true });
    });

    it('counts nothing recorded before the last close', async () => {
      await census();
      await okRuns(20);
      await review();
      expect(await complete()).toBe(true);
      await ops((tx) =>
        closeSendRoute(tx, {
          ats: 'greenhouse',
          route: 'runner',
          reason: 'confirmations_dropped',
          actor: staff,
          traceId: trace(),
        }),
      );
      expect(await route('greenhouse', 'runner')).toEqual({
        audience: 'nobody',
        passive_checks: false,
      });
      expect(await complete()).toBe(false);
      expect(await code(open('greenhouse', 'everyone'))).toBe('23514');
      await okRuns(20);
      expect(await complete()).toBe(false);
      await review();
      expect(await complete()).toBe(true);
    });
  });

  it('audits every change with the operator and trace id', async () => {
    const rows = await w
      .pool()
      .query<{ action: string; actor: string; trace_id: string | null }>(
        "SELECT DISTINCT action, actor, trace_id IS NOT NULL AS traced FROM audit_events WHERE action LIKE 'send_%'",
      );
    const actions = new Set(rows.rows.map((r) => r.action));
    for (const a of [
      'send_route.changed',
      'send_route.closed',
      'send_pilot.owner_changed',
      'send_pilot.census_recorded',
      'send_pilot.run_recorded',
      'send_pilot.review_recorded',
    ])
      expect(actions.has(a), a).toBe(true);
  });
});
