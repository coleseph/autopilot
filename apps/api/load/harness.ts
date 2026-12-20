/**
 * `pnpm load`: one command, whole baseline (T-729 AC 1). Creates a throwaway database, seeds the
 * hot-path dataset, boots the real API process in this process (fake identity provider, no real
 * service reachable), signs in one seeded user over HTTP, measures every hot route, judges the
 * budgets, prints a markdown table for docs/runbooks/capacity.md and drops the database.
 *
 * LOAD_JOBS (50000), LOAD_USERS (200), LOAD_MATCHES per profile (200), LOAD_ACTIVE signed-in users (20), RATE_PER_USER requests per second each (4), DURATION_S (10). Needs DATABASE_URL pointing at a Postgres 16 server with pgvector.
 */
import { randomUUID } from 'node:crypto';
import { performance } from 'node:perf_hooks';
import type { OutboxTopic } from '@autopilot/contracts';
import { claimOutbox, createDataAccess } from '@autopilot/db';
import { main as startApi } from '../src/main';
import { createTestDatabase, type TestDatabase } from '@autopilot/db/testing';
import { seedHotPaths } from '@autopilot/db/seed-hot-paths';
import { HOT_ROUTES, judgeAll } from './budgets';
import { measureAll, type LoadUser } from './measure';

const num = (name: string, fallback: number) => Number(process.env[name] ?? fallback);
const secret = (name: string) => `${name}-`.padEnd(40, 'k');

/**
 * Signs one user in over HTTP. The sign-in routes allow 10 attempts a minute per client address,
 * so each user arrives from its own address (the harness boots the API behind one proxy hop).
 */
async function signIn(
  base: string,
  provider: FakeLike,
  idp: string,
  clientIp: string,
): Promise<string> {
  const user = { id: idp, email: `${idp}@example.test`, emailVerified: true };
  provider.registerUser(user);
  const code = `code_${randomUUID()}`;
  provider.script(code, { user, authMethod: 'passkey' });
  const jar = new Map<string, string>();
  const absorb = (res: Response) => {
    for (const line of res.headers.getSetCookie()) {
      const [pair = ''] = line.split(';');
      const eq = pair.indexOf('=');
      jar.set(pair.slice(0, eq), pair.slice(eq + 1));
    }
  };
  const header = () => [...jar].map(([k, v]) => `${k}=${v}`).join('; ');
  const start = await fetch(`${base}/v1/auth/sign-in`, {
    headers: { 'x-forwarded-for': clientIp },
  });
  absorb(start);
  const { authorizationUrl } = (await start.json()) as { authorizationUrl: string };
  const state = new URL(authorizationUrl).searchParams.get('state') ?? '';
  const done = await fetch(`${base}/v1/auth/callback?code=${code}&state=${state}`, {
    headers: { cookie: header(), 'x-forwarded-for': clientIp },
  });
  absorb(done);
  if (done.status !== 200) throw new Error(`sign-in failed: ${String(done.status)}`);
  return header();
}

/** How fast one worker connection can lease outbox rows (the dispatcher's database cost). */
async function outboxThroughput(
  pool: TestDatabase['pool'],
  connectionString: string,
  userId: string,
  rows: number,
) {
  // 'workflow.draft' carries two ids, so the claim's payload check passes (an invalid row is
  // marked dead, which would measure nothing).
  const topic: OutboxTopic = 'workflow.draft';
  await pool.query(
    `INSERT INTO outbox (user_id, topic, payload, idempotency_key, status, available_at)
     SELECT $1::uuid, $2::text, jsonb_build_object('applicationId', gen_random_uuid(), 'userId', $1::uuid::text),
            'load-' || g, 'pending', now() - interval '1 minute'
     FROM generate_series(1, $3::int) g`,
    [userId, topic, rows],
  );
  await pool.query('ANALYZE outbox');
  const data = createDataAccess({ connectionString, max: 2, applicationName: 'load-outbox' });
  const t0 = performance.now();
  let claimed = 0;
  for (;;) {
    const batch = await data.withSystemTx(
      { scope: 'outbox_drain', reason: 'load baseline', traceId: randomUUID() },
      (tx) => claimOutbox(tx, 50),
    );
    if (batch.length === 0) break;
    claimed += batch.length;
  }
  const ms = Math.round(performance.now() - t0);
  await data.close();
  return { rows: claimed, ms, perSecond: Math.round((claimed / Math.max(ms, 1)) * 1000) };
}

