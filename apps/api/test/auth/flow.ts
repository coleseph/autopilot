/** Helpers for end-to-end auth tests: a cookie jar and the sign-in / step-up flows over app.inject. */
import { randomUUID } from 'node:crypto';
import type { FastifyInstance, LightMyRequestResponse } from 'fastify';
import { COOKIE } from '../../src/auth/cookies';
import type { AuthMethod } from '@autopilot/contracts';
import { createTestAuth, realResolver, type TestAuth } from '../auth-helpers';
import type { AppDeps } from '../../src/deps';
import type { AuthServices } from '../../src/auth/services';
import { demoRoutes, testApp } from '../helpers';

export class Jar {
  readonly cookies = new Map<string, string>();

  absorb(res: LightMyRequestResponse): void {
    const raw = res.headers['set-cookie'];
    for (const line of Array.isArray(raw) ? raw : raw ? [raw] : []) {
      const [pair = '', ...attrs] = line.split('; ');
      const i = pair.indexOf('=');
      const name = pair.slice(0, i);
      const value = decodeURIComponent(pair.slice(i + 1));
      if (attrs.includes('Max-Age=0') || value === '') this.cookies.delete(name);
      else this.cookies.set(name, value);
    }
  }

  header(): string {
    return [...this.cookies].map(([k, v]) => `${k}=${encodeURIComponent(v)}`).join('; ');
  }

  get(name: string): string | undefined {
    return this.cookies.get(name);
  }

  clone(): Jar {
    const j = new Jar();
    for (const [k, v] of this.cookies) j.cookies.set(k, v);
    return j;
  }
}

export interface Stack {
  readonly app: FastifyInstance;
  readonly auth: TestAuth;
}

export async function makeStack(
  over: Partial<AppDeps> = {},
  authOver: Partial<AuthServices> = {},
): Promise<Stack> {
  const base = createTestAuth();
  const auth: TestAuth = { ...base, services: { ...base.services, ...authOver } };
  const app = await testApp(
    { auth: auth.services, principals: realResolver(auth), ...over },
    { extraRoutes: demoRoutes },
  );
  return { app, auth };
}

export interface Person {
  readonly idp: string;
  readonly email: string;
}

export const person = (n = 1): Person => ({
  idp: `user_idp_${String(n)}`,
  email: `person${String(n)}@example.test`,
});

export async function request(
  { app }: Stack,
  jar: Jar,
  method: 'GET' | 'POST' | 'DELETE',
  url: string,
  opts: { body?: object; bearer?: string; csrf?: boolean; headers?: Record<string, string> } = {},
): Promise<LightMyRequestResponse> {
  const headers: Record<string, string> = { ...opts.headers };
  const cookie = jar.header();
  if (cookie) headers['cookie'] = cookie;
  if (opts.bearer) headers['authorization'] = `Bearer ${opts.bearer}`;
  if (opts.csrf !== false && method !== 'GET') {
    const token = jar.get(COOKIE.csrf);
    if (token) headers['x-csrf-token'] = token;
  }
  const res = await app.inject({
    method,
    url,
    headers,
    ...(opts.body ? { payload: opts.body } : {}),
  });
  jar.absorb(res);
  return res;
}

/** Full browser sign-in: /sign-in, then /callback with a scripted provider code. */
export async function signIn(
  stack: Stack,
  jar: Jar,
  who: Person,
  authMethod: AuthMethod,
  opts: {
    stepUp?: boolean;
    /** T-902: started from a phone hand-off page. */
    flow?: 'mobile';
    linkedIdentity?: { provider: 'google'; sub: string; emailVerified: boolean };
    emailVerified?: boolean;
    firstName?: string;
  } = {},
): Promise<LightMyRequestResponse> {
  const user = {
    id: who.idp,
    email: who.email,
    emailVerified: opts.emailVerified ?? true,
    ...(opts.firstName === undefined ? {} : { firstName: opts.firstName }),
  };
  stack.auth.provider.registerUser(user);
  const code = `code_${randomUUID()}`;
  stack.auth.provider.script(code, {
    user,
    authMethod,
    ...(opts.linkedIdentity ? { linkedIdentity: opts.linkedIdentity } : {}),
  });
  const start = await request(
    stack,
    jar,
    'GET',
    `/v1/auth/sign-in?${new URLSearchParams({
      ...(opts.stepUp ? { stepUp: 'true' } : {}),
      ...(opts.flow ? { flow: opts.flow } : {}),
    }).toString()}`,
  );
  if (start.statusCode !== 200) return start;
  const state =
    new URL(start.json<{ authorizationUrl: string }>().authorizationUrl).searchParams.get(
      'state',
    ) ?? '';
  return request(stack, jar, 'GET', `/v1/auth/callback?code=${code}&state=${state}`);
}

/** Sign in, then complete a passkey step-up so stepUp routes pass. */
export async function signInWithStepUp(stack: Stack, jar: Jar, who: Person): Promise<void> {
  await signIn(stack, jar, who, 'passkey');
  const res = await signIn(stack, jar, who, 'passkey', { stepUp: true });
  if (res.json<{ status: string }>().status !== 'step_up_complete')
    throw new Error('step-up failed');
}

export const errorCode = (res: LightMyRequestResponse) =>
  res.json<{ error: { code: string } }>().error.code;
