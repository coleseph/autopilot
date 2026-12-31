import { startClear, startFacts, startGet, startMessages } from '@autopilot/contracts';
import { GUEST_IDLE_SECONDS } from '@autopilot/kv';
import type { FastifyInstance } from 'fastify';
import { COOKIE, type CookieOptions } from '../auth/cookies';
import { defineRoute } from '../routing/defineRoute';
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

/** Visitors without an account (T-863). */
export function registerStartRoutes(app: FastifyInstance): void {
  const svc = app.autopilot.start;
  defineRoute(app, startGet, { handler: (c) => svc.get(c.guest, cookieOf(c)) });
  defineRoute(app, startFacts, { handler: (c) => svc.change(c.guest, cookieOf(c), c.body) });
  defineRoute(app, startMessages, {
    handler: (c) => svc.message(c.guest, cookieOf(c), c.body),
  });
  defineRoute(app, startClear, { handler: (c) => svc.clear(c.guest, cookieOf(c)) });
}
