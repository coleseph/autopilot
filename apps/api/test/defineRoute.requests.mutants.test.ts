/**
 * T-816: defineRoute's request path, split from defineRoute.mutants.test.ts to keep each file short:
 * which transaction and subject binding each kind of route gets, the pending-deletion audit, single-value
 * headers and the raw-body route.
 */
import { defineContract, Id, strict, type AuthPolicy } from '@autopilot/contracts';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import type { Database, Principal, PrincipalResolver } from '../src/deps';
import { defineRoute } from '../src/routing/defineRoute';
import { withSubject } from '../src/routing/subject';
import { as, errors, fakeBilling, R1, testApp, USER_A, USER_B, warnings } from './helpers';

const ok = () => Promise.resolve({ ok: true as const });
const res = z.object({ ok: z.literal(true) });
const web: AuthPolicy = { kind: 'authenticated', audiences: ['web'] };

describe('transactions and subject binding by route kind (T-816 mutants)', () => {
  function recordingDb() {
    const calls: string[] = [];
    const db: Database = {
      withUserTx: async (u, fn) => {
        calls.push(`tx ${u}`);
        return fn({ tx: u });
      },
      ping: () => Promise.resolve(),
      markActive: (_tx, u) => {
        calls.push(`active ${u}`);
        return Promise.resolve();
      },
    };
    return { db, calls };
  }

  it('a public route runs outside any transaction and subject, even for a signed-in caller', async () => {
    const { db, calls } = recordingDb();
    const seen: unknown[] = [];
    const app = await testApp(
      { db },
      {
        extraRoutes: (a) => {
          defineRoute(
            a,
            defineContract({
              id: 'auth.x',
              method: 'GET',
              path: '/v1/auth/x',
              response: res,
              auth: { kind: 'public' },
            }),
            {
              handler: async (ctx) => {
                seen.push(ctx.tx);
                // Not subject-bound: a nested subject for another user is allowed to start.
                await withSubject(USER_B, () => Promise.resolve());
                return { ok: true as const };
              },
            },
          );
        },
      },
    );
    expect((await app.inject({ url: '/v1/auth/x', headers: as(USER_A) })).statusCode).toBe(200);
    expect(seen).toEqual([null]);
    expect(calls).toEqual([]);
  });

  it('a signed-in authenticated route runs in the user transaction and marks a web caller active', async () => {
    const { db, calls } = recordingDb();
    const seen: unknown[] = [];
    const app = await testApp(
      { db },
      {
        extraRoutes: (a) => {
          defineRoute(
            a,
            defineContract({
              id: 'x.t',
              method: 'GET',
              path: '/v1/x/t',
              response: res,
              auth: { kind: 'authenticated', audiences: ['web', 'extension'] },
            }),
            {
              handler: (ctx) => {
                seen.push(ctx.tx);
                return ok();
              },
            },
          );
        },
      },
    );
    expect((await app.inject({ url: '/v1/x/t', headers: as(USER_A) })).statusCode).toBe(200);
    expect(seen).toEqual([{ tx: USER_A }]);
    expect(calls).toEqual([`tx ${USER_A}`, `active ${USER_A}`]);
  });

  it('an externalIo owner route that fails ownership logs ownership_denied and never runs the handler', async () => {
    let ran = false;
    const app = await testApp(
      {},
      {
        extraRoutes: (a) => {
          defineRoute(
            a,
            defineContract({
              id: 'x.io',
              method: 'GET',
              path: '/v1/x/io/:id',
              params: strict({ id: Id }),
              response: res,
              auth: { kind: 'owner', audiences: ['web'], resource: 'gadget', idParam: 'id' },
              externalIo: true,
            }),
            {
              ownership: (_tx, _p, id) => Promise.resolve(id !== R1),
              handler: () => {
                ran = true;
                return ok();
              },
            },
          );
        },
      },
    );
    warnings.length = 0;
    const r = await app.inject({ url: `/v1/x/io/${R1}`, headers: as(USER_A) });
    expect(r.statusCode).toBe(404);
    expect(r.body).toContain('"Not found"');
    expect(ran).toBe(false);
    expect(warnings).toEqual([
      expect.objectContaining({
        event: 'authz.denied',
        code: 'ownership_denied',
        resourceKind: 'gadget',
        userId: USER_A,
      }),
    ]);
  });

  it('a foreign resource in a transaction route answers 404 "Not found"', async () => {
    const app = await testApp();
    const r = await app.inject({ url: `/v1/widgets/${R1}`, headers: as(USER_B) });
    expect(r.statusCode).toBe(404);
    expect(r.body).toContain('"Not found"');
  });

  it('an ordinary error is not logged as a subject mismatch', async () => {
    const app = await testApp(
      {},
      {
        extraRoutes: (a) => {
          defineRoute(
            a,
            defineContract({ id: 'x.e', method: 'GET', path: '/v1/x/e', response: res, auth: web }),
            {
              handler: () => Promise.reject(new Error('boom')),
            },
          );
        },
      },
    );
    warnings.length = 0;
    expect((await app.inject({ url: '/v1/x/e', headers: as(USER_A) })).statusCode).toBe(500);
    expect(warnings.filter((w) => w['code'] === 'subject_mismatch')).toEqual([]);
  });
});

