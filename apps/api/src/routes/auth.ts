/** /v1/auth/* routes (T-103). Handlers are thin: they call the auth services and set cookies. */
import { randomBytes } from 'node:crypto';
import {
  AI_CONSENT_VERSION,
  authCallback,
  clientBucket,
  authDevicesList,
  authDevicesRevoke,
  authExtensionPair,
  authExtensionRefresh,
  EXTENSION_VERSION_HEADER,
  authExtensionToken,
  authMobilePairStart,
  authMobileRefresh,
  authMobileStepUp,
  authMobileStepUpComplete,
  authMobileStepUpStart,
  authMobileToken,
  authLinkConfirm,
  authLinkDecline,
  authMe,
  authSessionsList,
  authSessionsRevoke,
  authSessionsRevokeOthers,
  authSignIn,
  authSignOut,
  authStepUpChallenge,
  authStepUpVerify,
  AppError,
  SESSION_ABSOLUTE_S,
  STEP_UP_MAX_AGE_S,
  type AuthMethod,
} from '@autopilot/contracts';
import type { FastifyInstance } from 'fastify';
import { deviceLabel, ipPrefix } from '../auth/audit.js';
import { COOKIE, hmac, safeEqual, signPayload, verifyPayload } from '../auth/cookies.js';
import { revokeDevice } from '../auth/device-revoke.js';
import { completePairing, refresh, startPairing } from '../auth/extension-tokens.js';
import {
  completeMobileStepUp,
  exchangeMobileStepUp,
  startMobileStepUp,
} from '../auth/mobile-step-up.js';
import { completeMobilePairing, refreshMobile, startMobilePairing } from '../auth/mobile-tokens.js';
import { assertNotLocked, recordFailure, RULES } from '../auth/lockout.js';
import {
  deviceBrowser,
  deviceCookie,
  deviceHash,
  deviceOs,
  newDeviceId,
  presentedDeviceId,
} from '../auth/devices.js';
import { decideLink } from '../auth/linking.js';
import type { AuthServices } from '../auth/services.js';
import {
  mintGrantCookie,
  startChallenge,
  verifyChallenge,
  type StepUpActor,
} from '../auth/step-up.js';
import { clearSessionCookies, contextCookie, csrfCookie } from '../auth/web-session.js';
import type { Principal } from '../deps';
import { requireStepUp } from '../routing/authz';
import { defineRoute } from '../routing/defineRoute';

interface SignInState {
  readonly n: string;
  /** Present for a step-up re-authentication: the user who must come back. */
  readonly su?: string;
  /** The session this sign-in creates belongs to a phone hand-off and ends after it (T-902). */
  readonly mf?: true;
  /** A hand-off session this step-up re-auth replaces; revoked once the new one is set (T-902). */
  readonly ms?: string;
  readonly exp: number;
}

const STATE_TTL_S = 600;

function webActor(principal: Principal | null): StepUpActor {
  if (!principal?.sid || !principal.idpUserId)
    throw new AppError('unauthenticated', 'Authentication required');
  return {
    userId: principal.userId,
    sid: principal.sid,
    idpUserId: principal.idpUserId,
    authTime: principal.authTime,
  };
}

const methodLabel = (m: AuthMethod): AuthMethod => m;

interface DeviceCtx {
  readonly cookies: Readonly<Record<string, string | undefined>>;
  readonly userAgent: string;
  readonly ip: string;
  readonly traceId: string;
  setCookie(name: string, value: string, options?: { maxAgeSeconds?: number }): void;
}

/**
 * T-510 CO-21 (docs/design/T-510-new-device.md D1, D3, D6). A missing, malformed or unknown device
 * cookie counts as new. The cookie is (re)set on every successful callback so its 400 days restart.
 */
