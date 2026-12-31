/**
 * `pnpm dev:stack` (T-701 AC 5): the whole product on one machine with no cloud account.
 *
 * Starts the local Postgres, applies migrations, then runs the API (fake auth provider with the
 * dev sign-in), both worker roles (LLM replay) and the web app, each from source with only
 * environment variables, the same way the deployed processes boot. The processes share one local
 * KMS seed, so the workers can unwrap the per-user keys the API wrapped.
 *
 * DEV_STACK_DATABASE_URL, when set (CI), replaces the local dev database.
 *
 * Dev secrets are generated once into .local/dev-stack.env (gitignored, mode 0600) and reused, so
 * keys survive a restart. They are dev-only values and are never printed.
 *
 * `--check` boots everything, signs in through the web app the way a browser would, asserts the
 * Today page renders for the signed-in user, then stops (exit 0 on success).
 */
import { spawn, execFileSync, type ChildProcess } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { migrateDatabase } from '../../packages/db/src/migrate.js';

const ROOT = fileURLToPath(new URL('../../', import.meta.url));
const SECRETS_FILE = join(ROOT, '.local', 'dev-stack.env');
export const DEV_EMAIL = 'dev@autopilot.test';

export const PORTS = { web: 3000, api: 8080, general: 8091, privacy: 8092 } as const;
const WEB = `http://localhost:${PORTS.web}`;
const API = `http://localhost:${PORTS.api}`;

/** Every generated dev secret: name -> fresh value. */
export const SECRET_NAMES = [
  'AUTH_GRANT_KEY',
  'AUTH_CSRF_KEY',
  'AUTH_CONTEXT_KEY',
  'AUTH_REFRESH_PEPPER',
  'AUTH_COUNTER_KEY',
  'LOCAL_KMS_SEED',
  'CONTACT_KEYS',
  /** T-802: the web signs the visitor address with it and the API verifies (`1:<base64>`). */
  'CLIENT_ASSERTION_KEYS',
] as const;
export type Secrets = Record<(typeof SECRET_NAMES)[number], string>;

function freshSecret(name: (typeof SECRET_NAMES)[number]): string {
  if (name === 'LOCAL_KMS_SEED') return randomBytes(32).toString('base64');
  if (name === 'CONTACT_KEYS' || name === 'CLIENT_ASSERTION_KEYS')
    return `1:${randomBytes(32).toString('base64')}`;
  return randomBytes(36).toString('base64url');
}

/** Reads `KEY=value` lines, adds any missing secret, and keeps existing ones. */
export function mergeSecrets(existing: string): { secrets: Secrets; changed: boolean } {
  const found = new Map<string, string>();
  for (const line of existing.split('\n')) {
    const at = line.indexOf('=');
    if (at > 0) found.set(line.slice(0, at).trim(), line.slice(at + 1).trim());
  }
  let changed = false;
  const secrets = {} as Secrets;
  for (const name of SECRET_NAMES) {
    let value = found.get(name);
    if (value === undefined || value === '') {
      value = freshSecret(name);
      changed = true;
    }
    secrets[name] = value;
  }
  return { secrets, changed };
}

function loadSecrets(): Secrets {
  // Read without a separate existence check, so nothing can change between check and use.
  let existing = '';
  try {
    existing = readFileSync(SECRETS_FILE, 'utf8');
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw err;
  }
  const { secrets, changed } = mergeSecrets(existing);
  if (changed) {
    mkdirSync(join(ROOT, '.local'), { recursive: true });
    const body = SECRET_NAMES.map((n) => `${n}=${secrets[n]}`).join('\n');
    writeFileSync(SECRETS_FILE, `# Dev-only secrets for pnpm dev:stack. Never reuse.\n${body}\n`, {
      mode: 0o600,
    });
  }
  return secrets;
}

export interface ProcessSpec {
  readonly name: string;
  readonly command: readonly string[];
  readonly env: Readonly<Record<string, string>>;
  /** Polled until it answers 200. */
  readonly ready: string;
  /** Stage 2 starts once every stage-1 process is ready. */
  readonly stage: 1 | 2;
}

const TSX = ['pnpm', 'exec', 'tsx'];

