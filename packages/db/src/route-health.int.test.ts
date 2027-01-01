/**
 * T-959 part 2 (docs/design/T-959.md D7-D9): the route health window and the daily record. The
 * window counts only sends at least 72 hours old, from the last 28 days and after the route's last
 * close, by users with Gmail connected, in both arms. The record recounts the window itself, can
 * only close a route, and closes once per day.
 */
import { randomUUID } from 'node:crypto';
import { sql } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';
import { routeHealthWorld } from './__tests__/route-health-world.js';

const DATABASE_URL = process.env['DATABASE_URL'];

describe.skipIf(DATABASE_URL === undefined)('send route health (T-959 part 2)', () => {
  const world = routeHealthWorld();
  const { q, code, sends, window, record, openToOwner, routeRow, asSystem, owner, people } = world;
  const { unconnected, staff } = world;

  it('T-959 AC 3: a window where automatic sends drop clearly below hand sends closes the route', async () => {
    await openToOwner();
    await sends('auto', 300, 120);
    await sends('hand', 300, 180);
    const w = await window();
    expect(w).toMatchObject({
      audience: 'owner',
      auto: { sends: 300, confirmed: 120 },
      hand: { sends: 300, confirmed: 180 },
      incident: null,
    });
    expect(await record({ decision: 'close', reason: 'confirmations_dropped' })).toBe('close');
    expect(await routeRow()).toMatchObject({
      audience: 'nobody',
      closed_reason: 'confirmations_dropped',
    });
    const day = (
      await q(
        "SELECT n_auto, confirmed_auto, n_hand, confirmed_hand, decision, reason FROM send_route_health WHERE ats = 'greenhouse' AND route = 'runner'",
      )
    ).rows;
    expect(day).toEqual([
      {
        n_auto: 300,
        confirmed_auto: 120,
        n_hand: 300,
        confirmed_hand: 180,
        decision: 'close',
        reason: 'confirmations_dropped',
      },
    ]);
    const audit = await q(
      "SELECT actor, reason FROM audit_events WHERE action = 'send_route.closed' AND target_id = 'greenhouse:runner=nobody'",
    );
    expect(audit.rows).toContainEqual({
      actor: 'system:send_pilot',
      reason: 'confirmations_dropped',
    });
    // A second run the same day records and closes nothing more.
    expect(await record({ decision: 'close', reason: 'confirmations_dropped' })).toBe(
      'already_recorded',
    );
  });
  it('counts only old enough, recent, connected sends, and only an email within 72 hours', async () => {
    await openToOwner();
    await sends('auto', 3, 3); // counted, confirmed
    await sends('auto', 2, 2, { ageHours: 48 }); // too young
    await sends('auto', 2, 2, { ageHours: 30 * 24 }); // older than 28 days
    await sends('auto', 2, 2, { users: [unconnected] }); // no Gmail
    await sends('auto', 2, 2, { emailAfterHours: 80 }); // counted, email too late
    await sends('hand', 4, 1);
    await sends('hand', 2, 2, { ats: 'lever' }); // another system
    const w = await window();
    expect(w.auto).toMatchObject({ sends: 5, confirmed: 3 });
    expect(w.hand).toMatchObject({ sends: 4, confirmed: 1 });
    expect(w.windowEnd.getTime()).toBeLessThan(Date.now() - 71 * 3_600_000);
  });

  it('counts an application with a submitted automatic attempt in the automatic arm only', async () => {
    const [a] = await sends('hand', 1, 1);
    await q(
      `INSERT INTO auto_attempts (user_id, application_id, token_hash, target_host, state, result, settled_at, expires_at)
       VALUES ($1, $2, $3, 'boards.greenhouse.io', 'settled', '{"outcome":"submitted"}', now() - interval '96 hours', now())`,
      [a?.user_id, a?.id, 'c'.repeat(64)],
    );
    expect((await window()).hand.sends).toBe(0);
    expect((await window()).auto.sends).toBe(1);
  });

  it('each route measures the sends of its own channel (T-957)', async () => {
    await sends('auto', 3, 3);
    await sends('auto', 2, 1, { channel: 'extension' });
    await sends('hand', 4, 4);
    const [runner, browser] = [
      await window('greenhouse', 'runner'),
      await window('greenhouse', 'extension'),
    ];
    expect(runner.auto).toMatchObject({ sends: 3, confirmed: 3 });
    expect(browser.auto).toMatchObject({ sends: 2, confirmed: 1 });
    // A browser send is never a hand send, on either route.
    expect([runner.hand.sends, browser.hand.sends]).toEqual([4, 4]);
  });

  it('a duplicate send closes every route that took part in it (T-957)', async () => {
    const [first] = await sends('auto', 1, 1, { job: world.jobId, users: [owner] });
    const [second] = await sends('auto', 1, 1, {
      job: world.jobId,
      users: [owner],
      channel: 'extension',
    });
    expect(first?.id).not.toBe(second?.id);
    expect((await window('greenhouse', 'runner')).incident).toBe('duplicate_send');
    expect((await window('greenhouse', 'extension')).incident).toBe('duplicate_send');
  });

  it("starts the window at the route's last close (condition 4 of #757)", async () => {
    await q(
      "UPDATE send_routes SET closed_at = now() - interval '5 days', closed_reason = 'operator' WHERE ats = 'greenhouse' AND route = 'runner'",
    );
    await sends('auto', 2, 2, { ageHours: 6 * 24 });
    await sends('auto', 3, 3, { ageHours: 4 * 24 });
    await sends('hand', 2, 2, { ageHours: 6 * 24 });
    const w = await window();
    expect(w.auto.sends).toBe(3);
    expect(w.hand.sends).toBe(0);
  });

  it('reports the fit-score spread of each arm and stores it with the day', async () => {
    await openToOwner();
    const hand = await sends('hand', 4, 0, { users: people.slice(0, 4) });
    for (const [i, a] of hand.entries()) {
      const m = await q(
        "INSERT INTO matches (user_id, job_id, score, policy_version, status) VALUES ($1, $2, $3, 'p1', 'scored') RETURNING id",
        [a.user_id, world.jobId, 20 * (i + 1)],
      );
      await q('UPDATE applications SET match_id = $2 WHERE id = $1', [
        a.id,
        (m.rows[0] as { id: string }).id,
      ]);
    }
    const w = await window();
    expect(w.hand.fit).toEqual({ p25: 35, p50: 50, p75: 65 });
    expect(w.auto.fit).toBeNull();
    expect(await record({ decision: 'insufficient_sample' })).toBe('insufficient_sample');
    const { rows } = await q(
      'SELECT fit_hand_p25, fit_hand_p50, fit_hand_p75, fit_auto_p50 FROM send_route_health',
    );
    const row: unknown = rows[0];
    expect(row).toEqual({
      fit_hand_p25: 35,
      fit_hand_p50: 50,
      fit_hand_p75: 65,
      fit_auto_p50: null,
    });
    expect((await routeRow()).audience).toBe('owner');
  });

  it('an incident closes at once, and the record refuses a day that ignores it', async () => {
    await openToOwner();
    const [a] = await sends('hand', 1, 0);
    await q(
      `INSERT INTO auto_attempts (user_id, application_id, token_hash, target_host, state, result, settled_at, expires_at)
       VALUES ($1, $2, $3, 'boards.greenhouse.io', 'settled', '{"outcome":"refused","reasons":["submit_without_intent"]}', now(), now())`,
      [a?.user_id, a?.id, 'c'.repeat(64)],
    );
    expect((await window()).incident).toBe('submit_without_intent');
    expect(await code(record({ decision: 'no_change' }))).toBe('23514');
    expect(await code(record({ decision: 'close', reason: 'confirmations_dropped' }))).toBe(
      '23514',
    );
    const yesterday = new Date(Date.now() - 86_400_000);
    expect(await record({ decision: 'close', reason: 'submit_without_intent' }, yesterday)).toBe(
      'close',
    );
    expect(await routeRow()).toMatchObject({
      audience: 'nobody',
      closed_reason: 'submit_without_intent',
    });
    // After the close the old incident no longer counts, and a closed route only records.
    expect((await window()).incident).toBeNull();
    expect(await record({ decision: 'no_change' })).toBe('already_closed');
  });

  it('trips on a duplicate send to one job and on a mishandled check', async () => {
    await openToOwner();
    const [first] = await sends('auto', 1, 0, { users: [people[0] ?? ''], job: world.jobId });
    await sends('auto', 1, 0, { users: [first?.user_id ?? ''], job: world.jobId });
    expect((await window()).incident).toBe('duplicate_send');
    for (const t of ['email_events', 'auto_attempts', 'applications']) await q(`DELETE FROM ${t}`);
    await q(
      `INSERT INTO send_pilot_runs (ats, route, attempt_id, pilot_user_id, verdict, check_class, confirmed_on_page, confirmed_by_email, recorded_by, trace_id)
       VALUES ('greenhouse', 'runner', $1, $2, 'check_mishandled', 'interactive', true, false, $3, 't')`,
      [randomUUID(), owner, staff],
    );
    expect((await window()).incident).toBe('check_mishandled');
    expect((await window('greenhouse', 'extension')).incident).toBeNull();
  });

  it('answers only the worker under scope send_health with no user, as of about now', async () => {
    expect(await code(world.windowUnderScope('ops_metrics'))).toBe('42501');
    expect(
      await code(
        world.app.execute(sql`SELECT * FROM app_send_route_window('greenhouse', 'runner', now())`),
      ),
    ).toBe('42501');
    expect(await code(window('greenhouse', 'runner', new Date(Date.now() - 3 * 86_400_000)))).toBe(
      '22023',
    );
    expect(await code(asSystem((tx) => tx.execute(sql`SELECT * FROM send_route_health`)))).toBe(
      '42501',
    );
    expect(
      await code(
        asSystem((tx) =>
          tx.execute(
            sql`SELECT app_record_route_health('greenhouse', 'runner', now(), 'widen', NULL, NULL, 't')`,
          ),
        ),
      ),
    ).toBe('22023');
  });
});
