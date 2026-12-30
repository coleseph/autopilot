/**
 * T-728 D1: boots the real processes for the system test, the way `pnpm dev:stack` does (same
 * stackSpecs, so the wiring is the deployed wiring), plus the system-test settings:
 *
 * - FIXTURE_NETWORK_ORIGIN on the API and workers (D2), and the egress guard preloaded into every
 *   process (review condition 2);
 * - DEV_OBJECT_DIR shared by the API and workers (D4), RESUME_EXTRACT_LOCAL on the general worker
 *   (D5), SCHEDULE_SCALE on both workers (D7), LLM_MODE=scripted on general (D12').
 *
 * Every output line is kept per process, for the step 9 checks (refusal count, error lines, the
 * S3-field log patterns). Fresh secrets every run; nothing is written outside the run directory.
 *
 * Database logins (T-728 part 3, design section 5): `logins` gives each service its own
 * deployed-shaped login (NOSUPERUSER, NOBYPASSRLS, a member of its group role only), as the
 * runbook db-iam.md table assigns them: api the app login, the general worker the worker login,
 * the privacy worker the privacy login, the gmail worker the gmail login (CO-18). A superuser connection would hide a failed
 * `SET ROLE autopilot_app` and bypass RLS for any query that sets no role. `databaseUrl` stays
 * the fallback for a process the map leaves out.
 */
import type { ChildProcess } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import {
  launch,
  mergeSecrets,
  stackSpecs,
  waitReady,
  type ProcessSpec,
  type Secrets,
} from '../dev/dev-stack.js';

const GUARD = fileURLToPath(new URL('./egress-guard.mjs', import.meta.url));

export interface SystemStackOptions {
  readonly databaseUrl: string;
  /** DATABASE_URL per process name, for the deployed-shaped logins. */
  readonly logins?: Readonly<Record<string, string>>;
  readonly fixtureOrigin: string;
  readonly objectDir: string;
  readonly scheduleScale?: number;
  /** Leave out a process (for the AC 3 mutation run, or a partial journey). */
  readonly skip?: readonly string[];
  /** Extra env per process name (the mutation check turns a consumer off this way). */
  readonly extraEnv?: Readonly<Record<string, Readonly<Record<string, string>>>>;
  /** The run's generated secrets; fresh when left out (T-810 journeys read them back). */
  readonly secrets?: Secrets;
  /**
   * T-810 journey 7: a second API task, `api2`, on this port: the API's command, login and env
   * (extraEnv `api` first, then `api2`), as a second Fargate task behind the load balancer would be.
   */
  readonly secondApiPort?: number;
}

export interface SystemStack {
  readonly logs: ReadonlyMap<string, readonly string[]>;
  /** The secrets every process was started with (T-810 journey 5 signs an aged session context). */
  readonly secrets: Secrets;
  /** Refusals the egress guard printed, by process. */
  egressRefusals(): Record<string, number>;
  stop(): Promise<void>;
}

/** Fixture-only Gmail settings: no real Google project, client or Pub/Sub topic exists. */
export const GMAIL_ENV = {
  api: {
    GOOGLE_OAUTH_CLIENT_ID: 'fixture-client-id.apps.fixture.test',
    GOOGLE_OAUTH_CLIENT_SECRET: 'fixture-client-secret-0001',
    GMAIL_REDIRECT_URI: 'http://localhost:3000/settings/inbox/callback',
    GMAIL_PUSH_AUDIENCE: 'http://localhost:8080/v1/inbox/gmail/push',
    GMAIL_PUSH_SERVICE_ACCOUNT: 'gmail-push@fixture-project.iam.gserviceaccount.com',
    GMAIL_PUSH_SUBSCRIPTION: 'projects/fixture-project/subscriptions/gmail-push',
  },
  // CO-18: only the gmail worker role holds the Gmail group; the general worker refuses it.
  gmail: {
    GOOGLE_OAUTH_CLIENT_ID: 'fixture-client-id.apps.fixture.test',
    GOOGLE_OAUTH_CLIENT_SECRET: 'fixture-client-secret-0001',
    GMAIL_REDIRECT_URI: 'http://localhost:3000/settings/inbox/callback',
    GMAIL_PUSH_TOPIC: 'projects/fixture-project/topics/gmail-push',
  },
} as const;

