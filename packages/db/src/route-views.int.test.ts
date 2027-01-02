/**
 * T-959 part 3: the read views of the send routes (migration `t959_route_views`). The admin
 * console's view shows the switch, the pilot record and the hold, to an administrator only and
 * with no user in it; the worker's number says how long the longest hold has lasted.
 */
import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { sql } from 'drizzle-orm';
import { testTraceOrigin } from '@autopilot/contracts/testing';
import { routeHealthWorld } from './__tests__/route-health-world.js';
import { addRouteHealthRowForTest, setSendRouteAgeForTest } from './__tests__/send-route-hold.js';
import { readSendRouteHoldHours } from './route-health.js';
import { withSupportTx } from './support.js';

const DATABASE_URL = process.env['DATABASE_URL'];

describe.skipIf(DATABASE_URL === undefined)('send route read views (T-959 part 3)', () => {
  const world = routeHealthWorld();
  const { q, code, openToOwner, owner } = world;
  const staffMember = async (role: 'admin' | 'support') => {
    const id = randomUUID();
    await q('INSERT INTO staff_users (id, auth_subject, email, role) VALUES ($1, $2, $3, $4)', [
      id,
      `sub-${id}`,
      `${id}@corp.test`,
      role,
    ]);
    return id;
  };
  const view = (staffId: string) =>
    withSupportTx(world.support, { staffId, traceId: testTraceOrigin().traceId }, (tx) =>
      tx.listSendRoutes(),
    );
  const holdHours = (scope: 'ops_metrics' | 'send_health' = 'ops_metrics') =>
    world.underScope(scope, (tx) => readSendRouteHoldHours(tx));
  const pool = { query: q };
  const ageRoute = (hours: number, audience: 'owner' | 'nobody' = 'owner') =>
    setSendRouteAgeForTest(pool, {
      ats: 'greenhouse',
      route: 'runner',
      audience,
      changedHoursAgo: hours,
    });
  const runner = (rows: Awaited<ReturnType<typeof view>>) => {
    const row = rows.find((r) => r.ats === 'greenhouse' && r.route === 'runner');
    if (row === undefined) throw new Error('no greenhouse runner row');
    return row;
  };

  it('shows an administrator every route with its record, and names no user', async () => {
    await openToOwner();
    const admin = await staffMember('admin');
    const rows = await view(admin);
    const all = await q('SELECT count(*)::int AS n FROM send_routes');
    expect(rows).toHaveLength((all.rows[0] as { n: number }).n);
    const row = runner(rows);
    expect(row).toMatchObject({ audience: 'owner', ownerSet: true, heldSince: null, health: null });
    // Open to the owner only: the record for everyone is not complete, and the page says so.
    expect(row.recordComplete).toBe(false);
    expect(row.runs.counted).toBeLessThanOrEqual(20);
    // No user id leaves the view: not the owner's, and no column that could carry one.
    expect(JSON.stringify(rows)).not.toContain(owner);
    expect(Object.keys(row).some((k) => /user|owner(?!Set)|attempt/i.test(k))).toBe(false);
  });

  it('refuses a support agent, an unknown member, a disabled administrator and the worker', async () => {
    await openToOwner();
    expect(await code(view(await staffMember('support')))).toBe('42501');
    expect(await code(view(randomUUID()))).toBe('42501');
    const gone = await staffMember('admin');
    await q('UPDATE staff_users SET disabled_at = now() WHERE id = $1', [gone]);
    expect(await code(view(gone))).toBe('42501');
    expect(
      await code(
        world.underScope('ops_metrics', (tx) =>
          tx.execute(sql`select * from support_send_routes()`),
        ),
      ),
    ).toBe('42501');
  });

  it('reports a held route with the time the hold began, and the hours it has lasted', async () => {
    await openToOwner();
    const admin = await staffMember('admin');
    await ageRoute(47);
    expect(runner(await view(admin)).heldSince).toBeNull();
    expect(await holdHours()).toBe(0);
    // No health row and no change for 48 + 30 hours: held for 30 hours.
    await ageRoute(78);
    const held = runner(await view(admin)).heldSince;
    expect(held).not.toBeNull();
    expect((Date.now() - (held?.getTime() ?? 0)) / 3_600_000).toBeCloseTo(30, 0);
    expect(await holdHours()).toBeCloseTo(30, 0);
    // A health row lifts it, as it does in app_send_route_allows.
    await addRouteHealthRowForTest(pool, { ats: 'greenhouse', route: 'runner', hoursAgo: 1 });
    const after = runner(await view(admin));
    expect(after.heldSince).toBeNull();
    expect(after.health?.decision).toBe('insufficient_sample');
    expect(await holdHours()).toBe(0);
  });

  it('never counts a closed route as held, and gives the number to the gauges scope only', async () => {
    await ageRoute(24 * 30, 'nobody');
    expect(await holdHours()).toBe(0);
    expect(await code(holdHours('send_health'))).toBe('42501');
  });
});
