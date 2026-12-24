// The transport contract (T-904 D4): cases every Transport must pass, so the cookie transport on
// web and the bearer transport on the phone cannot drift apart. The cases return failure messages
// and import no test runner, so Vitest (web) and jest-expo (mobile) each wrap them in their own
// `it`. A harness wires one transport to a fake network and exposes what the cases need.
import { callRoute, filesGet } from '@autopilot/contracts';
import { run } from '../run.js';
import type { Outcome } from '../outcome.js';
import type { StepUpGrant } from '../step-up.js';
import type { Transport } from '../transport.js';
import { FILE_ID, INTERNAL, RATE_LIMITED, UNAUTHENTICATED, type Req } from './network.js';

export interface HarnessConfig {
  readonly signedIn: boolean;
  /** undefined: the API origin is not configured. */
  readonly origin: string | undefined;
  readonly traceId?: () => string | undefined;
}

export interface ContractHarness {
  readonly transport: Transport;
  /** Everything that reached the network, in order, after the transport had its say. */
  readonly requests: readonly Req[];
  /** Credential values (cookie value, token) that must never appear in a URL. */
  readonly secrets: readonly string[];
  /** The header value a grant adds to the one call it is passed to. */
  readonly grantMarker: string;
  /** A grant this transport issued. */
  grant(): StepUpGrant;
  /** A grant a different transport instance issued. */
  foreignGrant(): StepUpGrant;
  /** Answer every API call with this status and body, whatever the credentials. */
  respond(status: number, body: unknown): void;
  /** Fail the network itself. */
  failNetwork(): void;
  /** Bearer only: how many token refreshes reached the network. Always 0 for a cookie transport. */
  refreshCount(): number;
  /** Bearer only: the server forgets the current access token. No-op for a cookie transport. */
  expireToken(): void;
}

export type MakeHarness = (config: HarnessConfig) => ContractHarness;

export interface ContractCase {
  readonly name: string;
  readonly kinds: readonly ('cookie' | 'bearer')[];
  /** Failure messages; empty when the transport passes. */
  check(make: MakeHarness): Promise<string[]>;
}

const ORIGIN = 'https://api.test';
const TRACEPARENT = /^00-([0-9a-f]{32})-([0-9a-f]{16})-01$/u;

const getFile = (h: ContractHarness, grant?: StepUpGrant): Promise<Outcome<unknown>> =>
  run(h.transport, (o) => callRoute(filesGet, { params: { id: FILE_ID } }, o), grant);

const reasonOrOk = (o: Outcome<unknown>): string => (o.ok ? 'ok' : o.reason);

function parts(req: Req | undefined): { trace: string; span: string } | null {
  const m = TRACEPARENT.exec(req?.headers.traceparent ?? '');
  return m?.[1] && m[2] ? { trace: m[1], span: m[2] } : null;
}

/** A transport that tries to set its own traceparent, to prove run() has the last word. */
function hostile(t: Transport): Transport {
  return {
    kind: t.kind,
    preflight: (g) => t.preflight(g),
    randomBytes: (n) => t.randomBytes(n),
    ...(t.traceId ? { traceId: () => t.traceId?.() } : {}),
    options: async (g) => {
      const o = await t.options(g);
      const own = o.getAuth;
      return { ...o, getAuth: async () => ({ ...(await own?.()), Traceparent: 'evil' }) };
    },
  };
}