interface FakeLike {
  registerUser(u: { id: string; email: string; emailVerified: boolean }): void;
  script(code: string, s: { user: unknown; authMethod: string }): void;
}

const tdb = await createTestDatabase();
let code = 0;
try {
  const ids = await seedHotPaths(tdb.pool, {
    jobs: num('LOAD_JOBS', 50_000),
    users: num('LOAD_USERS', 200),
    matchesPerProfile: num('LOAD_MATCHES', 200),
    titles: 60,
  });
  const dbUrl = new URL(process.env['DATABASE_URL'] ?? '');
  dbUrl.pathname = `/${tdb.name}`;
  const started = await startApi({
    ENV: 'test',
    HOST: '127.0.0.1',
    PORT: '0',
    LOG_LEVEL: 'error',
    DATABASE_URL: dbUrl.href,
    TRUST_PROXY_HOPS: '1',
    DB_POOL_MAX: process.env['DB_POOL_MAX'] ?? '10',
    API_ORIGIN: 'http://127.0.0.1:8080',
    AUTH_PROVIDER: 'fake',
    AUTH_GRANT_KEY: secret('grant'),
    AUTH_CSRF_KEY: secret('csrf'),
    AUTH_CONTEXT_KEY: secret('context'),
    AUTH_REFRESH_PEPPER: secret('pepper'),
    AUTH_COUNTER_KEY: secret('counter'),
  });
  if (started === null) throw new Error('the API did not start');
  const addr = started.app.server.address();
  if (addr === null || typeof addr === 'string') throw new Error('no port');
  const base = `http://127.0.0.1:${String(addr.port)}`;
  const provider = (started.app.autopilot.auth as unknown as { provider: FakeLike }).provider;
  const active = Math.min(num('LOAD_ACTIVE', 20), ids.userIds.length);
  const who = await tdb.pool.query<{ id: string; workos_user_id: string }>(
    'SELECT id, workos_user_id FROM users WHERE id = ANY($1::uuid[])',
    [ids.userIds.slice(0, active)],
  );
  const users: LoadUser[] = [];
  for (const row of who.rows) {
    const at = ids.userIds.indexOf(row.id);
    users.push({
      cookie: await signIn(
        base,
        provider,
        row.workos_user_id,
        `10.1.${String(users.length >> 8)}.${String(users.length & 255)}`,
      ),
      profileId: ids.profileIds[at] ?? '',
    });
  }
  const results = await measureAll(base, users, {
    seconds: num('DURATION_S', 10),
    ratePerUser: num('RATE_PER_USER', 4),
  });
  const { ok, verdicts } = judgeAll(HOT_ROUTES, results);
  console.log('\n| route | requests | non-2xx | p50 ms | p95 ms | budget ms | verdict |');
  console.log('| --- | --- | --- | --- | --- | --- | --- |');
  for (const r of results) {
    const route = HOT_ROUTES.find((h) => h.id === r.id);
    const v = verdicts.find((x) => x.id === r.id);
    console.log(
      `| ${r.id} | ${r.requests} | ${r.non2xx} | ${r.p50Ms} | ${r.p95Ms} | ${route?.p95BudgetMs} | ${v?.ok ? 'ok' : (v?.reasons.join('; ') ?? '')} |`,
    );
  }
  const drain = await outboxThroughput(
    tdb.pool,
    dbUrl.href,
    ids.userIds[0] ?? '',
    num('LOAD_OUTBOX', 20_000),
  );
  console.log(
    `\nOutbox claim: ${drain.rows} rows in ${drain.ms} ms = ${drain.perSecond} rows/s (batches of 50, one connection)`,
  );
  if (!ok) code = 1;
  await started.stop(0);
} catch (err) {
  console.error(err instanceof Error ? (err.stack ?? err.message) : err);
  code = 1;
} finally {
  // Dropping with FORCE ends idle pooled connections; their error events are expected now.
  tdb.pool.on('error', () => undefined);
  await tdb.drop();
}
// Pools that an error left open would keep the process alive.
process.exit(code);
