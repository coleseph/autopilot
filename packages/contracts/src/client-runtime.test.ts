import { describe, expect, it } from 'vitest';
import { ApiError, callRoute } from './client-runtime';
import { healthReady } from './routes/health';
import { contactsAdd } from './index';

const reply =
  (status: number, body: unknown): typeof fetch =>
  () =>
    Promise.resolve(
      new Response(JSON.stringify(body), {
        status,
        headers: { 'content-type': 'application/json' },
      }),
    );

describe('callRoute failures (T-811)', () => {
  it('reads the readiness answer of a not-ready 503 as the body, not an error', async () => {
    const body = { status: 'not_ready', checks: { db: 'fail' } };
    await expect(
      callRoute(healthReady, undefined, { baseUrl: 'http://api.test', fetch: reply(503, body) }),
    ).resolves.toEqual(body);
  });

  it('throws ApiError for a 503 on every other route, so no caller reads an error as success', async () => {
    const error = { error: { code: 'unavailable', message: 'down', traceId: 't1' } };
    await expect(
      callRoute(
        contactsAdd,
        { body: { name: 'Ada', email: 'ada@example.test' } },
        { baseUrl: 'http://api.test', fetch: reply(503, error) },
      ),
    ).rejects.toBeInstanceOf(ApiError);
  });

  it('turns a 503 that is not an error body into a failure too', async () => {
    await expect(
      callRoute(
        contactsAdd,
        { body: { name: 'Ada', email: 'ada@example.test' } },
        { baseUrl: 'http://api.test', fetch: reply(503, 'upstream') },
      ),
    ).rejects.toThrow();
  });
});

describe('callRoute reports a failed call with its contract id (T-936 AC 3)', () => {
  const ADD = { body: { name: 'Ada', email: 'ada@example.test' } };
  const seen = () => {
    const out: unknown[] = [];
    return { out, onCallFailed: (f: unknown) => void out.push(f) };
  };

  it('names the contract, the status and the error code, and still throws the error', async () => {
    const r = seen();
    const error = { error: { code: 'rate_limited', message: 'slow down', traceId: 't1' } };
    await expect(
      callRoute(contactsAdd, ADD, { baseUrl: 'http://api.test', fetch: reply(429, error), ...r }),
    ).rejects.toBeInstanceOf(ApiError);
    expect(r.out).toEqual([
      {
        route: 'contacts.add',
        status: 429,
        errorCode: 'rate_limited',
        durationMs: expect.any(Number) as number,
      },
    ]);
  });

  it('reports a network failure as status 0, and a body that is not an error as code none', async () => {
    const r = seen();
    const down: typeof fetch = () => Promise.reject(new TypeError('Network request failed'));
    await expect(
      callRoute(contactsAdd, ADD, { baseUrl: 'http://api.test', fetch: down, ...r }),
    ).rejects.toThrow('Network request failed');
    await expect(
      callRoute(contactsAdd, ADD, {
        baseUrl: 'http://api.test',
        fetch: reply(502, 'upstream'),
        ...r,
      }),
    ).rejects.toThrow();
    const html: typeof fetch = () => Promise.resolve(new Response('<html>', { status: 500 }));
    await expect(
      callRoute(contactsAdd, ADD, { baseUrl: 'http://api.test', fetch: html, ...r }),
    ).rejects.toThrow();
    expect(r.out).toMatchObject([
      { route: 'contacts.add', status: 0, errorCode: 'none' },
      { route: 'contacts.add', status: 502, errorCode: 'none' },
      { route: 'contacts.add', status: 500, errorCode: 'none' },
    ]);
  });

  it('says nothing for a success or the readiness answer, and a reporter that throws changes nothing', async () => {
    const r = seen();
    await callRoute(healthReady, undefined, {
      baseUrl: 'http://api.test',
      fetch: reply(503, { status: 'not_ready', checks: { db: 'fail' } }),
      ...r,
    });
    expect(r.out).toEqual([]);
    const error = { error: { code: 'internal', message: 'x', traceId: 't1' } };
    await expect(
      callRoute(contactsAdd, ADD, {
        baseUrl: 'http://api.test',
        fetch: reply(500, error),
        onCallFailed: () => {
          throw new Error('reporter broke');
        },
      }),
    ).rejects.toBeInstanceOf(ApiError);
  });
});
