/**
 * T-965 AC 2 and AC 4 (session half), with the real resolvers on both sides:
 * - a candidate web session, extension token or mobile token is 401 on every employer route that
 *   needs a session, and an employer session is 401 on every candidate route that needs one;
 * - a candidate's sealed session copied into the employer cookie signs no one in (another client);
 * - one browser signed in on both sides: signing out of one leaves the other signed in.
 * The start checks that refuse a mixed route table are in employer-refused.test.ts (candidate) and
 * src/employer/employer-api.int.test.ts (employer).
 */
import { randomUUID } from 'node:crypto';
import { routes, type RouteContract } from '@autopilot/contracts';
import { employerRoutes } from '@autopilot/contracts/employer';
import { afterEach, describe, expect, it } from 'vitest';
import { COOKIE } from '../src/auth/cookies';
import { signJwt } from '../src/auth/jwt';
import { EMPLOYER_COOKIE } from '../src/employer/session';
import { EXTENSION_AUDIENCE } from './auth-helpers';
import { Jar, makeStack, person, request, signIn, type Stack } from './auth/flow';
import {
  employerRequest,
  employerSignIn,
  makeEmployerStack,
  type EmployerStack,
} from './employer/stack';

const url = (c: RouteContract) => c.path.replace(/:[a-zA-Z]+/g, randomUUID());
/** A guest route (T-863) answers everybody as a visitor, so an employer session means nothing there. */
const needsSession = (c: RouteContract) => !['public', 'system', 'guest'].includes(c.auth.kind);
const recruiter = { idp: 'user_employer_1', email: 'person1@example.test' };

describe('T-965 audience matrix with real resolvers', () => {
  let candidate: Stack;
  let employer: EmployerStack;
  afterEach(async () => {
    await candidate.app.close();
    await employer.app.close();
  });
  const both = async () => {
    candidate = await makeStack();
    employer = await makeEmployerStack();
  };

  it('T-965 AC 2: candidate web, extension and mobile credentials are 401 on every employer route', async () => {
    await both();
    const jar = new Jar();
    expect((await signIn(candidate, jar, person(1), 'passkey')).statusCode).toBe(200);
    const claims = (aud: string) => ({
      iss: 'https://api.autopilot.test',
      aud,
      sub: randomUUID(),
      iat: Math.floor(Date.now() / 1000),
      exp: Math.floor(Date.now() / 1000) + 600,
    });
    const bearers = [
      await signJwt(candidate.auth.signer, claims(EXTENSION_AUDIENCE)),
      await signJwt(candidate.auth.signer, claims('mobile')),
    ];
    const signedIn = Object.values(employerRoutes).filter(needsSession);
    expect(signedIn.length).toBeGreaterThanOrEqual(11);
    for (const c of signedIn) {
      const web = await employerRequest(employer, jar.clone(), c.method, url(c), {
        headers: { 'x-csrf-token': jar.get(COOKIE.csrf) ?? '' },
        ...(c.method === 'GET' || c.method === 'DELETE' ? {} : { body: {} }),
      });
      expect(web.statusCode, `${c.id} web`).toBe(401);
      for (const bearer of bearers) {
        const res = await employerRequest(employer, new Jar(), c.method, url(c), {
          headers: { authorization: `Bearer ${bearer}` },
        });
        expect(res.statusCode, `${c.id} bearer`).toBe(401);
      }
    }
  });

  it('T-965 AC 2: an employer session is 401 on every candidate route that needs a session', async () => {
    await both();
    const jar = new Jar();
    expect((await employerSignIn(employer, jar, recruiter)).statusCode).toBe(200);
    expect((await employerRequest(employer, jar, 'GET', '/v1/employer/me')).statusCode).toBe(200);
    const signedIn = Object.values(routes as Record<string, RouteContract>).filter(needsSession);
    expect(signedIn.length).toBeGreaterThan(50);
    const refused: string[] = [];
    for (const c of signedIn) {
      const res = await request(candidate, jar.clone(), c.method as 'GET', url(c), {
        headers: { 'x-csrf-token': jar.get(EMPLOYER_COOKIE.csrf) ?? '' },
        ...(c.method === 'GET' || c.method === 'DELETE' ? {} : { body: {} }),
      });
      if (res.statusCode !== 401) refused.push(`${c.id}: ${String(res.statusCode)}`);
    }
    expect(refused).toEqual([]);
  });

  it("T-965 D3: a candidate's sealed session in the employer cookie signs no one in", async () => {
    await both();
    const jar = new Jar();
    await signIn(candidate, jar, person(1), 'passkey');
    const sealed = jar.get(COOKIE.session) ?? '';
    expect(sealed).not.toBe('');
    const forged = new Jar();
    forged.cookies.set(EMPLOYER_COOKIE.session, sealed);
    const res = await employerRequest(employer, forged, 'GET', '/v1/employer/me');
    expect(res.statusCode).toBe(401);
    expect(forged.get(EMPLOYER_COOKIE.session)).toBeUndefined();
  });

  it('T-965 AC 4: one browser on both sides; signing out of one leaves the other signed in', async () => {
    await both();
    const jar = new Jar();
    await signIn(candidate, jar, person(1), 'passkey');
    await employerSignIn(employer, jar, recruiter);
    const candidateMe = () => request(candidate, jar, 'GET', '/v1/auth/me');
    const employerMe = () => employerRequest(employer, jar, 'GET', '/v1/employer/me');
    expect((await candidateMe()).statusCode).toBe(200);
    expect((await employerMe()).statusCode).toBe(200);
    // The employer response carries no candidate id.
    const candidateId = (await candidateMe()).json<{ userId: string }>().userId;
    expect(JSON.stringify((await employerMe()).json())).not.toContain(candidateId);

    expect(
      (await employerRequest(employer, jar, 'POST', '/v1/employer/auth/sign-out')).statusCode,
    ).toBe(200);
    expect((await employerMe()).statusCode).toBe(401);
    expect((await candidateMe()).statusCode).toBe(200);

    await employerSignIn(employer, jar, recruiter);
    expect((await request(candidate, jar, 'POST', '/v1/auth/sign-out')).statusCode).toBe(200);
    expect((await candidateMe()).statusCode).toBe(401);
    expect((await employerMe()).statusCode).toBe(200);
  });
});
