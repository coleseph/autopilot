/**
 * T-908 criterion 2: the fake API rejects a request or a fixture that breaks its contract. Every case
 * here must produce a recorded violation and a failed assertion, so the harness is proved able to
 * fail before any screen relies on it.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { routes, type RouteContract } from '@autopilot/contracts';
import { INSIGHT_SCENARIOS } from '../fixtures/insights.js';
import { seeded } from '../fixtures/build.js';
import { assertNoViolations, FAKE_USER, startFakeApi, type FakeApi } from './server.js';
import { defineScenario, fail } from './types.js';

const BAD = defineScenario({
  name: 'bad',
  state: () => ({}),
  handlers: {
    // A wrong type: `totals` must be an object.
    'insights.list': { minSample: 5, totals: 'many', items: [] } as never,
    'insights.dismiss': () => fail('made_up_code' as never),
  },
});

let api: FakeApi;
const token = `Bearer fake.${FAKE_USER}`;
const id = seeded(7).id();

beforeAll(async () => {
  api = await startFakeApi([...INSIGHT_SCENARIOS, BAD]);
});
afterAll(async () => {
  await api.close();
});

async function call(
  method: string,
  path: string,
  init: { body?: unknown; auth?: string | null; query?: string } = {},
): Promise<Response> {
  const headers: Record<string, string> = { 'content-type': 'application/json' };
  const auth = init.auth === undefined ? token : init.auth;
  if (auth !== null) headers.authorization = auth;
  return fetch(`${api.origin}${path}${init.query ?? ''}`, {
    method,
    headers,
    ...(init.body === undefined ? {} : { body: JSON.stringify(init.body) }),
  });
}

describe('the fake API serves the contract (T-908 criterion 2)', () => {
  it('answers a valid call from the scenario and records it with no violation', async () => {
    api.scenario('insights.basic');
    const res = await call('GET', '/v1/insights');
    expect(res.status).toBe(200);
    expect(((await res.json()) as { items: unknown[] }).items).toHaveLength(2);
    expect(api.calls().map((c) => [c.contract, c.status])).toEqual([['insights.list', 200]]);
    expect(() => {
      assertNoViolations(api);
    }).not.toThrow();
  });

  it('keeps state across calls and starts clean on a new scenario', async () => {
    api.scenario('insights.dismiss');
    const list = (await (await call('GET', '/v1/insights')).json()) as { items: { id: string }[] };
    const first = list.items[0]?.id ?? '';
    const done = await call('POST', `/v1/insights/${first}/dismiss`);
    expect(await done.json()).toEqual({ id: first, status: 'dismissed' });
    const after = (await (await call('GET', '/v1/insights')).json()) as { items: unknown[] };
    expect(after.items).toHaveLength(0);
    api.scenario('insights.dismiss');
    const again = (await (await call('GET', '/v1/insights')).json()) as { items: unknown[] };
    expect(again.items).toHaveLength(1);
  });

  it('turns a failure fixture into the real error envelope', async () => {
    api.scenario('insights.basic');
    const res = await call('POST', `/v1/insights/${id}/dismiss`);
    expect(res.status).toBe(404);
    expect(((await res.json()) as { error: { code: string } }).error.code).toBe('not_found');
    expect(() => {
      assertNoViolations(api);
    }).not.toThrow();
  });

  const violating: [string, () => Promise<Response>, number, string][] = [
    [
      'an extra query key',
      () => call('GET', '/v1/insights', { query: '?surprise=1' }),
      400,
      'bad_request',
    ],
    [
      'an extra body key on a route that takes none',
      () => call('POST', `/v1/insights/${id}/dismiss`, { body: { extra: true } }),
      400,
      'unexpected_body',
    ],
    [
      'a param that is not an id',
      () => call('POST', '/v1/insights/not-an-id/dismiss'),
      400,
      'bad_request',
    ],
    ['an unknown route', () => call('GET', '/v1/no/such/route'), 501, 'unknown_route'],
    [
      'a token that is not the fake bearer',
      () => call('GET', '/v1/insights', { auth: 'Bearer real.token.here' }),
      401,
      'bad_token',
    ],
  ];
  it.each(violating)('records a violation for %s', async (_name, send, status, kind) => {
    api.scenario('insights.basic');
    const res = await send();
    expect(res.status).toBe(status);
    expect(api.violations().map((v) => v.kind)).toEqual([kind]);
    expect(() => {
      assertNoViolations(api);
    }).toThrow(kind);
  });

  it('refuses a route that is not open to the mobile audience', async () => {
    const webOnly = (Object.values(routes) as RouteContract[]).find(
      (c) =>
        c.method === 'GET' &&
        !c.params &&
        c.auth.kind === 'authenticated' &&
        !c.auth.audiences.includes('mobile'),
    );
    expect(webOnly).toBeDefined();
    api.scenario('insights.basic');
    const res = await call('GET', webOnly?.path ?? '');
    expect(res.status).toBe(403);
    expect(api.violations().map((v) => [v.kind, v.contract])).toEqual([['audience', webOnly?.id]]);
  });

  it('answers 401, not a violation, when there is no token at all', async () => {
    api.scenario('insights.basic');
    const res = await call('GET', '/v1/insights', { auth: null });
    expect(res.status).toBe(401);
    expect(api.violations()).toEqual([]);
  });

  it('fails a fixture whose response breaks the contract', async () => {
    api.scenario('bad');
    const res = await call('GET', '/v1/insights');
    expect(res.status).toBe(500);
    const [v] = api.violations();
    expect(v?.kind).toBe('bad_response');
    expect(v?.issues.some((i) => i.path === 'totals')).toBe(true);
    expect(() => {
      assertNoViolations(api);
    }).toThrow('insights.list');
  });

  it('fails a fixture whose error code is not in the contract list', async () => {
    api.scenario('bad');
    await call('POST', `/v1/insights/${id}/dismiss`);
    expect(api.violations().map((v) => v.kind)).toEqual(['bad_error_code']);
  });

  it('fails a call the scenario has no fixture for', async () => {
    api.scenario('insights.empty');
    await call('POST', `/v1/insights/${id}/dismiss`);
    expect(api.violations().map((v) => v.kind)).toEqual(['no_fixture']);
  });

  it('puts violations, calls and reset on the control port, not the app port', async () => {
    api.scenario('insights.empty');
    await call('GET', '/v1/no/such/route');
    const seen = (await (await fetch(`${api.controlOrigin}/violations`)).json()) as unknown[];
    expect(seen).toHaveLength(1);
    expect((await call('GET', '/violations')).status).toBe(501);
    await fetch(`${api.controlOrigin}/reset`, { method: 'POST' });
    expect(api.violations()).toEqual([]);
    const switched = await fetch(`${api.controlOrigin}/scenario`, {
      method: 'POST',
      body: JSON.stringify({ name: 'insights.basic' }),
    });
    expect(switched.status).toBe(200);
  });

  it('records an egress report from the e2e app as a violation, host only', async () => {
    api.scenario('insights.empty');
    const res = await fetch(`${api.origin}/v1/__e2e/egress`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ host: 'example.invalid' }),
    });
    expect(res.status).toBe(204);
    expect(api.violations().map((v) => [v.kind, v.issues[0]?.path])).toEqual([
      ['egress', 'host:example.invalid'],
    ]);
    expect(() => {
      assertNoViolations(api);
    }).toThrow('egress');
  });

  it('can listen on the fixed ports a device build is given', async () => {
    const fixed = await startFakeApi(INSIGHT_SCENARIOS, { ports: { api: 0, control: 0 } });
    expect(fixed.origin).toMatch(/^http:\/\/127\.0\.0\.1:\d+$/);
    await fixed.close();
  });

  it('answers a loopback preflight and no other origin, without recording a call', async () => {
    const before = api.calls().length;
    const url = `${api.origin}/v1/insights`;
    const page = 'http://127.0.0.1:5173';
    const ok = await fetch(url, {
      method: 'OPTIONS',
      headers: { origin: page, 'access-control-request-headers': 'authorization,traceparent' },
    });
    expect(ok.status).toBe(204);
    expect(ok.headers.get('access-control-allow-origin')).toBe(page);
    const other = await fetch(url, {
      method: 'OPTIONS',
      headers: { origin: 'https://evil.example' },
    });
    expect(other.headers.get('access-control-allow-origin')).toBeNull();
    expect(api.calls().length).toBe(before);
  });
});
