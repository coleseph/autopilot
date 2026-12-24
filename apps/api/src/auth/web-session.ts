/**
 * Web session resolution (T-103 section 4). The browser holds WorkOS's sealed
 * session cookie plus two cookies of ours: a signed context cookie (our user id
 * and last-seen time, so limits are enforced locally as well as at the provider)
 * and a CSRF token bound to the session id.
 */
import { randomBytes } from 'node:crypto';
import {
  SESSION_ABSOLUTE_S,
  SESSION_IDLE_S,
  STEP_UP_MAX_AGE_S,
  type StepUpMethod,
} from '@autopilot/contracts';
import {
  clearCookie,
  COOKIE,
  hmac,
  safeEqual,
  signPayload,
  verifyPayload,
  type SetCookie,
} from './cookies.js';
import type { AuthServices } from './services.js';
import { readGrant, type Grant } from './step-up.js';

export interface WebContext {
  /** Our user id. */
  readonly uid: string;
  /** Provider user id this context was issued for. */
  readonly wu: string;
  /** Last activity, seconds since epoch. */
  readonly seen: number;
  /** First sign-in of this browser session; the absolute limit counts from here. */
  readonly ca: number;
  /** An identity link awaits the user's confirmation. */
  readonly lp?: true;
  /**
   * Created by a phone hand-off sign-in (T-901 section 2.3, T-902): the browser had no session, so
   * the session ends once the pairing or step-up code is issued.
   */
  readonly mf?: true;
}

export interface WebSession {
  readonly userId: string;
  readonly idpUserId: string;
  readonly sid: string;
  readonly authTime: number;
  readonly csrfToken: string | undefined;
  readonly linkPending: boolean;
  /** The session was created by a phone hand-off sign-in (WebContext.mf). */
  readonly mobileFlow: boolean;
  /** Display only (the shell's account label). Never log it. */
  readonly displayName?: string;
  readonly stepUp: { method: StepUpMethod; at: number } | undefined;
}

export type WebResolution =
  | { readonly kind: 'none' }
  | {
      readonly kind: 'invalid';
      readonly reason: 'idle' | 'absolute' | 'provider' | 'identity' | 'revoked';
    }
  | { readonly kind: 'ok'; readonly session: WebSession };

const SEEN_REFRESH_S = 60;

export function csrfValue(s: AuthServices, sid: string): string {
  const nonce = randomBytes(24).toString('base64url');
  return `${nonce}.${hmac(s.secrets.csrfKey, `${sid}.${nonce}`)}`;
}

function csrfValid(s: AuthServices, sid: string, value: string | undefined): value is string {
  if (!value) return false;
  const dot = value.indexOf('.');
  return (
    dot > 0 &&
    safeEqual(value.slice(dot + 1), hmac(s.secrets.csrfKey, `${sid}.${value.slice(0, dot)}`))
  );
}

export function contextCookie(s: AuthServices, ctx: WebContext): SetCookie {
  return {
    name: COOKIE.context,
    value: signPayload(s.secrets.contextKey, ctx),
    options: { maxAgeSeconds: SESSION_ABSOLUTE_S },
  };
}

export function csrfCookie(s: AuthServices, sid: string): SetCookie {
  return {
    name: COOKIE.csrf,
    value: csrfValue(s, sid),
    options: { maxAgeSeconds: SESSION_ABSOLUTE_S, httpOnly: false },
  };
}

export function clearSessionCookies(): SetCookie[] {
  return [COOKIE.session, COOKIE.context, COOKIE.stepUp, COOKIE.csrf].map(clearCookie);
}

export interface ResolveOutput {
  readonly cookies: SetCookie[];
  readonly audit: (
    name:
      | 'auth.session.expired_idle'
      | 'auth.session.expired_absolute'
      | 'auth.session.revoked_floor'
      | 'auth.step_up.grant_mismatch',
    userId: string,
    sid: string,
  ) => void;
}