/** The gmail worker's health port: next to the dev stack's two workers. */
export const GMAIL_HEALTH_PORT = 8093;

/**
 * The dev stack runs no gmail worker (it has no Gmail settings, and the gmail role refuses to boot
 * without them). The system test turns Gmail on, so it adds one: the general worker's command and
 * base env as role gmail, started with the privacy worker once general has set up DBOS (CO-18).
 */
function withGmailWorker(specs: ProcessSpec[]): ProcessSpec[] {
  const general = specs.find((s) => s.name === 'general');
  if (general === undefined) return specs;
  const gmail: ProcessSpec = {
    ...general,
    name: 'gmail',
    env: { ...general.env, WORKER_ROLE: 'gmail', HEALTH_PORT: String(GMAIL_HEALTH_PORT) },
    ready: `http://127.0.0.1:${String(GMAIL_HEALTH_PORT)}/readyz`,
    stage: 2,
  };
  return [...specs, gmail];
}

/** The crawl worker's health port: next to the gmail worker's. */
export const CRAWL_HEALTH_PORT = 8094;

/**
 * T-950 part 3: the crawl is not a scheduled job of the general worker any more; the journeys'
 * boards are crawled by the crawl role's lane loops. The general worker's command and base env as
 * role crawl (on the fixture network, with the same worker login), started once general has set up
 * DBOS.
 */
function withCrawlWorker(specs: ProcessSpec[]): ProcessSpec[] {
  const general = specs.find((s) => s.name === 'general');
  if (general === undefined) return specs;
  const crawl: ProcessSpec = {
    ...general,
    name: 'crawl',
    env: { ...general.env, WORKER_ROLE: 'crawl', HEALTH_PORT: String(CRAWL_HEALTH_PORT) },
    ready: `http://127.0.0.1:${String(CRAWL_HEALTH_PORT)}/readyz`,
    stage: 2,
  };
  return [...specs, crawl];
}

/** A second API task with the first one's command and env on its own port (T-810 journey 7). */
function withSecondApi(specs: ProcessSpec[], port: number | undefined): ProcessSpec[] {
  const api = specs.find((s) => s.name === 'api');
  if (api === undefined || port === undefined) return specs;
  const api2: ProcessSpec = {
    ...api,
    name: 'api2',
    env: { ...api.env, PORT: String(port) },
    ready: `http://127.0.0.1:${String(port)}/readyz`,
  };
  return [...specs, api2];
}

function loginEnv(url: string | undefined): Record<string, string> {
  return url === undefined ? {} : { DATABASE_URL: url };
}

function loginFor(opts: SystemStackOptions, role: string): string | undefined {
  return opts.logins?.[role] ?? (role === 'crawl' ? opts.logins?.['general'] : undefined);
}

