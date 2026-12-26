/**
 * T-965 D6, AC 2 (part 1 half): the candidate API process cannot register an employer route. Its
 * registration refuses both employer policy kinds, so no handler of this process ever serves the
 * employer audience. Part 2 adds the employer process and the matrix over both route tables.
 */
import { defineContract, type RouteContract } from '@autopilot/contracts';
import type { FastifyInstance } from 'fastify';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { buildApp } from '../src/app';
import { defineRoute, RouteRegistrationError } from '../src/routing/defineRoute';
import { testDeps } from './helpers';

const ok = () => Promise.resolve({ ok: true as const });
const response = z.object({ ok: z.literal(true) });

async function register(contract: RouteContract): Promise<unknown> {
  const build = (app: FastifyInstance) => {
    defineRoute(app, contract, { handler: ok });
  };
  try {
    const app = await buildApp(testDeps(), { extraRoutes: build });
    await app.close();
    return 'registered';
  } catch (err) {
    return err;
  }
}

describe('T-965 the candidate API refuses employer routes', () => {
  it('T-965 AC 2: org_member and employer_authenticated routes do not register', async () => {
    const employer = [
      defineContract({
        id: 'employer.test.member',
        method: 'GET',
        path: '/v1/employer/test/member',
        response,
        auth: { kind: 'org_member', audiences: ['employer'], roles: ['owner'] },
      }),
      defineContract({
        id: 'employer.test.signed_in',
        method: 'GET',
        path: '/v1/employer/test/signed-in',
        response,
        auth: { kind: 'employer_authenticated', audiences: ['employer'] },
      }),
    ];
    for (const c of employer) {
      const err = await register(c);
      expect(err, c.id).toBeInstanceOf(RouteRegistrationError);
      expect((err as Error).message).toContain('missing authz declaration');
    }
  });
});
