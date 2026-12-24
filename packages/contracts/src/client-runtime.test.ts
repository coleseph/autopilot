import { describe, expect, it } from 'vitest';
import { ApiError, callRoute } from './client-runtime';
import { healthReady } from './routes/health';
import { contactsAdd } from './index';

const reply = (status: number, body: unknown): typeof fetch =>
  (() =>
    Promise.resolve(
      new Response(JSON.stringify(body), {
        status,
        headers: { 'content-type': 'application/json' },
      }),
    )) as typeof fetch;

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
