import { describe, expect, it } from 'vitest';
import { as, fakeGmail, testApp, USER_A } from './helpers';

/** Gmail push webhook wiring (T-504 S1): the session resolver never sees Google's bearer token. */
describe('gmail push route', () => {
  const body = { message: { data: 'e30', messageId: '1', publishTime: 'x' }, subscription: 's' };

  it('hands the raw Authorization header to the handler and skips session resolution', async () => {
    const seen: (string | undefined)[] = [];
    let resolved = 0;
    const app = await testApp({
      gmail: {
        ...fakeGmail,
        handlePush: (authorization) => {
          seen.push(authorization);
          return Promise.resolve();
        },
      },
      principals: {
        resolve: () => {
          resolved += 1;
          return Promise.reject(new Error('resolver must not run for the webhook'));
        },
      },
    });
    const res = await app.inject({
      method: 'POST',
      url: '/v1/webhooks/gmail',
      headers: { authorization: 'Bearer a.b.c' },
      payload: body,
    });
    expect(res.statusCode).toBe(200);
    expect(seen).toEqual(['Bearer a.b.c']);
    expect(resolved).toBe(0);
  });

  it('authenticated gmail routes still resolve the session', async () => {
    let got: unknown = 'unset';
    const app = await testApp({
      gmail: {
        ...fakeGmail,
        status: (userId) => {
          got = userId;
          return fakeGmail.status(userId);
        },
      },
    });
    const res = await app.inject({ method: 'GET', url: '/v1/inbox/gmail', headers: as(USER_A) });
    expect(res.statusCode).toBe(200);
    expect(got).toBe(USER_A);
  });

  it('a failed verification is a 401 with no detail', async () => {
    const app = await testApp();
    const res = await app.inject({
      method: 'POST',
      url: '/v1/webhooks/gmail',
      headers: { authorization: 'Bearer forged' },
      payload: body,
    });
    expect(res.statusCode).toBe(401);
    expect(res.json<{ error: { message: string } }>().error.message).toBe(
      'Authentication required',
    );
  });
});
