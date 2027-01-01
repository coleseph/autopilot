/**
 * T-959 part 3, tests only: puts a send route into the state the hold is about (open to the owner
 * or closed, last changed some hours ago) and writes a health row of a given age. Tests of the
 * read views, the gauge and the admin page need a held route and no test may call the real
 * writers for it (send-routes.test.ts lists this file). The superuser pool only; never `everyone`.
 */
interface Queryable {
  query(text: string, values?: unknown[]): Promise<unknown>;
}
type Route = {
  readonly ats: 'greenhouse' | 'lever' | 'ashby';
  readonly route: 'runner' | 'extension';
};

export async function setSendRouteAgeForTest(
  pool: Queryable,
  at: Route & { readonly audience: 'owner' | 'nobody'; readonly changedHoursAgo: number },
): Promise<void> {
  await pool.query(
    `UPDATE send_routes SET audience = $3, changed_at = now() - make_interval(hours => $4::int)
      WHERE ats = $1 AND route = $2`,
    [at.ats, at.route, at.audience, at.changedHoursAgo],
  );
}

export async function addRouteHealthRowForTest(
  pool: Queryable,
  at: Route & { readonly hoursAgo: number },
): Promise<void> {
  await pool.query(
    `INSERT INTO send_route_health (ats, route, ran_on, window_start, window_end, n_auto, confirmed_auto,
                                    n_hand, confirmed_hand, decision, recorded_by, trace_id, recorded_at)
     VALUES ($1, $2, (now() - make_interval(hours => $3::int))::date, now() - interval '28 days',
             now() - interval '72 hours', 0, 0, 0, 0, 'insufficient_sample', 'system:send_pilot',
             'trace-hold-test', now() - make_interval(hours => $3::int))`,
    [at.ats, at.route, at.hoursAgo],
  );
}