async function recordDevice(
  svc: AuthServices,
  ctx: DeviceCtx,
  who: { userId: string; signUp: boolean; sid: string },
): Promise<void> {
  const deviceId = presentedDeviceId(ctx.cookies[COOKIE.device]) ?? newDeviceId();
  const kind = await svc.devices.recordSignIn({
    userId: who.userId,
    deviceHash: deviceHash(svc.secrets.deviceKey, who.userId, deviceId),
    signUp: who.signUp,
    browser: deviceBrowser(ctx.userAgent),
    os: deviceOs(ctx.userAgent),
    now: new Date(svc.now()),
  });
  const c = deviceCookie(deviceId);
  ctx.setCookie(c.name, c.value, c.options);
  if (kind === 'known') return;
  await svc.audit.record({
    name: 'auth.device.new',
    userId: who.userId,
    traceId: ctx.traceId,
    subjectId: who.sid,
    ip: ipPrefix(ctx.ip),
    userAgent: deviceLabel(ctx.userAgent),
    outcome: 'ok',
    detail: kind,
  });
}

export function registerAuthRoutes(app: FastifyInstance): void {
  const s = (): AuthServices => app.autopilot.auth;

  defineRoute(app, authSignIn, {
    handler: (ctx) => {
      const svc = s();
      if (ctx.query.stepUp && !ctx.principal) {
        throw new AppError('unauthenticated', 'Authentication required');
      }
      const state: SignInState = {
        n: randomBytes(18).toString('base64url'),
        ...(ctx.query.stepUp && ctx.principal ? { su: ctx.principal.userId } : {}),
        // Only a hand-off that found no session marks the new one, and a step-up re-auth inside such
        // a session keeps the mark. A session the user already had is never ended (T-901 2.3).
        ...((ctx.query.flow === 'mobile' && !ctx.principal) ||
        (ctx.query.stepUp && ctx.principal?.mobileFlow)
          ? { mf: true as const }
          : {}),
        ...(ctx.query.stepUp && ctx.principal?.mobileFlow && ctx.principal.sid
          ? { ms: ctx.principal.sid }
          : {}),
        exp: Math.floor(svc.now() / 1000) + STATE_TTL_S,
      };
      ctx.setCookie(COOKIE.state, signPayload(svc.secrets.contextKey, state), {
        maxAgeSeconds: STATE_TTL_S,
      });
      return Promise.resolve({
        authorizationUrl: svc.provider.authorizationUrl({
          state: state.n,
          redirectUri: svc.redirectUri,
          maxAgeZero: ctx.query.stepUp === 'true',
        }),
      });
    },
  });

  defineRoute(app, authCallback, {
    handler: async (ctx) => {
      const svc = s();
      const nowS = Math.floor(svc.now() / 1000);
      const state = verifyPayload<SignInState>(svc.secrets.contextKey, ctx.cookies[COOKIE.state]);
      const failure = async (detail: string): Promise<never> => {
        await svc.audit.record({
          name: 'auth.sign_in.failure',
          userId: null,
          traceId: ctx.traceId,
          ip: ipPrefix(ctx.ip),
          outcome: 'denied',
          detail,
        });
        await recordFailure(svc, RULES.callbackFailure, clientBucket(ctx.ip), (seconds) =>
          svc.audit.record({
            name: 'auth.lockout',
            userId: null,
            traceId: ctx.traceId,
            ip: ipPrefix(ctx.ip),
            outcome: 'denied',
            detail: `callback:${String(seconds)}s`,
          }),
        );
        throw new AppError('invalid_request', 'Sign-in failed');
      };
      await assertNotLocked(svc, RULES.callbackFailure, clientBucket(ctx.ip));
      if (!state || state.exp < nowS || !safeEqual(state.n, ctx.query.state))
        return failure('bad_state');
      ctx.clearCookie(COOKIE.state);
      let result;
      try {
        result = await svc.provider.authenticateWithCode(ctx.query.code, {
          ip: ctx.ip,
          userAgent: ctx.userAgent,
        });
      } catch {
        return failure('provider_rejected');
      }
      if (!result.user.emailVerified) return failure('email_unverified');
      const link = decideLink(result);
      if (link.kind === 'refuse') return failure('link_unverified_email');
      let userId = await svc.identities.findUserId(result.user.id);
      if (state.su !== undefined && userId !== state.su) return failure('step_up_wrong_user');
      // D3: only the callback that creates the user row is a sign-up; zero known devices is not.
      const signUp = userId === null;
      userId ??= await svc.identities.createUser({
        providerUserId: result.user.id,
        email: result.user.email,
      });
      // CO-24: the verified email may have changed at the provider; keep its fingerprint current.
      await svc.emailReuse?.account(userId, result.user.email);
      const sid = result.session.sid;
      // T-510 CO-21: every check has passed; record the browser before any session cookie is set.
      await recordDevice(svc, ctx, { userId, signUp, sid });
      ctx.setCookie(COOKIE.session, result.sealedSession, { maxAgeSeconds: SESSION_ABSOLUTE_S });
      const linkPending = link.kind === 'pending_confirmation';
      if (linkPending) await svc.identities.setLinkPending(userId, true);
      const webCtx = {
        uid: userId,
        wu: result.user.id,
        seen: nowS,
        ca: nowS,
        ...(linkPending ? { lp: true as const } : {}),
        ...(state.mf ? { mf: true as const } : {}),
      };
      const c = contextCookie(svc, webCtx);
      ctx.setCookie(c.name, c.value, c.options);
      // The hand-off session this re-auth replaced has no cookie left; end it at the provider too.
      if (state.ms !== undefined && state.ms !== sid)
        await svc.provider.revokeSession(state.ms).catch(() => undefined);
      const csrf = csrfCookie(svc, sid);
      ctx.setCookie(csrf.name, csrf.value, csrf.options);
      await svc.audit.record({
        name: linkPending ? 'auth.link.requested' : 'auth.sign_in.success',
        userId,
        traceId: ctx.traceId,
        subjectId: sid,
        ip: ipPrefix(ctx.ip),
        userAgent: deviceLabel(ctx.userAgent),
        outcome: 'ok',
        detail: methodLabel(result.session.authMethod),
      });
      if (linkPending) return { status: 'link_pending' as const };
      if (state.su === undefined) return { status: 'signed_in' as const };
      if (result.session.authMethod !== 'passkey') return { status: 'totp_required' as const };
      // Passkey user verification (biometric or PIN) counts as the second factor.
      const grant = mintGrantCookie(svc, { sid, userId, method: 'passkey', iat: nowS });
      ctx.setCookie(grant.name, grant.value, grant.options);
      await svc.audit.record({
        name: 'auth.step_up.success',
        userId,
        traceId: ctx.traceId,
        subjectId: sid,
        outcome: 'ok',
        detail: 'passkey',
      });
      return { status: 'step_up_complete' as const };
    },
  });

  defineRoute(app, authMe, {
    handler: async (ctx) => {
      const p = ctx.principal;
      const fresh = (t: number | undefined) =>
        t !== undefined && Math.floor(s().now() / 1000) - t <= STEP_UP_MAX_AGE_S;
      // AI consent (T-924 D6): one indexed read of the user's own row, in its own short transaction
      // (the route is externalIo, so no request transaction is open and nothing nests).
      const consent =
        p === null
          ? { ask: true, answer: null, version: AI_CONSENT_VERSION, allowed: false }
          : await app.autopilot.db.withUserTx(p.userId, (tx) =>
              app.autopilot.aiConsent.status(tx, p.userId),
            );
      return {
        userId: p?.userId ?? '',
        audience: p?.audience ?? 'web',
        stepUpFresh: fresh(p?.authTime) && fresh(p?.stepUp?.at),
        linkPending: p?.linkPending === true,
        ...(p?.displayName === undefined ? {} : { displayName: p.displayName }),
        aiConsent: { ask: consent.ask, answer: consent.answer, version: consent.version },
        aiAllowed: consent.allowed,
      };
    },
  });

  defineRoute(app, authSignOut, {
    handler: async (ctx) => {
      const actor = webActor(ctx.principal);
      await s().provider.revokeSession(actor.sid);
      for (const c of clearSessionCookies()) ctx.setCookie(c.name, c.value, c.options);
      await s().audit.record({
        name: 'auth.sign_out',
        userId: actor.userId,
        traceId: ctx.traceId,
        subjectId: actor.sid,
        outcome: 'ok',
      });
      return { ok: true as const };
    },
  });

  defineRoute(app, authSessionsList, {
    handler: async (ctx) => {
      const actor = webActor(ctx.principal);
      const sessions = await s().provider.listSessions(actor.idpUserId);
      return {
        items: sessions.map((x) => ({
          id: x.sid,
          current: x.sid === actor.sid,
          createdAt: new Date(x.createdAt * 1000).toISOString(),
          lastActiveAt: new Date(x.lastActiveAt * 1000).toISOString(),
          authMethod: x.authMethod,
          device: deviceLabel(x.userAgent),
          ipPrefix: ipPrefix(x.ip),
        })),
      };
    },
  });

  defineRoute(app, authSessionsRevoke, {
    // Ownership is the provider's: only the caller's own sessions are revocable. Others are 404.
    ownership: async (_tx, principal, id) =>
      (await s().provider.listSessions(webActor(principal).idpUserId)).some((x) => x.sid === id),
    handler: async (ctx) => {
      const actor = webActor(ctx.principal);
      await s().provider.revokeSession(ctx.params.sessionId);
      if (ctx.params.sessionId === actor.sid)
        for (const c of clearSessionCookies()) ctx.setCookie(c.name, c.value, c.options);
      await s().audit.record({
        name: 'auth.session.revoke',
        userId: actor.userId,
        traceId: ctx.traceId,
        subjectId: ctx.params.sessionId,
        outcome: 'ok',
      });
      return { ok: true as const };
    },
  });

  defineRoute(app, authSessionsRevokeOthers, {
    handler: async (ctx) => {
      const actor = webActor(ctx.principal);
      const others = (await s().provider.listSessions(actor.idpUserId)).filter(
        (x) => x.sid !== actor.sid,
      );
      for (const x of others) {
        await s().provider.revokeSession(x.sid);
        await s().audit.record({
          name: 'auth.session.revoke',
          userId: actor.userId,
          traceId: ctx.traceId,
          subjectId: x.sid,
          outcome: 'ok',
        });
      }
      return { revoked: others.length };
    },
  });

  defineRoute(app, authStepUpChallenge, {
    handler: async (ctx) => ({ challengeId: await startChallenge(s(), webActor(ctx.principal)) }),
  });

  defineRoute(app, authStepUpVerify, {
    handler: async (ctx) => {
      const actor = webActor(ctx.principal);
      const grant = await verifyChallenge(
        s(),
        actor,
        ctx.body.challengeId,
        ctx.body.code,
        ctx.traceId,
      );
      ctx.setCookie(grant.name, grant.value, grant.options);
      const csrf = csrfCookie(s(), actor.sid); // privilege change: rotate the CSRF token
      ctx.setCookie(csrf.name, csrf.value, csrf.options);
      return { method: 'totp' as const };
    },
  });

  const resolveLink =
    (outcome: 'confirmed' | 'declined') =>
    async (ctx: {
      principal: Principal | null;
      traceId: string;
      setCookie: (n: string, v: string, o?: { maxAgeSeconds?: number }) => void;
    }) => {
      const actor = webActor(ctx.principal);
      await s().identities.setLinkPending(actor.userId, false);
      const c = contextCookie(s(), {
        uid: actor.userId,
        wu: actor.idpUserId,
        seen: Math.floor(s().now() / 1000),
        ca: ctx.principal?.authTime ?? Math.floor(s().now() / 1000),
        ...(ctx.principal?.mobileFlow ? { mf: true as const } : {}),
      });
      ctx.setCookie(c.name, c.value, c.options);
      await s().audit.record({
        name: outcome === 'confirmed' ? 'auth.link.confirmed' : 'auth.link.declined',
        userId: actor.userId,
        traceId: ctx.traceId,
        subjectId: actor.sid,
        outcome: 'ok',
      });
      return { ok: true as const };
    };
  defineRoute(app, authLinkConfirm, { handler: resolveLink('confirmed') });
  defineRoute(app, authLinkDecline, { handler: resolveLink('declined') });

  defineRoute(app, authExtensionPair, {
    handler: (ctx) =>
      startPairing(s(), {
        userId: webActor(ctx.principal).userId,
        codeChallenge: ctx.body.codeChallenge,
        deviceLabel: ctx.body.deviceLabel,
      }),
  });
  // An outdated extension build gets no new tokens (T-510 CO-8): it is told to update first.
  const versionOk = (v: string | undefined) =>
    s().extensionVersion?.check({ [EXTENSION_VERSION_HEADER]: v }) ?? Promise.resolve();
  defineRoute(app, authExtensionToken, {
    handler: async (ctx) => {
      await versionOk(ctx.extensionVersion);
      return completePairing(
        s(),
        ctx.body.code,
        ctx.body.codeVerifier,
        ctx.traceId,
        ctx.body.installationId,
      );
    },
  });
  defineRoute(app, authExtensionRefresh, {
    handler: async (ctx) => {
      await versionOk(ctx.extensionVersion);
      return refresh(s(), ctx.body.refreshToken, ctx.traceId);
    },
  });

  // Mobile app pairing (T-901). pair/start is a web route; token and refresh are public, like the
  // extension's: the code, the PKCE verifier and the device-key proof are the credentials.
  defineRoute(app, authMobilePairStart, {
    handler: async (ctx) => {
      const actor = webActor(ctx.principal);
      const out = await startMobilePairing(s(), actor, ctx.body);
      await endHandoffSession(ctx, actor);
      return out;
    },
  });
  defineRoute(app, authMobileToken, {
    handler: (ctx) => completeMobilePairing(s(), ctx.body, ctx.traceId),
  });
  defineRoute(app, authMobileRefresh, {
    handler: (ctx) => refreshMobile(s(), ctx.body.refreshToken, ctx.mobileProof, ctx.traceId),
  });

  /**
   * T-901 section 2.3: once a hand-off code is issued, a web session that the hand-off itself
   * created is signed out and its cookies cleared, so nothing is left in an Android Custom Tab. A
   * session the user already had is kept. Both are audited.
   */
  const endHandoffSession = async (
    ctx: {
      principal: Principal | null;
      traceId: string;
      setCookie: (n: string, v: string, o?: { maxAgeSeconds?: number }) => void;
    },
    actor: StepUpActor,
  ): Promise<void> => {
    const ended = ctx.principal?.mobileFlow === true;
    if (ended) {
      await s().provider.revokeSession(actor.sid);
      for (const c of clearSessionCookies()) ctx.setCookie(c.name, c.value, c.options);
    }
    await s().audit.record({
      name: ended ? 'auth.mobile.flow_session_ended' : 'auth.mobile.flow_session_kept',
      userId: actor.userId,
      traceId: ctx.traceId,
      subjectId: actor.sid,
      outcome: 'ok',
    });
  };

  // Mobile step-up through the system browser (T-901 section 2.1).
  const mobileActor = (principal: Principal | null) => {
    if (principal?.audience !== 'mobile' || !principal.pairingId)
      throw new AppError('unauthenticated', 'Authentication required');
    return { userId: principal.userId, pairingId: principal.pairingId };
  };
  defineRoute(app, authMobileStepUpStart, {
    handler: (ctx) => startMobileStepUp(s(), mobileActor(ctx.principal), ctx.body.codeChallenge),
  });
  defineRoute(app, authMobileStepUpComplete, {
    handler: async (ctx) => {
      const actor = webActor(ctx.principal);
      const out = await completeMobileStepUp(
        s(),
        { userId: actor.userId, authTime: actor.authTime, stepUp: ctx.principal?.stepUp },
        ctx.body,
        ctx.traceId,
      );
      await endHandoffSession(ctx, actor);
      return out;
    },
  });
  defineRoute(app, authMobileStepUp, {
    handler: (ctx) => exchangeMobileStepUp(s(), mobileActor(ctx.principal), ctx.body, ctx.traceId),
  });

  defineRoute(app, authDevicesList, {
    handler: async (ctx) => ({ items: await s().pairings.list(webActor(ctx.principal).userId) }),
  });
  defineRoute(app, authDevicesRevoke, {
    ownership: (tx, principal, id) => s().pairings.ownsInTx(tx, principal.userId, id),
    handler: async (ctx) => {
      const principal = ctx.principal;
      if (principal?.audience === 'mobile') {
        // T-901 section 8 point 2: a phone may revoke itself without step-up; revoking any other
        // device needs a fresh step-up grant (X-AP-Step-Up), as a step-up route would.
        const self = mobileActor(principal).pairingId === ctx.params.pairingId;
        if (!self) requireStepUp(principal, Math.floor(s().now() / 1000));
      }
      const userId =
        principal?.audience === 'mobile'
          ? mobileActor(principal).userId
          : webActor(principal).userId;
      const ok = await revokeDevice(s(), userId, ctx.params.pairingId, ctx.traceId);
      if (!ok) throw new AppError('not_found', 'Not found');
      return { ok: true as const };
    },
  });
}

export { hmac };
