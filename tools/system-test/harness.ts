/**
 * T-810: one setup for the journeys after the first (docs/plan/08_IMPLEMENTATION_ROADMAP.md T-810).
 * Each journey file boots its own stack from a clean database, on the same harness as the core
 * journey (T-728): the deploy's migrate entry, deployed-shaped logins, the fixture network, the
 * scripted LLM, and the egress guard in every process. Files run one at a time on a runner (the
 * processes use fixed ports); CI spreads them over shards.
 *
 * `finish()` stops the stack and returns the step 9 checks (egress refusals, S3 fields in logs), so
 * every journey proves AC 3 (no real host) on its own run.
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type pg from 'pg';
import { runMigrate } from '../../apps/api/src/migrate-main.js';
import {
  createTestDatabase,
  loginDataAccess,
  type LoginKind,
  type TestDatabase,
} from '../../packages/db/src/__tests__/db.js';
import type { DataAccessHandle } from '../../packages/db/src/index.js';
import { createDatabase, createPool, type Database } from '../../packages/db/src/client.js';
import { importTitleCatalog } from '../../packages/db/src/seed/titles/import.js';
import { openDevObjectDir } from '../../packages/files/src/index.js';
import { startSystemFixtures, type SystemFixtures } from '../../fixtures/system/src/index.js';
import { DEV_EMAIL } from '../dev/dev-stack.js';
import { signIn, type Api } from './session.js';
import {
  egressSummary,
  s3LogFindings,
  type EgressSummary,
  type S3Finding,
} from './steps/checks.js';
import { startSystemStack, type SystemStack, type SystemStackOptions } from './stack.js';
import { waitFor } from './wait.js';

export interface BootOptions {
  readonly extraEnv?: SystemStackOptions['extraEnv'];
  /** Override a process's login (a mutation run gives the API the superuser, for example). */
  readonly logins?: Readonly<Record<string, string>>;
  /** Boot a second API task on this port (T-810 journey 7). */
  readonly secondApiPort?: number;
}

export interface System {
  readonly pool: pg.Pool;
  readonly databaseUrl: string;
  readonly fixtures: SystemFixtures;
  readonly stack: SystemStack;
  /** The dev object directory the API and workers share (DEV_OBJECT_DIR). */
  readonly objectDir: string;
  /**
   * A data-access handle on a deployed-shaped login, for a harness step that plays a writer the
   * stack has no fixture for (the billing sync's saveBillingState). Closed by finish().
   */
  dataAs(kind: LoginKind): Promise<DataAccessHandle>;
  /**
   * A Drizzle database on a deployed-shaped login, for a harness step that plays a caller with no
   * process in the stack (the admin app's support functions, T-810 journey 6). Closed by finish().
   */
  databaseAs(kind: LoginKind): Promise<Database>;
  /** Signs in as `email` through the web app (the dev sign-in reads the user file). */
  signInAs(email: string): Promise<{ api: Api; jar: Map<string, string> }>;
  /** Prints the fixture misses and the processes' error lines; call from afterEach on failure. */
  dump(): void;
  /** Stops everything and returns the run's egress and S3 log checks. */
  finish(): Promise<{ egress: EgressSummary; s3: readonly S3Finding[] }>;
}

const BASE = process.env['DATABASE_URL'];

/** Locally a journey skips without a database; in CI a missing DATABASE_URL is a broken job. */
export function haveDatabase(): boolean {
  if (BASE === undefined && process.env['CI'] === 'true')
    throw new Error('DATABASE_URL is unset in CI: the system journeys would be skipped');
  return BASE !== undefined;
}

export async function bootSystem(opts: BootOptions = {}): Promise<System> {
  let tdb: TestDatabase | undefined;
  let fixtures: SystemFixtures | undefined;
  let stack: SystemStack | undefined;
  const scratch = mkdtempSync(join(tmpdir(), 'system-journey-'));
  const userFile = join(scratch, 'dev-user');
  let cleaned: Promise<void> | undefined;
  const handles: DataAccessHandle[] = [];
  const pools: pg.Pool[] = [];
  // Runs once: finish() and afterAll may both call it.
  const cleanup = () =>
    (cleaned ??= (async () => {
      for (const h of handles) await h.close();
      for (const p of pools.splice(0)) await p.end();
      await stack?.stop();
      await fixtures?.close();
      await tdb?.drop();
      rmSync(scratch, { recursive: true, force: true });
    })());
  try {
    tdb = await createTestDatabase({ migrate: false });
    const url = new URL(BASE ?? '');
    url.pathname = `/${tdb.name}`;
    const databaseUrl = url.href;
    const migrated: string[] = [];
    const code = await runMigrate({ DATABASE_URL: databaseUrl }, (l) => migrated.push(l));
    if (code !== 0) throw new Error(`migrate failed: ${migrated.join('; ')}`);
    const pool = tdb.pool;
    await importTitleCatalog(pool, []);
    const logins = {
      api: await tdb.loginUrl('app'),
      general: await tdb.loginUrl('worker'),
      privacy: await tdb.loginUrl('privacy'),
      gmail: await tdb.loginUrl('gmail'),
      ...opts.logins,
    };
    const dir = mkdtempSync(join(scratch, 'objects-'));
    fixtures = await startSystemFixtures({
      objectDir: await openDevObjectDir(dir, 'http://127.0.0.1:0'),
    });
    stack = await startSystemStack({
      databaseUrl,
      logins,
      fixtureOrigin: fixtures.origin,
      objectDir: dir,
      ...(opts.secondApiPort === undefined ? {} : { secondApiPort: opts.secondApiPort }),
      extraEnv: {
        ...opts.extraEnv,
        api: { AUTH_DEV_USER_FILE: userFile, ...opts.extraEnv?.['api'] },
      },
    });
    // The worker seeds the Question Intent Library on its schedule (#496); drafts need it.
    await waitFor('intent catalog seeded by the worker', {
      pool,
      timeoutMs: 120_000,
      probe: async () => {
        const r = await pool.query<{ n: number }>(
          'SELECT count(*)::int AS n FROM question_intents',
        );
        const n = r.rows[0]?.n ?? 0;
        return { done: n > 0, seen: `${String(n)} intents` };
      },
    });
    const fx = fixtures;
    const st = stack;
    const db = tdb;
    return {
      pool,
      databaseUrl,
      fixtures: fx,
      stack: st,
      objectDir: dir,
      dataAs: async (kind) => {
        const h = await loginDataAccess(db, kind, { max: 2 });
        handles.push(h);
        return h;
      },
      databaseAs: async (kind) => {
        const p = createPool({ connectionString: await db.loginUrl(kind), max: 2 });
        pools.push(p);
        return createDatabase(p);
      },
      signInAs: (email) => signIn({ as: email, userFile }),
      dump: () => {
        process.stdout.write(`[fixtures] misses ${JSON.stringify(fx.misses)}\n`);
        for (const [name, lines] of st.logs)
          for (const l of lines
            .filter((x) => /"level":"(error|warn)"|Error|refused/.test(x))
            .slice(-15))
            process.stdout.write(`[${name}] ${l}\n`);
      },
      finish: async () => {
        await cleanup();
        return { egress: egressSummary(st.logs), s3: s3LogFindings(st.logs) };
      },
    };
  } catch (err) {
    await cleanup();
    throw err;
  }
}

/** The dev stack's default user, for journeys that need only one. */
export const DEFAULT_USER = DEV_EMAIL;
