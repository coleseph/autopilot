/**
 * The contract-true fake API (T-908 section 2). It serves seeded scenarios and checks both
 * directions against the Zod contracts (`check.ts` for the request, here for the response): a
 * request the real API would refuse, or a fixture that breaks its own response schema, is answered
 * with an error and recorded as a violation that every test and flow reads at its end. It binds
 * to 127.0.0.1 only. The control routes live on a second port the app is never given.
 */
import {
  STATUS_CODES,
  createServer,
  type IncomingMessage,
  type Server,
  type ServerResponse,
} from 'node:http';
import type { AddressInfo } from 'node:net';
import { ERROR_CODES, STATUS_BY_CODE, type ErrorCode } from '@autopilot/contracts';
import { check, issuesOf, type Stop } from './check.js';
import { isFailure, type CallRecord, type Scenario, type Violation } from './types.js';

export { FAKE_TOKEN, FAKE_USER } from './check.js';

const MAX_BODY_BYTES = 1024 * 1024;

export interface FakeApi {
  /** `http://127.0.0.1:<port>`: what the app under test gets as its API origin. */
  readonly origin: string;
  /** The control port: tests only, never given to the app. */
  readonly controlOrigin: string;
  scenario(name: string): void;
  violations(): readonly Violation[];
  calls(): readonly CallRecord[];
  reset(): void;
  close(): Promise<void>;
}

async function readBody(req: IncomingMessage): Promise<string> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    const buf = chunk as Buffer;
    size += buf.length;
    if (size > MAX_BODY_BYTES) throw new Error('body too large');
    chunks.push(buf);
  }
  return Buffer.concat(chunks).toString('utf8');
}

/** Only a real HTTP status reaches `writeHead`, whatever a fixture or a code table produced. */
function send(res: ServerResponse, status: number, body: unknown): void {
  // Pick the code from node's own table, so only a known status (never the input) reaches the head.
  const known = Object.keys(STATUS_CODES)
    .map(Number)
    .find((code) => code >= 200 && code === status);
  res.statusCode = known ?? 500;
  res.setHeader('content-type', 'application/json');
  res.end(JSON.stringify(body));
}

function envelope(code: ErrorCode, message: string, issues: Violation['issues'] = []) {
  return {
    error: {
      code,
      message,
      traceId: '0'.repeat(32),
      ...(issues.length > 0 ? { details: issues.map((i) => ({ ...i })) } : {}),
    },
  };
}

/** The scenario table and what the run recorded. */
class Harness {
  violations: Violation[] = [];
  calls: CallRecord[] = [];
  private bound = new Map<string, (req: unknown) => unknown>();
  private active: string;
  private readonly byName: Map<string, Scenario>;

  constructor(scenarios: readonly Scenario[], initial: string | undefined) {
    this.byName = new Map(scenarios.map((s) => [s.name, s]));
    this.active = initial ?? scenarios[0]?.name ?? '';
    this.reset();
  }

  /** Starts a scenario with fresh state and an empty record. */
  select(name: string): void {
    if (!this.byName.has(name)) throw new Error(`unknown scenario ${name}`);
    this.active = name;
    this.reset();
  }

  reset(): void {
    this.violations = [];
    this.calls = [];
    this.bound =
      this.byName.get(this.active)?.start() ?? new Map<string, (req: unknown) => unknown>();
  }

  /**
   * Runs the fixture bound to a contract id. The handler is found by comparing against the table's
   * own keys, so what runs never depends on a name taken from the request.
   */
  run(
    id: string,
    request: unknown,
  ): { readonly found: false } | { readonly found: true; readonly result: unknown } {
    for (const [key, fn] of this.bound) if (key === id) return { found: true, result: fn(request) };
    return { found: false };
  }

  scenarioName(): string {
    return this.active;
  }

  record(call: Omit<CallRecord, 'method' | 'path'>, at: { method: string; path: string }): void {
    this.calls.push({ ...call, ...at });
  }

  violate(
    kind: Violation['kind'],
    contract: string | null,
    at: { method: string; path: string },
    issues: Violation['issues'] = [],
  ): void {
    this.violations.push({ kind, contract, ...at, issues });
  }
}

function refuse(h: Harness, res: ServerResponse, s: Stop, at: { method: string; path: string }) {
  if (s.violation) h.violate(s.violation.kind, s.contract, at, s.violation.issues);
  h.record({ contract: s.contract, status: s.status, userId: s.userId }, at);
  send(res, s.status, envelope(s.code, s.message, s.violation?.issues));
}

/** The route only the fake API has: the e2e app reports a refused outside host here (T-908 L4). */
export const E2E_EGRESS_PATH = '/v1/__e2e/egress';

async function reportEgress(h: Harness, req: IncomingMessage, res: ServerResponse, at: Place) {
  let host = 'unknown';
  try {
    const parsed = JSON.parse(await readBody(req)) as { host?: unknown };
    if (typeof parsed.host === 'string') host = parsed.host.slice(0, 255);
  } catch {
    // An unreadable report is still a report: the violation stands with an unknown host.
  }
  h.violate('egress', null, at, [{ path: `host:${host}`, code: 'egress' }]);
  h.record({ contract: null, status: 204, userId: null }, at);
  res.writeHead(204).end();
}

type Place = { method: string; path: string };

const LOOPBACK_ORIGIN = /^http:\/\/(127\.\d+\.\d+\.\d+|localhost|\[::1\])(:\d+)?$/;

/**
 * The screenshot page is served from a loopback port of its own, so its calls to this server are
 * cross-origin. A loopback page is allowed and nothing else; the answer to a preflight is not a
 * call, so it is not recorded and is checked against nothing. Native apps never send an Origin.
 */
