/**
 * T-805 part 1: every request runs inside a span whose trace id is `req.id`, with a request origin
 * in scope that learns the audience and session once the principal resolves.
 */
import { currentOrigin } from '@autopilot/observability';
import { installTestTracer } from '@autopilot/observability/testing';
import type { TraceOrigin } from '@autopilot/contracts';
import { beforeAll, describe, expect, it } from 'vitest';
import { createTestAuth, realResolver } from './auth-helpers';
import { Jar, person, request, signIn, type Stack } from './auth/flow';
import { demoRoutes, testApp } from './helpers';

describe('T-805 request origin', () => {
  const seen: TraceOrigin[] = [];
  let stack: Stack;

  beforeAll(async () => {
    installTestTracer();
    const auth = createTestAuth();
    const app = await testApp(
      { auth: auth.services, principals: realResolver(auth) },
      {
        extraRoutes: (a) => {
          demoRoutes(a);
          a.addHook('onRequest', (_req, _reply, done) => {
            seen.push(currentOrigin());
            done();
          });
        },
      },
    );
    stack = { app, auth };
  });

  it('an anonymous request has its own trace, equal to req.id, and no audience', async () => {
    const res = await stack.app.inject({ method: 'GET', url: '/v1/auth/me' });
    const body = res.json<{ error: { traceId: string } }>();
    const origin = seen.at(-1);
    expect(origin).toMatchObject({ kind: 'request', audience: null, sessionId: null });
    expect(origin?.traceId).toBe(body.error.traceId);
  });

  it('adopts a valid incoming traceparent as the trace id', async () => {
    const traceId = '4bf92f3577b34da6a3ce929d0e0e4736';
    await stack.app.inject({
      method: 'GET',
      url: '/v1/auth/me',
      headers: { traceparent: `00-${traceId}-00f067aa0ba902b7-01` },
    });
    expect(seen.at(-1)?.traceId).toBe(traceId);
  });

  it('a signed-in web request carries audience web and the provider session id', async () => {
    const jar = new Jar();
    await signIn(stack, jar, person(1), 'passkey');
    const res = await request(stack, jar, 'GET', '/v1/auth/me');
    expect(res.statusCode).toBe(200);
    const origin = seen.at(-1);
    expect(origin).toMatchObject({ kind: 'request', audience: 'web' });
    expect((origin as { sessionId: string | null }).sessionId).toEqual(expect.any(String));
  });
});
