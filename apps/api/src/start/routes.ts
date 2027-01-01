import {
  AppError,
  guestOfferClaim,
  guestOfferDiscard,
  guestOfferGet,
  startClear,
  startFacts,
  startGet,
  startMessages,
} from '@autopilot/contracts';
import { GUEST_IDLE_SECONDS } from '@autopilot/kv';
import type { FastifyInstance } from 'fastify';
import { COOKIE, type CookieOptions } from '../auth/cookies';
import type { Principal } from '../deps';
import { defineRoute } from '../routing/defineRoute';
import { startToken } from '../routing/guest';
import type { OfferCaller } from './offer-types';
import type { StartCookie } from './types';

interface CookieContext {
  setCookie(name: string, value: string, options?: CookieOptions): void;
  clearCookie(name: string): void;
}

const cookieOf = (c: CookieContext): StartCookie => ({
  send: (token) => {
    c.setCookie(COOKIE.start, token, { maxAgeSeconds: GUEST_IDLE_SECONDS });
  },
  clear: () => {
    c.clearCookie(COOKIE.start);
  },
});

interface SignedInContext extends CookieContext {
  readonly principal: Principal | null;
  readonly cookies: Readonly<Record<string, string | undefined>>;
  readonly traceId: string;
}

function callerOf(c: SignedInContext): OfferCaller {
  if (c.principal === null) throw new AppError('unauthenticated', 'Authentication required');
  return {
    userId: c.principal.userId,
    traceId: c.traceId,
    token: startToken(c.cookies[COOKIE.start]),
    ...(c.principal.sid === undefined ? {} : { sessionId: c.principal.sid }),
  };
}

const forget = (c: CookieContext) => () => {
  c.clearCookie(COOKIE.start);
};

/** Visitors without an account (T-863), and what they said once somebody has signed in (T-869). */
export function registerStartRoutes(app: FastifyInstance): void {
  const svc = app.autopilot.start;
  defineRoute(app, startGet, { handler: (c) => svc.get(c.guest, cookieOf(c)) });
  defineRoute(app, startFacts, { handler: (c) => svc.change(c.guest, cookieOf(c), c.body) });
  defineRoute(app, startMessages, {
    handler: (c) => svc.message(c.guest, cookieOf(c), c.body),
  });
  defineRoute(app, startClear, { handler: (c) => svc.clear(c.guest, cookieOf(c)) });
  const offer = app.autopilot.guestOffer;
  defineRoute(app, guestOfferGet, { handler: (c) => offer.get(callerOf(c)) });
  defineRoute(app, guestOfferClaim, {
    handler: (c) => offer.claim(callerOf(c), c.body, forget(c)),
  });
  defineRoute(app, guestOfferDiscard, { handler: (c) => offer.discard(callerOf(c), forget(c)) });
}
