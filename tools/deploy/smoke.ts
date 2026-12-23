/**
 * Post-deploy smoke test (T-702 section 8). Read-only: three GETs against the public hosts. It never
 * signs in, never sends a cookie or a body, and never follows a redirect, so it cannot reach an
 * employer or a login provider (CLAUDE.md: no login wall, no submission from tests).
 *
 * Passes only when, within the deadline, one full round succeeds:
 *   api /readyz 200 · app /login 200 with a CSP header and the sign-in link · app /readyz 200
 * (the last proves web reaches the API through Service Connect).
 */

export interface SmokeOptions {
  readonly apiOrigin: string;
  readonly appOrigin: string;
  readonly fetchFn?: typeof fetch;
  readonly timeoutMs?: number;
  readonly intervalMs?: number;
  readonly requestTimeoutMs?: number;
  readonly sleep?: (ms: number) => Promise<void>;
  readonly now?: () => number;
}

export interface CheckResult {
  readonly name: string;
  readonly ok: boolean;
  readonly detail: string;
}

export interface SmokeResult {
  readonly ok: boolean;
  readonly attempts: number;
  /** The last round's results. */
  readonly checks: readonly CheckResult[];
}

const LOCAL = /^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/u;

export function assertOrigin(origin: string): string {
  const clean = origin.replace(/\/+$/u, '');
  if (!/^https:\/\/[a-z0-9.-]+(:\d+)?$/u.test(clean) && !LOCAL.test(clean))
    throw new Error(`smoke origin must be an https origin: ${origin}`);
  return clean;
}

async function get(
  fetchFn: typeof fetch,
  url: string,
  timeoutMs: number,
): Promise<{ status: number; headers: Headers; body: string }> {
  const res = await fetchFn(url, {
    method: 'GET',
    redirect: 'manual',
    credentials: 'omit',
    signal: AbortSignal.timeout(timeoutMs),
    headers: { accept: 'text/html,application/json', 'user-agent': 'autopilot-deploy-smoke' },
  });
  return { status: res.status, headers: res.headers, body: await res.text() };
}

async function round(
  fetchFn: typeof fetch,
  api: string,
  app: string,
  timeoutMs: number,
): Promise<CheckResult[]> {
  const run = async (
    name: string,
    url: string,
    verify: (r: { status: number; headers: Headers; body: string }) => string | undefined,
  ): Promise<CheckResult> => {
    try {
      const problem = verify(await get(fetchFn, url, timeoutMs));
      return problem === undefined
        ? { name, ok: true, detail: 'ok' }
        : { name, ok: false, detail: problem };
    } catch (err) {
      return { name, ok: false, detail: err instanceof Error ? err.message : 'request failed' };
    }
  };
  const status200 = (r: { status: number }): string | undefined =>
    r.status === 200 ? undefined : `status ${String(r.status)}`;
  return [
    await run('api /readyz', `${api}/readyz`, status200),
    await run('app /login', `${app}/login`, (r) => {
      if (r.status !== 200) return `status ${String(r.status)}`;
      if (!r.headers.has('content-security-policy')) return 'no content-security-policy header';
      if (!r.body.includes('href="/auth/login"')) return 'sign-in link missing';
      return undefined;
    }),
    await run('app /readyz (web to api)', `${app}/readyz`, status200),
  ];
}

export async function smoke(options: SmokeOptions): Promise<SmokeResult> {
  const api = assertOrigin(options.apiOrigin);
  const app = assertOrigin(options.appOrigin);
  const fetchFn = options.fetchFn ?? fetch;
  const now = options.now ?? Date.now;
  const sleep = options.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const deadline = now() + (options.timeoutMs ?? 120_000);
  const interval = options.intervalMs ?? 5_000;
  const requestTimeout = options.requestTimeoutMs ?? 10_000;
  let attempts = 0;
  for (;;) {
    attempts += 1;
    const checks = await round(fetchFn, api, app, requestTimeout);
    if (checks.every((c) => c.ok)) return { ok: true, attempts, checks };
    if (now() + interval >= deadline) return { ok: false, attempts, checks };
    await sleep(interval);
  }
}

export function formatSmoke(result: SmokeResult): string {
  return [
    `smoke ${result.ok ? 'passed' : 'FAILED'} after ${String(result.attempts)} attempt(s)`,
    ...result.checks.map((c) => `  ${c.ok ? 'ok  ' : 'FAIL'} ${c.name}: ${c.detail}`),
  ].join('\n');
}
