/**
 * T-965 D6: the employer composition root, end to end over a real database with the real cookie
 * resolver: sign in with the employer client (the fake one here), create an organisation, list it.
 * The process serves no candidate route. The config's own login check is covered in
 * employer/config.test.ts; this suite connects as a throwaway login of the employer kind.
 */
import { createTestDatabase, DATABASE_URL, type TestDatabase } from '@autopilot/db/testing';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Jar } from '../test/auth/flow';
import { FakeProvider } from './auth/fake-provider';
import { buildEmployerApp } from './employer/app';
import { EmployerBootSchema } from './employer/config';
import { EMPLOYER_COOKIE } from './employer/session';
import { composeEmployer, type ComposedEmployer } from './server-employer';

describe.skipIf(DATABASE_URL === undefined)('T-965 employer process', () => {
  let tdb: TestDatabase;
  let composed: ComposedEmployer;
  let app: FastifyInstance;

  beforeAll(async () => {
    tdb = await createTestDatabase();
    const cfg = EmployerBootSchema.parse({
      ENV: 'test',
      DATABASE_URL: await tdb.loginUrl('employer'),
      EMPLOYER_WEB_ORIGIN: 'http://localhost:3100',
      EMPLOYER_AUTH_PROVIDER: 'fake',
      EMPLOYER_AUTH_KEY: 'employer-key-'.padEnd(40, 'k'),
    });
    composed = composeEmployer(cfg);
    app = await buildEmployerApp(composed.deps);
  });

  afterAll(async () => {
    await app.close();
    await composed.data.close();
    await tdb.drop();
  });

  const send = async (jar: Jar, method: 'GET' | 'POST', url: string, payload?: object) => {
    const csrf = jar.get(EMPLOYER_COOKIE.csrf);
    const res = await app.inject({
      method,
      url,
      headers: {
        cookie: jar.header(),
        ...(method === 'POST' && csrf ? { 'x-csrf-token': csrf } : {}),
      },
      ...(payload ? { payload } : {}),
    });
    jar.absorb(res);
    return res;
  };

  it('T-965 D6: signs in, creates and lists an organisation as autopilot_employer', async () => {
    const { provider } = composed.deps.auth;
    if (!(provider instanceof FakeProvider)) throw new Error('expected the fake employer provider');
    const user = { id: 'user_emp_main', email: 'owner@acme.test', emailVerified: true };
    provider.registerUser(user);
    provider.script('code-1', { user, authMethod: 'passkey' });
    const jar = new Jar();
    const start = await send(jar, 'GET', '/v1/employer/auth/sign-in');
    const state = new URL(
      start.json<{ authorizationUrl: string }>().authorizationUrl,
    ).searchParams.get('state');
    const cb = await send(
      jar,
      'GET',
      `/v1/employer/auth/callback?code=code-1&state=${state ?? ''}`,
    );
    expect(cb.statusCode).toBe(200);
    const me = await send(jar, 'GET', '/v1/employer/me');
    expect(me.json()).toMatchObject({ email: 'owner@acme.test' });
    const created = await send(jar, 'POST', '/v1/employer/orgs', { name: 'Acme' });
    expect(created.statusCode).toBe(200);
    const list = await send(jar, 'GET', '/v1/employer/orgs');
    expect(list.json()).toMatchObject({ items: [{ name: 'Acme', role: 'owner' }] });
    const audit = await tdb.pool.query<{ action: string }>(
      'SELECT action FROM employer_audit_events ORDER BY created_at, id',
    );
    expect(audit.rows.map((r) => r.action)).toEqual(['auth.sign_in', 'org.create']);
  });

  it('T-965 D6: serves no candidate route', async () => {
    for (const url of ['/v1/auth/me', '/v1/profile', '/v1/applications'])
      expect((await app.inject({ method: 'GET', url })).statusCode, url).toBe(404);
  });
});
