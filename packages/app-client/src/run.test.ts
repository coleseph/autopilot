import { ApiError, authMe, callRoute } from '@autopilot/contracts';
import { describe, expect, it } from 'vitest';
import { fail, ok, reasonOf } from './outcome.js';
import { run } from './run.js';
import { createGrantStore, ForeignGrantError } from './step-up.js';
import { isValidTraceId, newTraceparent } from './trace.js';
import type { Transport } from './transport.js';
import {
  PLANTED,
  fakeBearerHarness,
  runContract,
  transportContractCases,
} from './testing/index.js';

const apiError = (code: string, details?: { code: string }[]): ApiError =>
  new ApiError(400, {
    error: { code, message: 'x', traceId: 't', ...(details ? { details } : {}) },
  } as never);

describe('reasonOf (moved unchanged from web)', () => {
  it.each([
    ['unauthenticated', 'signed_out'],
    ['step_up_required', 'step_up_required'],
    ['rate_limited', 'limit_reached'],
    ['conflict', 'limit_reached'],
    ['invalid_request', 'invalid'],
    ['not_found', 'not_found'],
    ['forbidden', 'not_found'],
    ['internal', 'unavailable'],
  ])('%s -> %s', (code, reason) => {
    expect(reasonOf(apiError(code))).toBe(reason);
  });
  it('splits step-up from enrolling a factor and treats a non-API error as unavailable', () => {
    expect(reasonOf(apiError('step_up_required', [{ code: 'enroll_factor' }]))).toBe(
      'enroll_factor',
    );
    expect(reasonOf(new Error('boom'))).toBe('unavailable');
    expect(ok(1)).toEqual({ ok: true, value: 1 });
    expect(fail('invalid')).toEqual({ ok: false, reason: 'invalid' });
  });
});

describe('traceparent', () => {
  const counter = (): ((n: number) => Uint8Array) => {
    let c = 0;
    return (n) => Uint8Array.from({ length: n }, () => (c += 1));
  };
  it('has the W3C shape with flags 01 and a fresh span each time', () => {
    const r = counter();
    const a = newTraceparent(r);
    const b = newTraceparent(r);
    expect(a).toMatch(/^00-[0-9a-f]{32}-[0-9a-f]{16}-01$/u);
    expect(a).not.toBe(b);
  });
  it('joins a valid trace id and replaces an invalid or zero one', () => {
    const joined = 'cd'.repeat(16);
    expect(newTraceparent(counter(), joined)).toContain(`-${joined}-`);
    expect(isValidTraceId('0'.repeat(32))).toBe(false);
    expect(isValidTraceId('ABC')).toBe(false);
    expect(newTraceparent(counter(), 'nope')).not.toContain('nope');
  });
  it('draws again after an all-zero id and refuses a source that only returns zeros', () => {
    let calls = 0;
    const zeroThenReal = (n: number): Uint8Array => {
      calls += 1;
      return calls === 1 ? new Uint8Array(n) : Uint8Array.from({ length: n }, () => 7);
    };
    expect(newTraceparent(zeroThenReal)).toContain('07070707');
    expect(() => newTraceparent((n) => new Uint8Array(n))).toThrow('zeros');
    expect(() => newTraceparent(() => new Uint8Array(3))).toThrow('wrong length');
  });
});

describe('run', () => {
  const base = (over: Partial<Transport> = {}): Transport => ({
    kind: 'bearer',
    preflight: () => null,
    options: () => Promise.resolve({ baseUrl: 'https://api.test' }),
    randomBytes: (n) => Uint8Array.from({ length: n }, () => 5),
    ...over,
  });
  it('sends no request after a failed preflight', async () => {
    let called = false;
    const out = await run(base({ preflight: () => 'signed_out' }), () => {
      called = true;
      return Promise.resolve(1);
    });
    expect(out).toEqual({ ok: false, reason: 'signed_out' });
    expect(called).toBe(false);
  });
  it('maps a thrown error to a reason and returns a value as ok', async () => {
    expect(await run(base(), () => Promise.resolve(3))).toEqual({ ok: true, value: 3 });
    expect(await run(base(), () => Promise.reject(apiError('unauthenticated')))).toEqual({
      ok: false,
      reason: 'signed_out',
    });
  });
  it('tells the transport about a failed call with the contract id and the trace id it carried (T-936 AC 3)', async () => {
    const failures: unknown[] = [];
    let sent = '';
    const t = base({
      onCallFailed: (f) => failures.push(f),
      options: () =>
        Promise.resolve({
          baseUrl: 'https://api.test',
          fetch: ((_url: string, init: { headers: Record<string, string> }) => {
            sent = init.headers['traceparent'] ?? '';
            return Promise.resolve(
              new Response(
                JSON.stringify({ error: { code: 'internal', message: 'x', traceId: 't' } }),
                {
                  status: 500,
                },
              ),
            );
          }) as unknown as typeof fetch,
        }),
    });
    const out = await run(t, (opts) => callRoute(authMe, undefined, opts));
    expect(out).toEqual({ ok: false, reason: 'unavailable' });
    expect(failures).toEqual([
      {
        route: 'auth.me',
        status: 500,
        errorCode: 'internal',
        durationMs: expect.any(Number) as number,
        traceId: sent.split('-')[1],
      },
    ]);
    expect(isValidTraceId(sent.split('-')[1] ?? '')).toBe(true);
  });
  it('leaves the call alone when the transport has no reporter', async () => {
    let seen: unknown = 'unset';
    await run(base(), (opts) => {
      seen = opts.onCallFailed;
      return Promise.resolve(1);
    });
    expect(seen).toBeUndefined();
  });
  it('reports a broken random source as unavailable instead of sending a made-up id', async () => {
    const out = await run(base({ randomBytes: (n) => new Uint8Array(n) }), () =>
      Promise.resolve(1),
    );
    expect(out).toEqual({ ok: false, reason: 'unavailable' });
  });
});

describe('grants', () => {
  it('redeems only what the same store issued', () => {
    const a = createGrantStore<string>();
    const grant = a.issue('secret');
    expect(a.redeem(grant)).toBe('secret');
    expect(() => createGrantStore<string>().redeem(grant)).toThrow(ForeignGrantError);
    expect(Object.isFrozen(grant)).toBe(true);
  });
});

describe('the transport contract', () => {
  it('passes for the fake bearer transport', async () => {
    expect(await runContract((c) => fakeBearerHarness(c), 'bearer')).toEqual([]);
  });

  it.each(Object.entries(PLANTED))('fails for the planted transport %s', async (_name, planted) => {
    const failures = await runContract(planted.make, 'bearer');
    expect(failures.some((f) => f.includes(planted.breaks))).toBe(true);
  });

  it('lists the cookie cases for web and the bearer-only case', () => {
    const cases = transportContractCases();
    expect(cases.filter((c) => c.kinds.includes('cookie'))).toHaveLength(6);
    expect(cases.filter((c) => !c.kinds.includes('cookie'))).toHaveLength(1);
  });
});