describe('pending deletion audit (T-816 mutants)', () => {
  function deletingResolver(
    audit: (p: Principal, ctx: { traceId: string }) => Promise<void>,
  ): PrincipalResolver {
    return {
      resolve: (h) =>
        Promise.resolve(
          typeof h['x-test-user'] === 'string'
            ? {
                userId: h['x-test-user'],
                audience: 'web',
                csrfToken: 'csrf-1',
                pendingDeletion: h['x-deleting'] === '1',
              }
            : null,
        ),
      pendingDeletionRefused: audit,
    };
  }

  it('audits a refused pending-deletion request once, with its trace id, and only that refusal', async () => {
    const audited: string[] = [];
    const app = await testApp({
      principals: deletingResolver((p, ctx) => {
        audited.push(`${p.userId} ${ctx.traceId.length}`);
        return Promise.resolve();
      }),
    });
    const refused = await app.inject({
      url: '/v1/widgets',
      headers: { ...as(USER_A), 'x-deleting': '1' },
    });
    expect(refused.statusCode).toBe(403);
    expect(refused.body).toContain('pending_deletion');
    expect(audited).toEqual([`${USER_A} 32`]);
    // Other refusals (no CSRF token) and allowed requests are not audited as deletion refusals.
    await app.inject({
      method: 'POST',
      url: '/v1/widgets',
      headers: { 'x-test-user': USER_A },
      payload: { name: 'a' },
    });
    await app.inject({ url: '/v1/widgets', headers: as(USER_A) });
    expect(audited).toHaveLength(1);
  });

  it('a failed audit write is logged and the answer stays 403 pending_deletion', async () => {
    errors.length = 0;
    const app = await testApp({
      principals: deletingResolver(() => Promise.reject(new Error('db down'))),
    });
    const r = await app.inject({
      url: '/v1/widgets',
      headers: { ...as(USER_A), 'x-deleting': '1' },
    });
    expect(r.statusCode).toBe(403);
    expect(r.body).toContain('pending_deletion');
    expect(errors).toContainEqual(expect.objectContaining({ err: expect.any(Error) as Error }));
  });

  it('a resolver without the audit hook still refuses', async () => {
    const resolver = deletingResolver(() => Promise.resolve());
    delete (resolver as { pendingDeletionRefused?: unknown }).pendingDeletionRefused;
    const app = await testApp({ principals: resolver });
    expect(
      (await app.inject({ url: '/v1/widgets', headers: { ...as(USER_A), 'x-deleting': '1' } }))
        .statusCode,
    ).toBe(403);
  });
});

describe('headers read as single values (T-816 mutants)', () => {
  it('refuses a repeated CSRF header and passes the extension version through', async () => {
    const versions: unknown[] = [];
    const app = await testApp(
      {},
      {
        extraRoutes: (a) => {
          defineRoute(
            a,
            defineContract({
              id: 'x.v',
              method: 'POST',
              path: '/v1/x/v',
              response: res,
              auth: { kind: 'authenticated', audiences: ['web', 'extension'] },
            }),
            {
              handler: (ctx) => {
                versions.push(ctx.extensionVersion);
                return ok();
              },
            },
          );
        },
      },
    );
    const twice = await app.inject({
      method: 'POST',
      url: '/v1/x/v',
      headers: { 'x-test-user': USER_A, 'x-csrf-token': ['csrf-1', 'csrf-1'] },
    });
    expect(twice.statusCode).toBe(403);
    const ext = { 'x-test-user': USER_A, 'x-test-audience': 'extension' };
    await app.inject({
      method: 'POST',
      url: '/v1/x/v',
      headers: { ...ext, 'x-autopilot-extension-version': '1.2.3' },
    });
    // Node joins a repeated header into one string, so the array branch never sees a request.
    expect(versions).toEqual(['1.2.3']);
  });
});

describe('raw-body route (T-816 mutants)', () => {
  it('hands the Stripe webhook the exact bytes and its signature, while other routes still parse JSON', async () => {
    const seen: [string | undefined, string | undefined][] = [];
    const app = await testApp({
      billing: {
        ...fakeBilling,
        receiveStripeEvent: (raw, sig) => {
          seen.push([raw?.toString('utf8'), sig]);
          return Promise.resolve();
        },
      },
    });
    const body = '{ "id":  "evt_1" }';
    const r = await app.inject({
      method: 'POST',
      url: '/v1/webhooks/stripe',
      headers: { 'content-type': 'application/json', 'stripe-signature': 't=1,v1=abc' },
      payload: body,
    });
    expect(r.statusCode).toBeLessThan(300);
    expect(seen).toEqual([[body, 't=1,v1=abc']]);
    // Only JSON reaches the raw-body route: the route's own parser list replaces the defaults.
    const text = await app.inject({
      method: 'POST',
      url: '/v1/webhooks/stripe',
      headers: { 'content-type': 'text/plain', 'stripe-signature': 't=1,v1=abc' },
      payload: 'plain',
    });
    expect(text.statusCode).toBe(415);
    expect(seen).toHaveLength(1);
    const json = await app.inject({
      method: 'POST',
      url: '/v1/widgets',
      headers: as(USER_A),
      payload: { name: 'a' },
    });
    expect(json.statusCode).toBe(200);
  });
});
