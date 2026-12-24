/** The real PrincipalResolver (T-103 section 5, replaces T-108's test resolver). */
import { AppError } from '@autopilot/contracts';
import type { Principal, PrincipalResolver, ResolveContext } from '../deps';
import { clearCookie, COOKIE, parseCookies, type SetCookie } from './cookies.js';
import { verifyAccessToken } from './extension-tokens.js';
import { verifyMobileAccess } from './mobile-tokens.js';
import type { AuthServices } from './services.js';
import { clearSessionCookies, resolveWebSession } from './web-session.js';

const BEARER = /^Bearer ([A-Za-z0-9._-]+)$/;

function bearerOf(header: string | string[] | undefined): string | null | undefined {
  if (header === undefined) return undefined;
  const value = Array.isArray(header) ? header[0] : header;
  return BEARER.exec(value ?? '')?.[1] ?? null;
}

export function createPrincipalResolver(s: AuthServices): PrincipalResolver {
  return {
    async resolve(headers, out: SetCookie[] = [], ctx?: ResolveContext) {
      const cookies = parseCookies(headers['cookie']);
      const bearer = bearerOf(headers['authorization']);
      const hasSession = cookies[COOKIE.session] !== undefined;
      // Ambiguous credentials are never resolved by picking one.
      if (bearer !== undefined && hasSession) {
        throw new AppError('unauthenticated', 'Authentication required');
      }
      if (bearer !== undefined) {
        // The audience comes from the token that verified, never from an unverified claim
        // (T-901 T4): a mobile token verifies only against the mobile `aud` and `iss`.
        const mobile = bearer ? await verifyMobileAccess(s, bearer) : { kind: 'none' as const };
        if (mobile.kind === 'inactive') {
          throw new AppError('unauthenticated', 'Authentication required');
        }
        if (mobile.kind === 'ok') {
          return {
            userId: mobile.claims.sub,
            audience: 'mobile',
            pairingId: mobile.claims.pid,
            tokenId: mobile.claims.jti,
          };
        }
        // Checked before the token: an outdated build is told to update, not to re-pair.
        await s.extensionVersion?.check(headers);
        const claims = bearer ? await verifyAccessToken(s, bearer) : null;
        if (!claims) throw new AppError('unauthenticated', 'Authentication required');
        return {
          userId: claims.sub,
          audience: 'extension',
          pairingId: claims.pid,
          tokenId: claims.jti,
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
      const principal: Principal = {
        userId: w.userId,
        audience: 'web',
        sid: w.sid,
        idpUserId: w.idpUserId,
        authTime: w.authTime,
        ...(w.csrfToken ? { csrfToken: w.csrfToken } : {}),
        ...(w.stepUp ? { stepUp: w.stepUp } : {}),
        ...(w.linkPending ? { linkPending: true } : {}),
        ...(w.displayName === undefined ? {} : { displayName: w.displayName }),
      };
      return principal;
    },
  };
}

export { clearCookie };