/** Resolve the caller's web session from cookies. Pushes any cookie changes onto `out.cookies`. */
/** The provider refreshed the sealed session: send the new one back. */
function refreshedSessionCookie(sealed: string): ResolveOutput['cookies'][number] {
  return { name: COOKIE.session, value: sealed, options: { maxAgeSeconds: SESSION_ABSOLUTE_S } };
}

export async function resolveWebSession(
  s: AuthServices,
  cookies: Record<string, string>,
  out: ResolveOutput,
): Promise<WebResolution> {
  const sealed = cookies[COOKIE.session];
  if (!sealed) return { kind: 'none' };
  const nowS = Math.floor(s.now() / 1000);
  const loaded = await s.provider.loadSession(sealed);
  if (!loaded) return { kind: 'invalid', reason: 'provider' };
  const { session, user } = loaded;
  let ctx = verifyPayload<WebContext>(s.secrets.contextKey, cookies[COOKIE.context]);
  if (ctx?.wu !== user.id) {
    const uid = await s.identities.findUserId(user.id);
    if (!uid) return { kind: 'invalid', reason: 'identity' };
    ctx = { uid, wu: user.id, seen: nowS, ca: session.createdAt };
  }
  // Bulk revocation (T-510 CO-8): `auth_time` is the last active sign-in and a provider refresh
  // never moves it (WorkOS: "It advances only from an active authentication, not from a
  // refresh", docs/authkit/reauthentication), so a stolen refresh cookie dies with the floor.
  const floor = (await s.floors?.())?.sessions ?? null;
  if (floor !== null && session.authTime < floor) {
    out.audit('auth.session.revoked_floor', ctx.uid, session.sid);
    await s.provider.revokeSession(session.sid).catch(() => undefined);
    return { kind: 'invalid', reason: 'revoked' };
  }
  if (nowS - ctx.ca > SESSION_ABSOLUTE_S) {
    out.audit('auth.session.expired_absolute', ctx.uid, session.sid);
    await s.provider.revokeSession(session.sid);
    return { kind: 'invalid', reason: 'absolute' };
  }
  if (nowS - ctx.seen > SESSION_IDLE_S) {
    out.audit('auth.session.expired_idle', ctx.uid, session.sid);
    await s.provider.revokeSession(session.sid);
    return { kind: 'invalid', reason: 'idle' };
  }
  if (loaded.refreshedSealed) out.cookies.push(refreshedSessionCookie(loaded.refreshedSealed));
  if (nowS - ctx.seen > SEEN_REFRESH_S || cookies[COOKIE.context] === undefined) {
    ctx = { ...ctx, seen: nowS };
    out.cookies.push(contextCookie(s, ctx));
  }
  const csrf = cookies[COOKIE.csrf];
  if (!csrfValid(s, session.sid, csrf)) out.cookies.push(csrfCookie(s, session.sid));
  return {
    kind: 'ok',
    session: {
      userId: ctx.uid,
      idpUserId: user.id,
      sid: session.sid,
      authTime: session.authTime,
      csrfToken: csrfValid(s, session.sid, csrf) ? csrf : undefined,
      linkPending: ctx.lp === true,
      mobileFlow: ctx.mf === true,
      ...(user.firstName === undefined ? {} : { displayName: user.firstName }),
      stepUp: acceptGrant(s, readGrant(s, cookies[COOKIE.stepUp]), ctx.uid, session.sid, nowS, out),
    },
  };
}

function acceptGrant(
  s: AuthServices,
  grant: Grant | null,
  userId: string,
  sid: string,
  nowS: number,
  out: ResolveOutput,
): { method: StepUpMethod; at: number } | undefined {
  if (!grant || grant.userId !== userId) return undefined;
  if (grant.sid !== sid) {
    out.audit('auth.step_up.grant_mismatch', userId, sid);
    return undefined;
  }
  return nowS - grant.iat > STEP_UP_MAX_AGE_S ? undefined : { method: grant.method, at: grant.iat };
}
