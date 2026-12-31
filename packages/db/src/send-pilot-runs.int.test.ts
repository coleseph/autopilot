/**
 * T-959 part 1: watched runs and the pilot owner, against real Postgres. `ok` is never asserted:
 * it is computed from the settle and a linked employer email. Any bad run resets the count, the
 * send path can only take a count away, and an owner change closes the owner routes.
 */
import { beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { sql } from 'drizzle-orm';
import { closeSendRoute, flagPilotAttempt, recordPilotRun } from './send-routes.js';
import { withUserTx } from './tx.js';
import { DATABASE_URL, loginDatabase } from './__tests__/db.js';
import { type Database } from './client.js';
import { COMMIT, sendPilotWorld } from './__tests__/send-pilot-world.js';

describe.skipIf(DATABASE_URL === undefined)('T-959 watched runs and the pilot owner', () => {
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
    settledAttempt,
    watched,
    okRuns,
    census,
    review,
    complete,
    setOwner,
  } = w;
  // This file's own deployed-shaped app login (the world logs in for the other file).
  let db: Database;
  beforeAll(async () => {
    db = await loginDatabase(w.tdb(), 'app');
  });

  describe('watched runs (T-959 AC 2)', () => {
    beforeEach(async () => {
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
      await census();
    });

    it('computes ok: an attempt with no employer email, or not the owner, is refused', async () => {
      const noEmail = await settledAttempt(cole, 'boards.greenhouse.io', false);
      expect(await code(watched(noEmail))).toBe('23514');
      expect(await code(watched(await settledAttempt(other)))).toBe('23514');
      const runs = await w
        .pool()
        .query<{ n: number }>(
          'SELECT count(*)::int AS n FROM send_pilot_runs WHERE attempt_id = $1',
          [noEmail],
        );
      expect(runs.rows[0]?.n).toBe(0);
      // `ok` is not a verdict a watcher may pass.
      expect(
        await code(
          w
            .pool()
            .query("SELECT app_record_pilot_run($1::uuid, 'ok', NULL, gen_random_uuid(), 't')", [
              noEmail,
            ]),
        ),
      ).not.toBe('ok');
    });

    it('an extension run counts on the extension route only, with its permit’s check class (T-957)', async () => {
      for (let i = 0; i < 3; i++)
        await watched(
          await settledAttempt(cole, 'boards.greenhouse.io', true, { permit: 'passive' }),
          // The watcher's word never replaces what the server saw at the permit.
          'none',
        );
      const runs = await w
        .pool()
        .query<{ route: string; check_class: string; n: number }>(
          "SELECT route, check_class, count(*)::int AS n FROM send_pilot_runs WHERE ats = 'greenhouse' AND route = 'extension' GROUP BY 1, 2",
        );
      expect(runs.rows).toEqual([{ route: 'extension', check_class: 'passive', n: 3 }]);
      // A run with no used permit is never ok; a watcher can still call it bad.
      const bare = await settledAttempt(cole, 'boards.greenhouse.io', true, { permit: null });
      expect(await code(watched(bare))).toBe('23514');
    });

    it('twenty extension runs never complete the runner’s record (T-957)', async () => {
      for (let i = 0; i < 20; i++)
        await watched(await settledAttempt(cole, 'boards.greenhouse.io', true, { permit: 'none' }));
      await review();
      expect(await complete()).toBe(false);
      await okRuns(20);
      await review();
      expect(await complete()).toBe(true);
    });

    it('the send path flags a bad extension run on the extension route (T-957)', async () => {
      const id = await settledAttempt(cole, 'boards.greenhouse.io', false, { permit: 'none' });
      expect(await withUserTx(db, cole, (tx) => flagPilotAttempt(tx, id, 'unclear', trace()))).toBe(
        true,
      );
      const run = await w
        .pool()
        .query<{ route: string }>('SELECT route FROM send_pilot_runs WHERE attempt_id = $1', [id]);
      expect(run.rows).toEqual([{ route: 'extension' }]);
    });

    it('counts only a click made after the last close and after the owner was set', async () => {
      // Clicked before the close: the attempt ran on the code that caused it, so it is never ok.
      const beforeClose = await settledAttempt(cole);
      await ops((tx) =>
        closeSendRoute(tx, {
          ats: 'greenhouse',
          route: 'runner',
          reason: 'operator',
          actor: staff,
          traceId: trace(),
        }),
      );
      expect(await code(watched(beforeClose))).toBe('23514');
      // Clicked before this user became the owner.
      const beforeOwner = await settledAttempt(other);
      await setOwner(other);
      expect(await code(watched(beforeOwner))).toBe('23514');
      expect(await code(watched(await settledAttempt(other)))).toBe('ok');
      // A bad verdict on an old attempt is still recorded: it can only take a count away.
      expect(
        await ops((tx) =>
          recordPilotRun(tx, {
            attemptId: beforeOwner,
            verdict: 'unclear',
            checkClass: 'none',
            actor: staff,
            traceId: trace(),
          }),
        ),
      ).toBe('unclear');
    });

    it.each(['wrong_submit', 'unclear', 'check_mishandled'] as const)(
      'a %s run after 19 ok brings the count to 0',
      async (verdict) => {
        await okRuns(19);
        const bad = await settledAttempt(cole);
        expect(
          await ops((tx) =>
            recordPilotRun(tx, {
              attemptId: bad,
              verdict,
              checkClass: null,
              actor: staff,
              traceId: trace(),
            }),
          ),
        ).toBe(verdict);
        await review();
        expect(await complete()).toBe(false);
        await okRuns(19);
        await review();
        expect(await complete()).toBe(false);
        await okRuns(1);
        await review();
        expect(await complete()).toBe(true);
      },
    );

    it('the send path flags the owner’s unclear attempt, and nobody else’s', async () => {
      await okRuns(20);
      await review();
      expect(await complete()).toBe(true);
      const theirs = await settledAttempt(other);
      expect(
        await withUserTx(db, other, (tx) => flagPilotAttempt(tx, theirs, 'unclear', trace())),
      ).toBe(false);
      expect(await complete()).toBe(true);
      const mine = await settledAttempt(cole);
      // The send path can only take a count away: a good verdict is refused at the database.
      const okFlag = withUserTx(db, cole, (tx) =>
        tx.execute(sql`SELECT app_pilot_flag_attempt(${mine}::uuid, 'ok', ${trace()})`),
      );
      expect(await code(okFlag)).toBe('22023');
      expect(await complete()).toBe(true);
      expect(
        await withUserTx(db, cole, (tx) => flagPilotAttempt(tx, mine, 'wrong_submit', trace())),
      ).toBe(true);
      await review();
      expect(await complete()).toBe(false);
    });

    it('appends only: a recorded run cannot be changed or removed', async () => {
      await okRuns(1);
      expect(await code(w.pool().query("UPDATE send_pilot_runs SET verdict = 'ok'"))).toBe('23000');
      expect(await code(w.pool().query('DELETE FROM send_pilot_runs'))).toBe('23000');
    });
  });

  describe('the owner', () => {
    it('changing it closes every owner route, and the new owner starts with no runs', async () => {
      await w.pool().query('SELECT app_set_deployed_commit($1)', [COMMIT]);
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
      await census();
      await okRuns(20);
      await review();
      expect(await complete()).toBe(true);
      await open('greenhouse', 'owner');
      await open('lever', 'owner');
      await setOwner(other);
      expect(await route('greenhouse', 'runner')).toEqual({
        audience: 'nobody',
        passive_checks: false,
      });
      expect(await route('lever', 'runner')).toEqual({ audience: 'nobody', passive_checks: false });
      expect(await allows(other)).toEqual({ allowed: false, passiveChecks: false });
      // cole's 20 runs are not the new owner's.
      expect(await complete()).toBe(false);
      const audit = await w
        .pool()
        .query<{ target_id: string }>(
          "SELECT target_id FROM audit_events WHERE action = 'send_pilot.owner_changed' ORDER BY created_at DESC, id DESC LIMIT 1",
        );
      expect(audit.rows[0]?.target_id).toBe(`${cole}->${other}`);
    });
  });
});
