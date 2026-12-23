import { describe, expect, it } from 'vitest';
import { fakeNotify, testApp } from './helpers';

/** T-717 public unsubscribe redeem: no session, strict body, always ok, limited per IP. */
const TOKEN = 'A'.repeat(43);

describe('POST /v1/notify/unsubscribe', () => {
  const post = (app: Awaited<ReturnType<typeof testApp>>, payload: unknown) =>
    app.inject({ method: 'POST', url: '/v1/notify/unsubscribe', payload: payload as object });

  it('redeems without a session, defaults the kind to all, and answers ok', async () => {
    const seen: unknown[] = [];
    const app = await testApp({
      notify: {
        ...fakeNotify,
        unsubscribe: (token, kind) => {
          seen.push({ token, kind });
          return Promise.resolve();
        },
      },
    });
    const all = await post(app, { token: TOKEN });
    expect(all.statusCode).toBe(200);
    expect(all.json()).toEqual({ ok: true });
    const one = await post(app, { token: TOKEN, kind: 'digest' });
    expect(one.statusCode).toBe(200);
    expect(seen).toEqual([
      { token: TOKEN, kind: 'all' },
      { token: TOKEN, kind: 'digest' },
    ]);
  });

  it('rejects a malformed token, an unknown kind and extra keys before the service runs', async () => {
    const seen: unknown[] = [];
    const app = await testApp({
      notify: { unsubscribe: (t) => (seen.push(t), Promise.resolve()) },
    });
    for (const payload of [
      { token: 'short' },
      { token: `${TOKEN}=` },
      { token: TOKEN, kind: 'export_ready' },
      { token: TOKEN, extra: 1 },
      {},
    ])
      expect((await post(app, payload)).statusCode).toBe(400);
    expect(seen).toEqual([]);
  });

  it('is limited per IP under the strict class (10 a minute), and a wrong token is no oracle', async () => {
    const app = await testApp({});
    const codes: number[] = [];
    for (let i = 0; i < 12; i += 1)
      codes.push((await post(app, { token: String(i % 10).repeat(43) })).statusCode);
    expect(codes).toEqual([200, 200, 200, 200, 200, 200, 200, 200, 200, 200, 429, 429]);
  });
});
