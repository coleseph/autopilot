import { describe, expect, it } from 'vitest';
import { as, fakeOutreach, testApp, USER_A } from './helpers';

/** "Find people" (T-604 part 9b): the user's web session starts a run; nothing else can. */
describe('POST /v1/outreach/runs', () => {
  const start = (result: 'queued' | 'busy' | 'daily_limit', seen: unknown[] = []) =>
    testApp({
      outreach: {
        ...fakeOutreach,
        startRun: (_tx, userId) => {
          seen.push({ userId });
          return Promise.resolve(result);
        },
      },
    });

  it('queues a run for the signed-in user', async () => {
    const seen: unknown[] = [];
    const app = await start('queued', seen);
    const res = await app.inject({ method: 'POST', url: '/v1/outreach/runs', headers: as(USER_A) });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ result: 'queued' });
    expect(seen).toEqual([{ userId: USER_A }]);
  });

  it('409 while a run is in progress, 429 after today’s run', async () => {
    const busy = await (
      await start('busy')
    ).inject({ method: 'POST', url: '/v1/outreach/runs', headers: as(USER_A) });
    expect(busy.statusCode).toBe(409);
    const limit = await (
      await start('daily_limit')
    ).inject({ method: 'POST', url: '/v1/outreach/runs', headers: as(USER_A) });
    expect(limit.statusCode).toBe(429);
  });

  it('refuses no session, the extension audience, and a missing CSRF token', async () => {
    const seen: unknown[] = [];
    const app = await start('queued', seen);
    const anon = await app.inject({ method: 'POST', url: '/v1/outreach/runs' });
    expect(anon.statusCode).toBe(401);
    const ext = await app.inject({
      method: 'POST',
      url: '/v1/outreach/runs',
      headers: as(USER_A, { 'x-test-audience': 'extension' }),
    });
    expect(ext.statusCode).toBe(403);
    const noCsrf = await app.inject({
      method: 'POST',
      url: '/v1/outreach/runs',
      headers: { 'x-test-user': USER_A },
    });
    expect(noCsrf.statusCode).toBe(403);
    expect(seen).toEqual([]);
  });
});
