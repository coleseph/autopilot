/**
 * T-965 part 2b test rig: the employer app with the real cookie resolver over its own
 * FakeProvider (a second provider client, as D3 has), a sign-in port that keeps employer users in
 * memory, and a data port that answers employer.me only. Database behaviour is covered by the
 * integration tests in src/employer; this rig is for the audience matrix and the cookie flows.
 */
import { randomBytes, randomUUID } from 'node:crypto';
import { NotOrgMemberError, type EmployerSignInInput, type Tx } from '@autopilot/db';
import { MemoryKv } from '@autopilot/kv';
import type { FastifyInstance, LightMyRequestResponse } from 'fastify';
import { FakeProvider } from '../../src/auth/fake-provider';
import { buildEmployerApp } from '../../src/employer/app';
import {
  deriveEmployerSecrets,
  EMPLOYER_COOKIE,
  employerPrincipals,
} from '../../src/employer/session';
import type { EmployerAuth, EmployerDeps } from '../../src/employer/types';
import type { Jar } from '../auth/flow';

export interface EmployerStack {
  readonly app: FastifyInstance;
  readonly provider: FakeProvider;
  /** provider subject -> employer user id. */
  readonly users: Map<string, string>;
  readonly disabled: Set<string>;
  readonly signIns: EmployerSignInInput[];
  readonly warnings: Record<string, unknown>[];
  advance(ms: number): void;
}

export async function makeEmployerStack(
  over: (auth: EmployerAuth) => Partial<EmployerDeps> = () => ({}),
): Promise<EmployerStack> {
  let t = Date.now();
  const now = () => t;
  const provider = new FakeProvider(now);
  const users = new Map<string, string>();
  const disabled = new Set<string>();
  const signIns: EmployerSignInInput[] = [];
  const warnings: Record<string, unknown>[] = [];
  const auth: EmployerAuth = {
    provider,
    secrets: deriveEmployerSecrets('employer-auth-'.padEnd(32, 'x')),
    redirectUri: 'https://employers.autopilot.test/auth/callback',
    signIn: (input) => {
      signIns.push(input);
      const id = users.get(input.providerSub) ?? randomUUID();
      users.set(input.providerSub, id);
      return Promise.resolve(disabled.has(id) ? null : id);
    },
    now,
  };
  const deps: EmployerDeps = {
    principals: employerPrincipals(auth),
    auth,
    data: {
      withEmployerTx: (scope, fn) => {
        if (scope.orgId !== undefined) return Promise.reject(new NotOrgMemberError());
        const tx = {
          execute: () =>
            Promise.resolve({
              rows: [{ id: scope.employerUserId, email: 'me@employer.test', displayName: null }],
            }),
        } as unknown as Tx;
        return fn(tx, null);
      },
      ping: () => Promise.resolve(),
    },
    logger: { warn: (o) => warnings.push(o), error: (o) => warnings.push(o) },
    webOrigin: 'https://employers.autopilot.test',
    trustProxyHops: 0,
    hsts: false,
    clientAssertionKeys: [],
    randomBytes: (n) => randomBytes(n),
    kv: new MemoryKv(now),
    now,
    ...over(auth),
  };
  const app = await buildEmployerApp(deps);
  return {
    app,
    provider,
    users,
    disabled,
    signIns,
    warnings,
    advance: (ms) => void (t += ms),
  };
}

export async function employerRequest(
  stack: EmployerStack,
  jar: Jar,
  method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE',
  url: string,
  opts: { body?: object; csrf?: boolean; headers?: Record<string, string> } = {},
): Promise<LightMyRequestResponse> {
  const headers: Record<string, string> = { ...opts.headers };
  const cookie = jar.header();
  if (cookie) headers['cookie'] = cookie;
  const token = jar.get(EMPLOYER_COOKIE.csrf);
  if (opts.csrf !== false && method !== 'GET' && token) headers['x-csrf-token'] = token;
  const res = await stack.app.inject({
    method,
    url,
    headers,
    ...(opts.body ? { payload: opts.body } : {}),
  });
  jar.absorb(res);
  return res;
}

/** The employer web app's sign-in: /sign-in, then /callback with a scripted employer-client code. */
export async function employerSignIn(
  stack: EmployerStack,
  jar: Jar,
  who: { idp: string; email: string },
  opts: { emailVerified?: boolean } = {},
): Promise<LightMyRequestResponse> {
  const user = { id: who.idp, email: who.email, emailVerified: opts.emailVerified ?? true };
  stack.provider.registerUser(user);
  const code = `code_${randomUUID()}`;
  stack.provider.script(code, { user, authMethod: 'passkey' });
  const start = await employerRequest(stack, jar, 'GET', '/v1/employer/auth/sign-in');
  if (start.statusCode !== 200) return start;
  const state =
    new URL(start.json<{ authorizationUrl: string }>().authorizationUrl).searchParams.get(
      'state',
    ) ?? '';
  return employerRequest(
    stack,
    jar,
    'GET',
    `/v1/employer/auth/callback?code=${code}&state=${state}`,
  );
}
