/**
 * Employer sessions (T-965 part 2b, D1 and D3), shaped like the web session of T-103 section 4 but
 * sharing nothing with it: the employer WorkOS client's sealed session, a signed context cookie
 * (our employer user id, the provider user it was issued for, last-seen and first sign-in times),
 * and a CSRF token bound to the provider session id. Every cookie is `__Host-ape_*`, so no
 * candidate cookie (`__Host-ap_*`) is ever read here, and the keys are the employer's own.
 */
import { randomBytes } from 'node:crypto';
import { SESSION_ABSOLUTE_S, SESSION_IDLE_S, EMPLOYER_AUDIENCE } from '@autopilot/contracts';
import {
  clearCookie,
  hmac,
  parseCookies,
  safeEqual,
  signPayload,
  verifyPayload,
  type SetCookie,
} from '../auth/cookies';
import { deriveSubkey } from '../auth/subkeys';
import type {
  EmployerAuth,
  EmployerPrincipal,
  EmployerPrincipalResolver,
  EmployerSecrets,
} from './types';

export const EMPLOYER_COOKIE = {
  session: '__Host-ape_session',
  context: '__Host-ape_ctx',
  csrf: '__Host-ape_csrf',
  state: '__Host-ape_state',
} as const;

export function deriveEmployerSecrets(authKey: string): EmployerSecrets {
  return {
    contextKey: deriveSubkey(authKey, 'autopilot/employer-context/v1'),
    stateKey: deriveSubkey(authKey, 'autopilot/employer-state/v1'),
    csrfKey: deriveSubkey(authKey, 'autopilot/employer-csrf/v1'),
    refKey: deriveSubkey(authKey, 'autopilot/employer-session-ref/v1'),
  };
}

export interface EmployerContext {
  /** Our employer user id. */
  readonly eu: string;
  /** The employer provider's user id this context was issued for. */
  readonly wu: string;
  readonly seen: number;
  readonly ca: number;
}

const SEEN_REFRESH_S = 60;

export function employerCsrfValue(auth: EmployerAuth, sid: string): string {
  const nonce = randomBytes(24).toString('base64url');
  return `${nonce}.${hmac(auth.secrets.csrfKey, `${sid}.${nonce}`)}`;
}

function csrfValid(auth: EmployerAuth, sid: string, value: string | undefined): value is string {
  if (!value) return false;
  const dot = value.indexOf('.');
  return (
    dot > 0 &&
    safeEqual(value.slice(dot + 1), hmac(auth.secrets.csrfKey, `${sid}.${value.slice(0, dot)}`))
  );
}

/** The cookies a successful callback sets: session, context and CSRF. */
export function employerSessionCookies(
  auth: EmployerAuth,
  input: { sealed: string; sid: string; ctx: EmployerContext },
): SetCookie[] {
  const max = { maxAgeSeconds: SESSION_ABSOLUTE_S };
  return [
    { name: EMPLOYER_COOKIE.session, value: input.sealed, options: max },
    contextCookie(auth, input.ctx),
    csrfCookie(auth, input.sid),
  ];
}

function contextCookie(auth: EmployerAuth, ctx: EmployerContext): SetCookie {
  return {
    name: EMPLOYER_COOKIE.context,
    value: signPayload(auth.secrets.contextKey, ctx),
    options: { maxAgeSeconds: SESSION_ABSOLUTE_S },
  };
}

function csrfCookie(auth: EmployerAuth, sid: string): SetCookie {
  return {
    name: EMPLOYER_COOKIE.csrf,
    value: employerCsrfValue(auth, sid),
    // The employer web app reads it to echo it in x-csrf-token, so it is not HttpOnly.
    options: { maxAgeSeconds: SESSION_ABSOLUTE_S, httpOnly: false },
  };
}

export function clearEmployerCookies(): SetCookie[] {
  return [EMPLOYER_COOKIE.session, EMPLOYER_COOKIE.context, EMPLOYER_COOKIE.csrf].map(clearCookie);
}

/** The provider session behind a principal, for sign-out. Never logged. */
export interface EmployerSessionHandle {
  readonly sid: string;
}

/**
 * Resolves the employer principal from the employer cookies. A context cookie issued for another
 * provider user, or none, is no session: the context is created only by the callback, so a sealed
 * session alone (say, one minted for another client) never signs anyone in. Idle and absolute
 * limits end the session at the provider too. Membership is not checked here: withEmployerTx
 * checks it on every request (review condition 7).
 */
export function employerPrincipals(
  auth: EmployerAuth,
  sessions: WeakMap<EmployerPrincipal, EmployerSessionHandle> = new WeakMap(),
): EmployerPrincipalResolver & {
  readonly sessions: WeakMap<EmployerPrincipal, EmployerSessionHandle>;
} {
  return {
    sessions,
    async resolve(headers, out) {
      const cookies = parseCookies(headers['cookie']);
      const sealed = cookies[EMPLOYER_COOKIE.session];
      if (!sealed) return null;
      const end = (sid?: string) => {
        out.push(...clearEmployerCookies());
        if (sid) void auth.provider.revokeSession(sid).catch(() => undefined);
        return null;
      };
      const loaded = await auth.provider.loadSession(sealed).catch(() => null);
      if (!loaded) return end();
      const { session, user } = loaded;
      let ctx = verifyPayload<EmployerContext>(
        auth.secrets.contextKey,
        cookies[EMPLOYER_COOKIE.context],
      );
      if (!ctx || ctx.wu !== user.id) return end();
      const nowS = Math.floor(auth.now() / 1000);
      if (nowS - ctx.ca > SESSION_ABSOLUTE_S || nowS - ctx.seen > SESSION_IDLE_S)
        return end(session.sid);
      if (loaded.refreshedSealed)
        out.push({
          name: EMPLOYER_COOKIE.session,
          value: loaded.refreshedSealed,
          options: { maxAgeSeconds: SESSION_ABSOLUTE_S },
        });
      if (nowS - ctx.seen > SEEN_REFRESH_S) {
        ctx = { ...ctx, seen: nowS };
        out.push(contextCookie(auth, ctx));
      }
      const csrf = cookies[EMPLOYER_COOKIE.csrf];
      const valid = csrfValid(auth, session.sid, csrf);
      if (!valid) out.push(csrfCookie(auth, session.sid));
      const principal: EmployerPrincipal = {
        employerUserId: ctx.eu,
        audience: EMPLOYER_AUDIENCE,
        csrfToken: valid ? csrf : undefined,
        sessionRef: hmac(auth.secrets.refKey, session.sid).slice(0, 16),
      };
      sessions.set(principal, { sid: session.sid });
      return principal;
    },
  };
}
