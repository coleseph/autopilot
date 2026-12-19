/** The real PrincipalResolver (T-103 section 5, replaces T-108's test resolver). */
import { AppError } from '@autopilot/contracts';
import type { Principal, PrincipalResolver } from '../deps';
import { clearCookie, COOKIE, parseCookies, type SetCookie } from './cookies.js';
import { verifyAccessToken } from './extension-tokens.js';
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
    async resolve(headers, out: SetCookie[] = []) {
      const cookies = parseCookies(headers['cookie']);
      const bearer = bearerOf(headers['authorization']);
      const hasSession = cookies[COOKIE.session] !== undefined;
      // Ambiguous credentials are never resolved by picking one.
      if (bearer !== undefined && hasSession) {
        throw new AppError('unauthenticated', 'Authentication required');
      }
      if (bearer !== undefined) {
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
      const traceId =
        typeof headers['x-request-id'] === 'string' ? headers['x-request-id'] : 'unknown';
      const resolved = await resolveWebSession(s, cookies, {
        cookies: out,
        audit: (name, userId, sid) => {
          void s.audit.record({ name, userId, traceId, subjectId: sid, outcome: 'denied' });
        },
      });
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
      };
      return principal;
    },
  };
}

export { clearCookie };
