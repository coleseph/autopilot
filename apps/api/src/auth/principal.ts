/** The real PrincipalResolver (T-103 section 5, replaces T-108's test resolver). */
import { AppError, MOBILE_STEP_UP_HEADER } from '@autopilot/contracts';
import type { Principal, PrincipalResolver, ResolveContext } from '../deps';
import { clearCookie, COOKIE, parseCookies, type SetCookie } from './cookies.js';
import { verifyAccessToken } from './extension-tokens.js';
import { firstMismatch, readMobileStepUp } from './mobile-step-up.js';
import { verifyMobileAccess } from './mobile-tokens.js';
import type { AuthServices } from './services.js';
import { clearSessionCookies, resolveWebSession, type WebSession } from './web-session.js';

const BEARER = /^Bearer ([A-Za-z0-9._-]+)$/;

function bearerOf(header: string | string[] | undefined): string | null | undefined {
  if (header === undefined) return undefined;
  const value = Array.isArray(header) ? header[0] : header;
  return BEARER.exec(value ?? '')?.[1] ?? null;
}

/**
 * The account's status, read in the principal step on the users primary key (T-810). A gone or
 * disabled account is unauthenticated; for a web session the provider session is also revoked, the
 * cookies cleared and the event audited (no user id: the row may be gone).
 */
async function liveAccount(
  s: AuthServices,
  userId: string,
  web?: { sid: string; traceId: string; out: SetCookie[]; ctx: ResolveContext | undefined },
): Promise<'active' | 'pending_deletion'> {
  const status = await s.identities.accountStatus(userId);
  if (status === 'active' || status === 'pending_deletion') return status;
  if (web) {
    const report = (err: unknown) => {
      web.ctx?.onSideEffectError?.(err);
    };
    await s.provider.revokeSession(web.sid).catch(report);
    await s.audit
      .record({
        name: 'auth.session.account_gone',
        userId: null,
        traceId: web.traceId,
        subjectId: web.sid,
        outcome: 'denied',
        detail: status ?? 'missing',
      })
      .catch(report);
    web.out.push(...clearSessionCookies());
  }
  throw new AppError('unauthenticated', 'Authentication required');
}

type MobileClaims = Extract<
  Awaited<ReturnType<typeof verifyMobileAccess>>,
  { kind: 'ok' }
>['claims'];

/** A verified mobile access token, with its step-up grant when one is presented (T-901 2.1). */
async function mobilePrincipal(
  s: AuthServices,
  headers: Record<string, string | string[] | undefined>,
  claims: MobileClaims,
  ctx?: ResolveContext,
): Promise<Principal> {
  const { sub: userId, pid: pairingId, jti } = claims;
  // The account itself is checked on every request, as for the extension (T-810).
  const status = await liveAccount(s, userId);
  // A step-up grant counts only for the pairing and user it was minted for (T-901 2.1).
  const grantHeader = headers[MOBILE_STEP_UP_HEADER];
  const stepUp = readMobileStepUp(s, Array.isArray(grantHeader) ? grantHeader[0] : grantHeader, {
    userId,
    pairingId,
  });
  if (stepUp.kind === 'mismatch' && (await firstMismatch(s, pairingId, stepUp.jti))) {
    await s.audit.record({
      name: 'auth.mobile.step_up_mismatch',
      userId,
      traceId: ctx?.traceId ?? 'untraced',
      subjectId: pairingId,
      outcome: 'denied',
      detail: 'grant',
    });
  }
  return {
    userId,
    audience: 'mobile',
    pairingId,
    tokenId: jti,
    ...(stepUp.kind === 'ok' ? { authTime: stepUp.authTime, stepUp: stepUp.stepUp } : {}),
    ...(status === 'pending_deletion' ? { pendingDeletion: true } : {}),
  };
}