/** Adds the system-test settings to the dev-stack specs. Pure, so it is unit-tested. */
export function systemSpecs(opts: SystemStackOptions): ProcessSpec[] {
  const secrets = opts.secrets ?? mergeSecrets('').secrets;
  const scale = String(opts.scheduleScale ?? 600);
  return withSecondApi(
    withCrawlWorker(withGmailWorker(stackSpecs(opts.databaseUrl, secrets))),
    opts.secondApiPort,
  )
    .filter((s) => !(opts.skip ?? []).includes(s.name))
    .map((spec) => {
      // The second API task is the API: same login, same settings, then its own overrides.
      const role = spec.name === 'api2' ? 'api' : spec.name;
      const env: Record<string, string> = {
        ...spec.env,
        NODE_OPTIONS: `--import ${GUARD}`,
        // The crawl worker connects as the general worker's login (the worker group role).
        ...loginEnv(loginFor(opts, role)),
        ...(opts.extraEnv?.[role] ?? {}),
        ...(role === spec.name ? {} : (opts.extraEnv?.[spec.name] ?? {})),
      };
      // Next dev asks the npm registry for its latest version at boot. A registry on a closed
      // loopback port fails fast, stays inside the guard, and Next carries on (staleness unknown).
      if (spec.name === 'web') env.npm_config_registry = 'http://127.0.0.1:9/';
      if (spec.name !== 'web') {
        env.ENV = 'test';
        env.FIXTURE_NETWORK_ORIGIN = opts.fixtureOrigin;
        env.DEV_OBJECT_DIR = opts.objectDir;
      }
      if (['general', 'privacy', 'gmail', 'crawl'].includes(spec.name)) env.SCHEDULE_SCALE = scale;
      // D8: the Gmail group on, pointed at the fixture Google (FIXTURE_NETWORK_ORIGIN routes it).
      if (role === 'api' || role === 'gmail') Object.assign(env, GMAIL_ENV[role]);
      // D12': the gmail worker's mail classifier uses the same deterministic responders.
      if (spec.name === 'gmail') env.LLM_MODE = 'scripted';
      if (spec.name === 'general') {
        env.RESUME_EXTRACT_LOCAL = '1';
        // D12': deterministic responders instead of replay (fixtures/llm-script).
        env.LLM_MODE = 'scripted';
      }
      return { ...spec, env };
    });
}

export async function startSystemStack(opts: SystemStackOptions): Promise<SystemStack> {
  const secrets = opts.secrets ?? mergeSecrets('').secrets;
  const specs = systemSpecs({ ...opts, secrets });
  const logs = new Map<string, string[]>();
  const children: ChildProcess[] = [];
  const sink = (name: string, line: string) => {
    let list = logs.get(name);
    if (list === undefined) logs.set(name, (list = []));
    list.push(line);
    if (process.env['SYSTEM_TEST_VERBOSE'] === '1')
      process.stdout.write(`${`[${name}]`.padEnd(10)}${line}\n`);
  };
  // Waits for 'close', not 'exit': the pipes close only once every process in the group has
  // exited, so the grandchildren's last lines (the egress guard's exit count) are captured too.
  const closed = new WeakSet<ChildProcess>();
  const stop = async () => {
    await Promise.all(
      children.map(
        (child) =>
          new Promise<void>((resolve) => {
            if (closed.has(child) || child.pid === undefined) {
              resolve();
              return;
            }
            child.once('close', () => {
              resolve();
            });
            try {
              process.kill(-child.pid, 'SIGTERM');
            } catch {
              // The leader is gone; 'close' still fires once the group's pipes shut.
            }
            setTimeout(() => {
              try {
                if (child.pid !== undefined) process.kill(-child.pid, 'SIGKILL');
              } catch {
                // gone
              }
            }, 10_000).unref();
            // A process that left the group could hold a pipe open; never wait on it forever.
            setTimeout(resolve, 20_000).unref();
          }),
      ),
    );
  };
  try {
    // Same staging as dev:stack: DBOS on a fresh database deadlocks if two workers init at once.
    for (const stage of [1, 2] as const)
      await Promise.all(
        specs
          .filter((s) => s.stage === stage)
          .map(async (spec) => {
            const child = launch(spec, sink);
            child.once('close', () => closed.add(child));
            children.push(child);
            await waitReady(spec.ready, child, 240_000).catch((err: unknown) => {
              const tail = (logs.get(spec.name) ?? []).slice(-20).join('\n');
              throw new Error(
                `${spec.name} did not become ready: ${err instanceof Error ? err.message : 'failed'}\n${tail}`,
              );
            });
          }),
      );
  } catch (err) {
    await stop();
    throw err;
  }
  return {
    logs,
    secrets,
    egressRefusals: () =>
      Object.fromEntries(
        [...logs].map(([name, lines]) => [
          name,
          lines.filter((l) => l.startsWith('[egress-guard] refused')).length,
        ]),
      ),
    stop,
  };
}