function apiSpec(common: Record<string, string>, secrets: Secrets): ProcessSpec {
  return {
    name: 'api',
    command: [...TSX, 'apps/api/src/main.ts'],
    env: {
      ...common,
      PORT: String(PORTS.api),
      API_ORIGIN: API,
      AUTH_PROVIDER: 'fake',
      PUBLIC_SIGNUP: 'true',
      AUTH_DEV_EMAIL: DEV_EMAIL,
      AUTH_GRANT_KEY: secrets.AUTH_GRANT_KEY,
      AUTH_CSRF_KEY: secrets.AUTH_CSRF_KEY,
      AUTH_CONTEXT_KEY: secrets.AUTH_CONTEXT_KEY,
      AUTH_REFRESH_PEPPER: secrets.AUTH_REFRESH_PEPPER,
      AUTH_COUNTER_KEY: secrets.AUTH_COUNTER_KEY,
      CLIENT_ASSERTION_KEYS: secrets.CLIENT_ASSERTION_KEYS,
    },
    ready: `http://127.0.0.1:${PORTS.api}/readyz`,
    stage: 1,
  };
}

function webSpec(secrets: Secrets): ProcessSpec {
  return {
    name: 'web',
    command: [
      'pnpm',
      '--filter',
      '@autopilot/web',
      'exec',
      'next',
      'dev',
      '--webpack',
      '-p',
      String(PORTS.web),
    ],
    env: {
      API_INTERNAL_ORIGIN: `http://127.0.0.1:${PORTS.api}`,
      NEXT_PUBLIC_API_ORIGIN: API,
      CLIENT_ASSERTION_KEYS: secrets.CLIENT_ASSERTION_KEYS,
      NEXT_TELEMETRY_DISABLED: '1',
    },
    ready: `${WEB}/login`,
    stage: 1,
  };
}

/** The four processes and their environments. Pure, so the wiring is unit-tested. */
export function stackSpecs(databaseUrl: string, secrets: Secrets): ProcessSpec[] {
  const common = {
    ENV: 'dev',
    DATABASE_URL: databaseUrl,
    LOG_LEVEL: 'info',
    WEB_ORIGIN: WEB,
    LOCAL_KMS_SEED: secrets.LOCAL_KMS_SEED,
    CONTACT_KEYS: secrets.CONTACT_KEYS,
  };
  const worker = (role: 'general' | 'privacy'): ProcessSpec => ({
    name: role,
    command: [...TSX, 'apps/workers/src/main.ts'],
    env: {
      ...common,
      WORKER_ROLE: role,
      HEALTH_PORT: String(PORTS[role]),
      ...(role === 'general' ? { LLM_MODE: 'replay' } : {}),
    },
    ready: `http://127.0.0.1:${PORTS[role]}/readyz`,
    // The privacy worker waits for the general one, which initialises the DBOS system tables.
    stage: role === 'privacy' ? 2 : 1,
  });
  return [apiSpec(common, secrets), worker('general'), worker('privacy'), webSpec(secrets)];
}

/** Starts one process; each output line goes to `sink` (default: stdout with the process tag). */
export function launch(
  spec: ProcessSpec,
  sink: (name: string, line: string) => void = (name, line) => {
    process.stdout.write(`${`[${name}]`.padEnd(10)}${line}\n`);
  },
): ChildProcess {
  const [cmd, ...args] = spec.command as [string, ...string[]];
  const child = spawn(cmd, args, {
    cwd: ROOT,
    env: { PATH: process.env.PATH ?? '', HOME: process.env.HOME ?? '', ...spec.env },
    stdio: ['ignore', 'pipe', 'pipe'],
    detached: true,
  });
  for (const stream of [child.stdout, child.stderr])
    stream.on('data', (chunk: Buffer) => {
      for (const line of chunk.toString('utf8').split('\n'))
        if (line.trim() !== '') sink(spec.name, line);
    });
  return child;
}

export async function waitReady(
  url: string,
  child: ChildProcess,
  timeoutMs: number,
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (child.exitCode !== null) throw new Error(`exited with code ${String(child.exitCode)}`);
    try {
      const res = await fetch(url, { signal: AbortSignal.timeout(5_000) });
      if (res.ok) return;
    } catch {
      // not listening yet
    }
    await new Promise((r) => setTimeout(r, 500));
  }
  throw new Error(`not ready after ${String(timeoutMs / 1000)} s`);
}

/** A cookie jar just big enough for the sign-in check: name=value pairs from Set-Cookie. */
export function absorb(jar: Map<string, string>, res: Response): void {
  for (const c of res.headers.getSetCookie()) {
    const [pair] = c.split(';');
    const at = pair?.indexOf('=') ?? -1;
    if (pair === undefined || at <= 0) continue;
    const name = pair.slice(0, at);
    const value = pair.slice(at + 1);
    if (value === '' || /max-age=0/i.test(c)) jar.delete(name);
    else jar.set(name, value);
  }
}
export const cookieHeader = (jar: Map<string, string>) =>
  [...jar].map(([k, v]) => `${k}=${v}`).join('; ');

