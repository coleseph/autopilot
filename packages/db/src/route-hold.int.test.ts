/**
 * T-959 part 2b (watchdog condition on #798): an open route whose daily health check has stopped is
 * held, and the daily record checks the worker's bound against its own recount (migration 0110).
 */
import { describe, expect, it } from 'vitest';
import { upperBoundOfDrop } from '@autopilot/core';
import { routeHealthWorld } from './__tests__/route-health-world.js';
import { sendRouteAllows } from './send-routes.js';
import { withUserTx } from './tx.js';

const DATABASE_URL = process.env['DATABASE_URL'];

describe.skipIf(DATABASE_URL === undefined)('send route hold (T-959 part 2b)', () => {
  const world = routeHealthWorld();
  const { q, code, sends, record, openToOwner, routeRow, owner, people } = world;

  describe('the record checks the bound itself (T-959 part 2b)', () => {
    it('refuses a bound that does not match its own recount, and stores one that does', async () => {
      await openToOwner();
      await sends('auto', 120, 72);
      await sends('hand', 120, 72);
      const bound = upperBoundOfDrop({ sends: 120, confirmed: 72 }, { sends: 120, confirmed: 72 });
      expect(bound).not.toBeNull();
      const now = new Date();
      expect(await code(record({ decision: 'no_change' }, now, 'greenhouse', 'runner', -0.2))).toBe(
        '23514',
      );
      expect(await record({ decision: 'no_change' }, now, 'greenhouse', 'runner', bound)).toBe(
        'no_change',
      );
      const { rows } = await q('SELECT upper_bound FROM send_route_health');
      expect((rows[0] as { upper_bound: number }).upper_bound).toBeCloseTo(bound ?? 0, 12);
    });

    it('refuses any day but a close when confirmations dropped below the margin', async () => {
      await openToOwner();
      await sends('auto', 300, 120);
      await sends('hand', 300, 180);
      const bound = upperBoundOfDrop(
        { sends: 300, confirmed: 120 },
        { sends: 300, confirmed: 180 },
      );
      expect(bound ?? 0).toBeLessThan(-0.05);
      expect(await code(record({ decision: 'no_change' }))).toBe('23514');
      expect(await code(record({ decision: 'insufficient_sample' }))).toBe('23514');
      expect(
        await code(record({ decision: 'no_change' }, new Date(), 'greenhouse', 'runner', bound)),
      ).toBe('23514');
      expect((await routeRow()).audience).toBe('owner');
      expect(
        await record(
          { decision: 'close', reason: 'confirmations_dropped' },
          new Date(),
          'greenhouse',
          'runner',
          bound,
        ),
      ).toBe('close');
    });
  });

  describe('an open route with no health row for 48 hours is held (T-959 part 2b)', () => {
    const allows = (userId: string) =>
      withUserTx(world.app, userId, (tx) => sendRouteAllows(tx, 'greenhouse', 'runner'));
    const ageRoute = (hours: number) =>
      q(
        "UPDATE send_routes SET changed_at = now() - make_interval(hours => $1::int) WHERE ats = 'greenhouse' AND route = 'runner'",
        [hours],
      );
    const healthRow = (hoursAgo: number) =>
      q(
        `INSERT INTO send_route_health (ats, route, ran_on, window_start, window_end, n_auto, confirmed_auto,
                                        n_hand, confirmed_hand, decision, recorded_by, trace_id, recorded_at)
         VALUES ('greenhouse', 'runner', (now() - make_interval(hours => $1::int))::date,
                 now() - interval '28 days', now() - interval '72 hours', 0, 0, 0, 0,
                 'insufficient_sample', 'system:send_pilot', 'trace-hold', now() - make_interval(hours => $1::int))`,
        [hoursAgo],
      );

    it('allows a route changed in the last 48 hours, before its first health row', async () => {
      await openToOwner();
      await ageRoute(47);
      expect((await allows(owner)).allowed).toBe(true);
    });

    it('holds a route with no row in 48 hours, keeps the pilot record, and the next row lifts it', async () => {
      await openToOwner();
      await ageRoute(24 * 5);
      await healthRow(49);
      expect(await allows(owner)).toEqual({ allowed: false, passiveChecks: false });
      // A hold writes nothing: the route is still open to the owner, with no close.
      expect(await routeRow()).toMatchObject({ audience: 'owner', closed_at: null });
      await healthRow(1);
      expect((await allows(owner)).allowed).toBe(true);
    });

    it('holds a route open to everyone the same way, and never opens a closed one', async () => {
      // Set straight in the table: the pilot record for everyone is send-routes.int.test.ts's.
      await q(
        "UPDATE send_routes SET audience = 'everyone' WHERE ats = 'greenhouse' AND route = 'runner'",
      );
      await ageRoute(24 * 5);
      await healthRow(60);
      expect((await allows(people[0] ?? '')).allowed).toBe(false);
      await healthRow(2);
      expect((await allows(people[0] ?? '')).allowed).toBe(true);
      await q(
        "UPDATE send_routes SET audience = 'nobody' WHERE ats = 'greenhouse' AND route = 'runner'",
      );
      expect((await allows(owner)).allowed).toBe(false);
    });
  });
});
