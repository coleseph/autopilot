/**
 * Load against an API that is already running (T-729). Judges each hot route against `budgets.ts`
 * and exits 1 when a budget is exceeded.
 *
 *   BASE_URL=http://127.0.0.1:3001 SESSION_COOKIE='ap_session=...' PROFILE_ID=<uuid> \
 *     pnpm load:remote
 *
 * The caller supplies a signed-in session cookie for a seeded user; this script never signs in and
 * never touches a real service. `pnpm load` does all of it in one process (harness.ts).
 */
import { HOT_ROUTES, judgeAll } from './budgets';
import { measureAll } from './measure';

const need = (name: string): string => {
  const v = process.env[name];
  if (v === undefined || v === '') throw new Error(`${name} is required`);
  return v;
};

const results = await measureAll(
  need('BASE_URL'),
  [{ cookie: need('SESSION_COOKIE'), profileId: need('PROFILE_ID') }],
  {
    seconds: Number(process.env['DURATION_S'] ?? 20),
    ratePerUser: Number(process.env['RATE_PER_USER'] ?? 4),
  },
);
const { ok, verdicts } = judgeAll(HOT_ROUTES, results);
console.table(results);
for (const v of verdicts) if (!v.ok) console.error(`${v.id}: ${v.reasons.join('; ')}`);
if (!ok) process.exitCode = 1;