/** Signs in through the web app like a browser; returns the cookie jar (session and CSRF). */
export async function signInThroughWeb(
  web = WEB,
  extraHeaders: Record<string, string> = {},
): Promise<Map<string, string>> {
  const jar = new Map<string, string>();
  let url = `${web}/auth/login`;
  for (let hop = 0; hop < 5; hop++) {
    const res = await fetch(url, {
      headers: { ...extraHeaders, cookie: cookieHeader(jar) },
      redirect: 'manual',
    });
    absorb(jar, res);
    const next = res.headers.get('location');
    if (res.status < 300 || res.status >= 400 || next === null) break;
    url = new URL(next, url).href;
    if (new URL(url).pathname === '/' || url.includes('/login')) break;
  }
  if (url.includes('/login')) throw new Error('sign-in ended on the login page');
  if (!jar.has('__Host-ap_session')) throw new Error('sign-in set no session cookie');
  return jar;
}

/** Signs in through the web app like a browser and loads Today (AC 5). */
export async function checkSignedInToday(web = WEB): Promise<void> {
  const jar = await signInThroughWeb(web);
  const today = await fetch(`${web}/`, {
    headers: { cookie: cookieHeader(jar) },
    redirect: 'manual',
  });
  if (today.status !== 200) throw new Error(`Today answered ${String(today.status)}`);
  const html = await today.text();
  if (!html.includes('Today')) throw new Error('Today page did not render');
}

async function main(argv: readonly string[]): Promise<number> {
  const check = argv.includes('--check');
  // CI points at its Postgres service; locally the script starts the dev database.
  const databaseUrl =
    process.env.DEV_STACK_DATABASE_URL ??
    execFileSync('bash', [join(ROOT, 'scripts/dev-db.sh'), 'start'], { encoding: 'utf8' })
      .trim()
      .split('\n')
      .at(-1);
  if (databaseUrl === undefined) throw new Error('dev database did not start');
  process.stdout.write('[dev-stack] migrating the dev database\n');
  await migrateDatabase(databaseUrl);

  const specs = stackSpecs(databaseUrl, loadSecrets());
  const children: { spec: ProcessSpec; child: ChildProcess }[] = [];
  let stopping = false;
  const stopAll = () => {
    stopping = true;
    for (const { child } of children)
      if (child.exitCode === null && child.pid !== undefined)
        try {
          process.kill(-child.pid, 'SIGTERM');
        } catch {
          // already gone
        }
  };
  process.once('SIGINT', stopAll);
  process.once('SIGTERM', stopAll);
  let settle: (code: number) => void = () => undefined;
  const exited = new Promise<number>((resolve) => {
    settle = resolve;
  });
  const start = (spec: ProcessSpec) => {
    const child = launch(spec);
    children.push({ spec, child });
    child.once('exit', (code) => {
      if (!stopping) process.stderr.write(`[dev-stack] ${spec.name} exited (${String(code)})\n`);
      stopAll();
      settle(stopping && check ? 0 : 1);
    });
    return waitReady(spec.ready, child, 180_000).catch((err: unknown) => {
      throw new Error(`${spec.name}: ${err instanceof Error ? err.message : 'failed'}`);
    });
  };

  try {
    // Stage by stage: DBOS creates its system tables on a worker's first launch, and two workers
    // doing that at once on a fresh database deadlock. Later stages start once earlier ones are ready.
    for (const stage of [1, 2] as const)
      await Promise.all(specs.filter((s) => s.stage === stage).map(start));
    process.stdout.write(`[dev-stack] ready. Sign in at ${WEB}/auth/login as ${DEV_EMAIL}\n`);
    if (check) {
      await checkSignedInToday();
      process.stdout.write('[dev-stack] check passed: signed in and Today rendered\n');
      stopAll();
      await exited;
      return 0;
    }
  } catch (err) {
    process.stderr.write(`[dev-stack] ${err instanceof Error ? err.message : 'failed'}\n`);
    stopAll();
    await exited;
    return 1;
  }
  return exited;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  main(process.argv.slice(2)).then(
    (code) => process.exit(code),
    (err: unknown) => {
      process.stderr.write(`[dev-stack] ${err instanceof Error ? err.message : 'failed'}\n`);
      process.exit(1);
    },
  );
}