export function transportContractCases(): ContractCase[] {
  return [
    {
      name: 'preflight refuses with the documented reason and sends nothing',
      kinds: ['cookie', 'bearer'],
      async check(make) {
        const errors: string[] = [];
        const signedOut = make({ signedIn: false, origin: ORIGIN });
        const a = await getFile(signedOut);
        if (reasonOrOk(a) !== 'signed_out') errors.push(`no session gave ${reasonOrOk(a)}`);
        if (signedOut.requests.length !== 0) errors.push('a request went out with no session');
        const noOrigin = make({ signedIn: true, origin: undefined });
        const b = await getFile(noOrigin);
        if (reasonOrOk(b) !== 'unavailable') errors.push(`no origin gave ${reasonOrOk(b)}`);
        if (noOrigin.requests.length !== 0) errors.push('a request went out with no origin');
        return errors;
      },
    },
    {
      name: 'every request carries run()’s traceparent, which a transport cannot overwrite',
      kinds: ['cookie', 'bearer'],
      async check(make) {
        const errors: string[] = [];
        const h = make({ signedIn: true, origin: ORIGIN });
        await getFile(h);
        await run(hostile(h.transport), (o) => callRoute(filesGet, { params: { id: FILE_ID } }, o));
        for (const [i, req] of h.requests.entries()) {
          if (parts(req) === null) errors.push(`request ${i + 1} has no valid traceparent`);
        }
        if (h.requests.length !== 2) errors.push(`expected 2 requests, saw ${h.requests.length}`);
        const [first, second] = [parts(h.requests[0]), parts(h.requests[1])];
        if (first && second && first.trace === second.trace) {
          errors.push('two calls with no joined trace shared a trace id');
        }
        if (first && second && first.span === second.span)
          errors.push('two calls shared a span id');
        return errors;
      },
    },
    {
      name: 'a valid joined trace id is shared and an invalid one is replaced',
      kinds: ['cookie', 'bearer'],
      async check(make) {
        const errors: string[] = [];
        const joined = 'ab'.repeat(16);
        const h = make({ signedIn: true, origin: ORIGIN, traceId: () => joined });
        await getFile(h);
        await getFile(h);
        const traces = h.requests.map((r) => parts(r)?.trace);
        const spans = h.requests.map((r) => parts(r)?.span);
        if (traces.some((t) => t !== joined))
          errors.push('a call did not join the render trace id');
        if (new Set(spans).size !== spans.length)
          errors.push('calls in one trace shared a span id');
        for (const bad of ['0'.repeat(32), 'XYZ', undefined]) {
          const g = make({ signedIn: true, origin: ORIGIN, traceId: () => bad });
          await getFile(g);
          const p = parts(g.requests[0]);
          if (p === null || p.trace === bad)
            errors.push(`invalid trace id ${String(bad)} was sent`);
        }
        return errors;
      },
    },
    {
      name: 'credentials match the transport kind and never reach the URL',
      kinds: ['cookie', 'bearer'],
      async check(make) {
        const errors: string[] = [];
        const h = make({ signedIn: true, origin: ORIGIN });
        await getFile(h);
        const req = h.requests[0];
        if (!req) return ['no request was sent'];
        const kind = h.transport.kind;
        const has = (name: string): boolean => req.headers[name] !== undefined;
        if (kind === 'cookie') {
          if (!has('cookie')) errors.push('cookie transport sent no cookie');
          if (has('authorization')) errors.push('cookie transport sent authorization');
        } else {
          if (!req.headers.authorization?.startsWith('Bearer ')) {
            errors.push('bearer transport sent no bearer token');
          }
          if (has('cookie')) errors.push('bearer transport sent a cookie');
          if (has('x-csrf-token')) errors.push('bearer transport sent a CSRF token');
        }
        for (const s of h.secrets) {
          if (req.url.includes(s)) errors.push('a credential appeared in the URL');
        }
        return errors;
      },
    },
    {
      name: 'a grant applies to one call only and a foreign grant is refused before any request',
      kinds: ['cookie', 'bearer'],
      async check(make) {
        const errors: string[] = [];
        const h = make({ signedIn: true, origin: ORIGIN });
        const carries = (r: Req | undefined): boolean =>
          Object.values(r?.headers ?? {}).some((v) => v.includes(h.grantMarker));
        await getFile(h, h.grant());
        await getFile(h);
        if (!carries(h.requests[0])) errors.push('the grant did not reach the call it was for');
        if (carries(h.requests[1])) errors.push('a grant leaked into the next call');
        const before = h.requests.length;
        const out = await getFile(h, h.foreignGrant());
        if (out.ok) errors.push('a foreign grant was accepted');
        if (h.requests.length !== before) errors.push('a request went out with a foreign grant');
        return errors;
      },
    },
    {
      name: 'a 401 means signed out; a 429, a 5xx and a network failure never do (T-801)',
      kinds: ['cookie', 'bearer'],
      async check(make) {
        const errors: string[] = [];
        const h = make({ signedIn: true, origin: ORIGIN });
        h.respond(401, UNAUTHENTICATED);
        const out = await getFile(h);
        if (reasonOrOk(out) !== 'signed_out') errors.push(`401 gave ${reasonOrOk(out)}`);
        const apiCalls = h.requests.filter((r) => !r.url.includes('/refresh')).length;
        if (h.transport.kind === 'cookie' && h.requests.length !== 1) {
          errors.push(`a cookie transport retried a 401 (${h.requests.length} requests)`);
        }
        if (h.transport.kind === 'bearer') {
          if (h.refreshCount() > 1) errors.push(`a 401 refreshed ${h.refreshCount()} times`);
          if (apiCalls > 2) errors.push(`a 401 was retried ${apiCalls - 1} times`);
          if (h.requests.length > 3) errors.push('a 401 looped');
        }
        const limited = make({ signedIn: true, origin: ORIGIN });
        limited.respond(429, RATE_LIMITED);
        const l = await getFile(limited);
        if (reasonOrOk(l) !== 'limit_reached') errors.push(`429 gave ${reasonOrOk(l)}`);
        const broken = make({ signedIn: true, origin: ORIGIN });
        broken.respond(500, INTERNAL);
        const b = await getFile(broken);
        if (reasonOrOk(b) !== 'unavailable') errors.push(`500 gave ${reasonOrOk(b)}`);
        const down = make({ signedIn: true, origin: ORIGIN });
        down.failNetwork();
        const d = await getFile(down);
        if (reasonOrOk(d) !== 'unavailable') errors.push(`a network failure gave ${reasonOrOk(d)}`);
        return errors;
      },
    },
    {
      name: '100 concurrent calls with an expired token make exactly one refresh',
      kinds: ['bearer'],
      async check(make) {
        const errors: string[] = [];
        const h = make({ signedIn: true, origin: ORIGIN });
        h.expireToken();
        const all = await Promise.all(Array.from({ length: 100 }, () => getFile(h)));
        const bad = all.filter((o) => !o.ok).length;
        if (bad > 0) errors.push(`${bad} of 100 calls failed after the refresh`);
        if (h.refreshCount() !== 1) errors.push(`expected 1 refresh, saw ${h.refreshCount()}`);
        return errors;
      },
    },
  ];
}

/** Runs the cases that apply to `kind`; returns `case name: message` for every failure. */
export async function runContract(make: MakeHarness, kind: 'cookie' | 'bearer'): Promise<string[]> {
  const out: string[] = [];
  for (const c of transportContractCases()) {
    if (!c.kinds.includes(kind)) continue;
    for (const e of await c.check(make)) out.push(`${c.name}: ${e}`);
  }
  return out;
}