/** The web principal for a resolved session; optional flags appear only when set. */
function webPrincipal(w: WebSession, status: 'active' | 'pending_deletion'): Principal {
  return {
    userId: w.userId,
    audience: 'web',
    sid: w.sid,
    idpUserId: w.idpUserId,
    authTime: w.authTime,
    ...(w.csrfToken ? { csrfToken: w.csrfToken } : {}),
    ...(w.stepUp ? { stepUp: w.stepUp } : {}),
    ...(w.linkPending ? { linkPending: true } : {}),
    ...(w.mobileFlow ? { mobileFlow: true as const } : {}),
    ...(status === 'pending_deletion' ? { pendingDeletion: true } : {}),
    ...(w.displayName === undefined ? {} : { displayName: w.displayName }),
  };
}

export function createPrincipalResolver(s: AuthServices): PrincipalResolver {
  return {
    async resolve(headers, out: SetCookie[] = [], ctx?: ResolveContext) {
      const cookies = parseCookies(headers['cookie']);
      const bearer = bearerOf(headers['authorization']);
      const hasSession = cookies[COOKIE.session] !== undefined;
      // Ambiguous credentials are never resolved by picking one.
      if (bearer !== undefined && hasSession)
        throw new AppError('unauthenticated', 'Authentication required');
      if (bearer !== undefined) {
        // The audience comes from the token that verified, never from an unverified claim
        // (T-901 T4): a mobile token verifies only against the mobile `aud` and `iss`.
        const mobile = bearer ? await verifyMobileAccess(s, bearer) : { kind: 'none' as const };
        if (mobile.kind === 'inactive')
          throw new AppError('unauthenticated', 'Authentication required');
        if (mobile.kind === 'ok') {
          // Before the account lookup: an outdated build is told to update (T-914).
          await s.mobileVersion?.check(headers);
          return mobilePrincipal(s, headers, mobile.claims, ctx);
        }
        // Checked before the token: an outdated build is told to update, not to re-pair.
        await s.extensionVersion?.check(headers);
        const claims = bearer ? await verifyAccessToken(s, bearer) : null;
        if (!claims) throw new AppError('unauthenticated', 'Authentication required');
        // The account itself is checked on every request, not only at pairing (T-810).
        const status = await liveAccount(s, claims.sub);
        return {
          userId: claims.sub,
          audience: 'extension',
          pairingId: claims.pid,
          tokenId: claims.jti,
          ...(status === 'pending_deletion' ? { pendingDeletion: true } : {}),
        };
      }
      if (!hasSession) return null;
      // The trace id is the server's (`req.id`), never the client's x-request-id (T-710).
      const traceId = ctx?.traceId ?? 'untraced';
      const pendingAudits: Promise<void>[] = [];
      const resolved = await resolveWebSession(s, cookies, {
        cookies: out,
        audit: (name, userId, sid) => {
          // A failed audit write must not become an unhandled rejection: it is caught, reported
          // with the request's trace id, and awaited below so nothing outlives the request.
          pendingAudits.push(
            s.audit
              .record({ name, userId, traceId, subjectId: sid, outcome: 'denied' })
              .catch((err: unknown) => {
                ctx?.onSideEffectError?.(err);
              }),
          );
        },
      });
      await Promise.all(pendingAudits);
      if (resolved.kind === 'invalid') {
        out.push(...clearSessionCookies());
        throw new AppError('unauthenticated', 'Authentication required');
      }
      if (resolved.kind === 'none') return null;
      const w = resolved.session;
      // One primary-key read in the same step (T-810): the context cookie's uid is not proof that
      // the account still exists. A gone or disabled account ends the session everywhere.
      const status = await liveAccount(s, w.userId, { sid: w.sid, traceId, out, ctx });
      return webPrincipal(w, status);
    },

    async pendingDeletionRefused(principal, ctx) {
      // Once per session (web) or pairing (extension) for the session's longest life.
      const subject = principal.sid ?? principal.pairingId;
      if (!subject) return;
      const first = await s.kv.setNx(`pdr:${subject}`, '1', PENDING_REFUSAL_AUDIT_TTL_S);
      if (!first) return;
      await s.audit.record({
        name: 'auth.account.pending_deletion_refused',
        userId: principal.userId,
        traceId: ctx.traceId,
        subjectId: subject,
        outcome: 'denied',
      });
    },
  };
}

/** The once-per-session audit marker outlives any session: 30 days covers the deletion grace period. */
const PENDING_REFUSAL_AUDIT_TTL_S = 30 * 86_400;

export { clearCookie };