function cors(req: IncomingMessage, res: ServerResponse): boolean {
  const origin = req.headers.origin;
  const allowed = origin !== undefined && LOOPBACK_ORIGIN.test(origin);
  if (allowed) {
    // A literal value, set only for a loopback page; the app sends no cookies, so `*` is enough.
    res.setHeader('access-control-allow-origin', '*');
  }
  if (req.method !== 'OPTIONS') return false;
  res.setHeader('access-control-allow-methods', 'GET, POST, PUT, PATCH, DELETE');
  // A fixed list, like the real API's: what the app sends, and nothing a page asks for.
  res.setHeader('access-control-allow-headers', 'authorization, content-type, traceparent');
  res.statusCode = 204;
  res.end();
  return true;
}

async function handle(h: Harness, req: IncomingMessage, res: ServerResponse): Promise<void> {
  if (cors(req, res)) return;
  const url = new URL(req.url ?? '/', 'http://127.0.0.1');
  const at = { method: req.method ?? 'GET', path: url.pathname };
  if (at.method === 'POST' && at.path === E2E_EGRESS_PATH) {
    await reportEgress(h, req, res, at);
    return;
  }
  let raw: string;
  try {
    raw = await readBody(req);
  } catch {
    raw = '';
    h.violate('bad_request', null, at, [{ path: 'body', code: 'too_big' }]);
  }
  const checked = check({ ...at, url, authorization: req.headers.authorization, raw });
  if ('stop' in checked) {
    refuse(h, res, checked.stop, at);
    return;
  }
  const { contract, userId, request } = checked.ready;
  const id = contract.id;
  const ran = h.run(id, request);
  if (!ran.found) {
    h.violate('no_fixture', id, at);
    h.record({ contract: id, status: 501, userId }, at);
    send(res, 501, envelope('internal', `scenario ${h.scenarioName()} has no fixture for ${id}`));
    return;
  }
  const result = ran.result;
  if (isFailure(result)) {
    const known = (ERROR_CODES as readonly string[]).includes(result.code);
    if (!known)
      h.violate('bad_error_code', id, at, [{ path: 'error.code', code: 'invalid_value' }]);
    const status = known ? STATUS_BY_CODE[result.code] : 500;
    h.record({ contract: id, status, userId }, at);
    send(res, status, envelope(known ? result.code : 'internal', result.message));
    return;
  }
  const out = contract.response.safeParse(result);
  if (!out.success) {
    h.violate('bad_response', id, at, issuesOf(out.error));
    h.record({ contract: id, status: 500, userId }, at);
    send(res, 500, envelope('internal', 'fixture breaks its response contract'));
    return;
  }
  h.record({ contract: id, status: 200, userId }, at);
  send(res, 200, out.data);
}

async function control(h: Harness, req: IncomingMessage, res: ServerResponse): Promise<void> {
  const path = new URL(req.url ?? '/', 'http://127.0.0.1').pathname;
  const key = `${req.method ?? 'GET'} ${path}`;
  if (key === 'GET /violations') send(res, 200, h.violations);
  else if (key === 'GET /calls') send(res, 200, h.calls);
  else if (key === 'POST /reset') {
    h.reset();
    send(res, 200, { ok: true });
  } else if (key === 'POST /scenario') {
    try {
      const parsed = JSON.parse(await readBody(req)) as { name?: unknown };
      h.select(String(parsed.name));
      send(res, 200, { ok: true });
    } catch {
      send(res, 400, { ok: false });
    }
  } else send(res, 404, { ok: false });
}

function listen(server: Server, port = 0): Promise<string> {
  return new Promise((resolve) => {
    server.listen(port, '127.0.0.1', () => {
      resolve(`http://127.0.0.1:${(server.address() as AddressInfo).port}`);
    });
  });
}

function closeOne(server: Server): Promise<void> {
  return new Promise((resolve) => {
    server.close(() => {
      resolve();
    });
    server.closeAllConnections();
  });
}

export async function startFakeApi(
  scenarios: readonly Scenario[],
  options: {
    readonly initial?: string;
    /** Fixed ports, for a device that is given the origin at build time. Default: any free port. */
    readonly ports?: { readonly api: number; readonly control: number };
  } = {},
): Promise<FakeApi> {
  const h = new Harness(scenarios, options.initial);
  const api = createServer((req, res) => {
    handle(h, req, res).catch(() => {
      send(res, 500, envelope('internal', 'harness error'));
    });
  });
  const ctl = createServer((req, res) => {
    control(h, req, res).catch(() => {
      send(res, 500, { ok: false });
    });
  });
  const [origin, controlOrigin] = [
    await listen(api, options.ports?.api),
    await listen(ctl, options.ports?.control),
  ];
  return {
    origin,
    controlOrigin,
    scenario: (name) => {
      h.select(name);
    },
    violations: () => h.violations,
    calls: () => h.calls,
    reset: () => {
      h.reset();
    },
    close: async () => {
      await Promise.all([closeOne(api), closeOne(ctl)]);
    },
  };
}

/** Fails a test when the run recorded a violation, naming each with its contract and Zod path. */
export function assertNoViolations(api: FakeApi): void {
  const found = api.violations();
  if (found.length === 0) return;
  const lines = found.map(
    (v) =>
      `${v.kind} on ${v.contract ?? `${v.method} ${v.path}`}` +
      (v.issues.length ? ` (${v.issues.map((i) => `${i.path}: ${i.code}`).join(', ')})` : ''),
  );
  throw new Error(`fake API recorded ${found.length} violation(s):\n${lines.join('\n')}`);
}
