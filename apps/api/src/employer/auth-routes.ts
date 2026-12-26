/**
 * Employer sign-in, callback and sign-out (T-965 part 2b, D3), on the employer WorkOS client.
 * - sign-in: a signed, short-lived state cookie and the provider URL.
 * - callback: the state must match, the provider must accept the code, and the email must be
 *   verified (invitations match it, D8). employer_sign_in then creates or refreshes the person's
 *   employer_users row; nothing here reads or writes a candidate table or cookie.
 * - sign-out: CSRF-checked by the router; ends the provider session and clears only employer
 *   cookies, so a candidate session in the same browser stays signed in (AC 4).
 * Every failure of the callback is the same 400, and is logged as a security event without the code.
 */
import { randomBytes } from 'node:crypto';
import { AppError } from '@autopilot/contracts';
import {
  employerAuthCallback,
  employerAuthSignIn,
  employerAuthSignOut,
} from '@autopilot/contracts/employer';
import type { FastifyInstance } from 'fastify';
import { displayNameOf } from '../auth/workos';
import { safeEqual, signPayload, verifyPayload } from '../auth/cookies';
import { defineEmployerAuthRoute } from './routing';
import { clearEmployerCookies, EMPLOYER_COOKIE, employerSessionCookies } from './session';
import type { EmployerDeps } from './types';

const STATE_TTL_S = 10 * 60;

interface SignInState {
  readonly n: string;
  readonly exp: number;
}

function signInRoute(app: FastifyInstance, { auth }: EmployerDeps): void {
  defineEmployerAuthRoute(app, employerAuthSignIn, {
    handler: (ctx) => {
      const state: SignInState = {
        n: randomBytes(18).toString('base64url'),
        exp: Math.floor(auth.now() / 1000) + STATE_TTL_S,
      };
      ctx.setCookie({
        name: EMPLOYER_COOKIE.state,
        value: signPayload(auth.secrets.contextKey, state),
        options: { maxAgeSeconds: STATE_TTL_S },
      });
      return Promise.resolve({
        authorizationUrl: auth.provider.authorizationUrl({
          state: state.n,
          redirectUri: auth.redirectUri,
          maxAgeZero: false,
        }),
      });
    },
  });
}

function callbackRoute(app: FastifyInstance, { auth, logger }: EmployerDeps): void {
  defineEmployerAuthRoute(app, employerAuthCallback, {
    handler: async (ctx) => {
      const failure = (reason: string): never => {
        logger.warn(
          { event: 'employer_sign_in_failed', reason, traceId: ctx.traceId },
          'employer sign-in refused',
        );
        throw new AppError('invalid_request', 'Sign-in failed');
      };
      const state = verifyPayload<SignInState>(
        auth.secrets.contextKey,
        ctx.cookies[EMPLOYER_COOKIE.state],
      );
      const nowS = Math.floor(auth.now() / 1000);
      if (!state || state.exp < nowS || !safeEqual(state.n, ctx.query.state))
        return failure('bad_state');
      ctx.setCookie({ name: EMPLOYER_COOKIE.state, value: '', options: { maxAgeSeconds: 0 } });
      const result = await auth.provider
        .authenticateWithCode(ctx.query.code, ctx.client)
        .catch(() => null);
      if (!result) return failure('provider_rejected');
      if (!result.user.emailVerified) return failure('email_unverified');
      const employerUserId = await auth.signIn({
        providerSub: result.user.id,
        email: result.user.email,
        displayName: displayNameOf(result.user.firstName) ?? null,
        traceId: ctx.traceId,
      });
      if (employerUserId === null) {
        await auth.provider.revokeSession(result.session.sid).catch(() => undefined);
        return failure('account_disabled');
      }
      for (const c of employerSessionCookies(auth, {
        sealed: result.sealedSession,
        sid: result.session.sid,
        ctx: { eu: employerUserId, wu: result.user.id, seen: nowS, ca: nowS },
      }))
        ctx.setCookie(c);
      return { status: 'signed_in' as const };
    },
  });
}

function signOutRoute(app: FastifyInstance, { auth }: EmployerDeps): void {
  defineEmployerAuthRoute(app, employerAuthSignOut, {
    handler: async (ctx) => {
      const sealed = ctx.cookies[EMPLOYER_COOKIE.session];
      const loaded = sealed ? await auth.provider.loadSession(sealed).catch(() => null) : null;
      if (loaded) await auth.provider.revokeSession(loaded.session.sid).catch(() => undefined);
      for (const c of clearEmployerCookies()) ctx.setCookie(c);
      return { ok: true as const };
    },
  });
}

/** By contract id, for registerEmployerRoutes. */
export const EMPLOYER_AUTH_HANDLERS: Readonly<
  Record<string, (app: FastifyInstance, deps: EmployerDeps) => void>
> = {
  [employerAuthSignIn.id]: signInRoute,
  [employerAuthCallback.id]: callbackRoute,
  [employerAuthSignOut.id]: signOutRoute,
};
