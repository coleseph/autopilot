/**
 * Load runner (T-729). Drives each hot route with autocannon against a running API and judges the
 * results against `budgets.ts`. Exits 1 when any budget is exceeded.
 *
 *   BASE_URL=http://127.0.0.1:3001 SESSION_COOKIE='ap_session=...' PROFILE_ID=<uuid> \
 *     pnpm load
 *
 * The caller starts the API (dev stack, seeded by `pnpm --filter @autopilot/db bench` data or the
 * capacity seed) and supplies a signed-in session cookie for a seeded user; this script never signs
 * in itself and never touches a real service. Requests are GET only.
 */
import autocannon from 'autocannon';
import { HOT_ROUTES, judgeAll, type RouteResult } from './budgets';

const need = (name: string): string => {
  const v = process.env[name];
  if (v === undefined || v === '') throw new Error(`${name} is required`);
  return v;
};

async function measure(
  base: string,
  cookie: string,
  profileId: string,
  route: (typeof HOT_ROUTES)[number],
  seconds: number,
  connections: number,
): Promise<RouteResult> {
  const result = await autocannon({
    url: `${base}${route.path.replace(':profileId', profileId)}`,
    method: route.method,
    headers: { cookie },
    duration: seconds,
    connections,
  });
  return {
    id: route.id,
    requests: result.requests.total,
    non2xx: result.non2xx + result.errors + result.timeouts,
    p50Ms: result.latency.p50,
    // autocannon reports p97.5, not p95: judging on it is slightly stricter than the budget says.
    p95Ms: result.latency.p97_5,
  };
}

async function main(): Promise<void> {
  const base = need('BASE_URL');
  const cookie = need('SESSION_COOKIE');
  const profileId = need('PROFILE_ID');
  const seconds = Number(process.env['DURATION_S'] ?? 20);
  const connections = Number(process.env['CONNECTIONS'] ?? 20);
  const results: RouteResult[] = [];
  for (const route of HOT_ROUTES)
    results.push(await measure(base, cookie, profileId, route, seconds, connections));
  const { ok, verdicts } = judgeAll(HOT_ROUTES, results);
  console.table(results);
  for (const v of verdicts) if (!v.ok) console.error(`${v.id}: ${v.reasons.join('; ')}`);
  if (!ok) process.exitCode = 1;
}

await main();
