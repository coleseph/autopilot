/** Support console routes: signin. Split out of app.ts (T-818); behaviour is unchanged. */
import { randomBytes } from 'node:crypto';
import { type FastifyInstance, type FastifyReply, type FastifyRequest } from 'fastify';
import { z } from 'zod';
import { html, page } from '../html.js';
import { seal, unseal } from '../seal.js';
import { SESSION_COOKIE, cookieHeader, newSession } from '../session.js';
import { checkSsoIdentity } from '../sso.js';
import { hashEnrolmentCode } from '../enrolment.js';
import type { AdminEnv } from './env.js';
import { WithResponse, cookieOf, same, sha256, withoutCeremony } from './util.js';

const STATE_COOKIE = '__Host-admin_state';

const CallbackQuery = z.object({
  code: z.string().min(1).max(2048),
  state: z.string().min(1).max(256),
});

const OptionsBody = z.object({ code: z.string().min(8).max(64).optional() });

export function registerSignin(app: FastifyInstance, env: AdminEnv): void {
  app.get('/auth/login', (_req, reply) => getAuthLogin(env, _req, reply));
  app.get('/auth/callback', (req, reply) => getAuthCallback(env, req, reply));
  app.post('/auth/logout', (_req, reply) => postAuthLogout(env, _req, reply));
  app.get('/mfa', (req, reply) => getMfa(env, req, reply));
  app.post(
    '/mfa/register/options',
    { config: { rateLimit: { max: 10, timeWindow: '1 minute' } } },
    (req, reply) => postMfaRegisterOptions(env, req, reply),
  );
  app.post(
    '/mfa/register/verify',
    { config: { rateLimit: { max: 10, timeWindow: '1 minute' } } },
    (req, reply) => postMfaRegisterVerify(env, req, reply),
  );
  app.post(
    '/mfa/assert/options',
    { config: { rateLimit: { max: 20, timeWindow: '1 minute' } } },
    (req, reply) => postMfaAssertOptions(env, req, reply),
  );
  app.post(
    '/mfa/assert/verify',
    { config: { rateLimit: { max: 10, timeWindow: '1 minute' } } },
    (req, reply) => postMfaAssertVerify(env, req, reply),
  );
}

function getAuthLogin(env: AdminEnv, _req: FastifyRequest, reply: FastifyReply) {
  const { deps, now, stateKey } = env;

  const state = randomBytes(24).toString('base64url');
  reply.header('set-cookie', cookieHeader(STATE_COOKIE, seal(stateKey, { state, at: now() }), 600));
  return reply.redirect(deps.sso.authorizationUrl(state), 303);
}

async function getAuthCallback(env: AdminEnv, req: FastifyRequest, reply: FastifyReply) {
  const { deps, now, stateKey, staffTx, deny, refresh } = env;

  const q = CallbackQuery.safeParse(req.query);
  const stored = unseal(stateKey, cookieOf(req, STATE_COOKIE) ?? '') as {
    state?: string;
    at?: number;
  } | null;
  reply.header('set-cookie', cookieHeader(STATE_COOKIE, '', 0));
  if (
    !q.success ||
    !stored?.state ||
    !same(stored.state, q.data.state) ||
    now() - (stored.at ?? 0) > 600_000
  ) {
    return deny(reply);
  }
  let identity;
  try {
    identity = await deps.sso.exchange(q.data.code);
  } catch {
    return deny(reply, 502);
  }
  const hashed = sha256(identity.authSubject).slice(0, 12);
  const refusal = checkSsoIdentity(identity, deps.ssoPolicy);
  if (refusal !== null) {
    await staffTx((tx) =>
      tx.record(null, 'staff.sign_in_failed', `reason=${refusal} subject=${hashed}`),
    );
    return deny(reply);
  }
  const staff = await staffTx((tx) => tx.lookup(identity.authSubject));
  if (staff === null) {
    await staffTx((tx) =>
      tx.record(null, 'staff.sign_in_failed', `reason=unknown_staff subject=${hashed}`),
    );
    return deny(reply);
  }
  refresh(
    reply,
    newSession(
      'sso',
      {
        staffId: staff.staffId,
        authSubject: identity.authSubject,
        epoch: staff.sessionEpoch,
        verifiedEmail: identity.email,
      },
      now(),
    ),
  );
  return reply.redirect('/mfa', 303);
}

function postAuthLogout(env: AdminEnv, _req: FastifyRequest, reply: FastifyReply) {
  reply.header('set-cookie', cookieHeader(SESSION_COOKIE, '', 0));
  return reply.redirect('/auth/login', 303);
}

async function getMfa(env: AdminEnv, req: FastifyRequest, reply: FastifyReply) {
  const { send, refresh, context } = env;

  const ctx = await context(req, 'sso');
  if (ctx === null) return reply.redirect('/auth/login', 303);
  refresh(reply, ctx.session);
  const enrolled = ctx.staff.keyCount > 0;
  const body = html`<h1>Security key</h1>
    <meta name="csrf" content="${ctx.session.csrf}" />
    <p id="status" class="note"></p>
    ${
      enrolled
        ? html`<p>Use the security key registered to your account.</p>
            <button id="assert" type="button">Use security key</button>`
        : html`<p>
              You have no security key yet. An admin gives you a one-time code; enter it, then touch
              a company-issued key.
            </p>
            <label>One-time code <input id="code" autocomplete="off" maxlength="40" /></label>
            <button id="register" type="button">Register security key</button>`
    }`;
  return send(reply, 200, page('Security key', body, '/static/admin.js'));
}

async function postMfaRegisterOptions(env: AdminEnv, req: FastifyRequest, reply: FastifyReply) {
  const { deps, staffTx, refresh, context, csrfOk, jsonErr } = env;

  const ctx = await context(req, 'sso');
  if (ctx === null || ctx.session.stage !== 'sso' || !csrfOk(req, ctx.session))
    return jsonErr(reply, 401);
  const body = OptionsBody.safeParse(req.body);
  if (!body.success || body.data.code === undefined) return jsonErr(reply, 400);
  const keys = await staffTx((tx) => tx.keys(ctx.staff.staffId));
  const { options, challenge } = await deps.webauthn.registrationOptions(
    { staffId: ctx.staff.staffId, email: ctx.staff.email },
    keys,
  );
  refresh(reply, { ...ctx.session, challenge, enrolHash: hashEnrolmentCode(body.data.code) });
  return { options };
}

async function postMfaRegisterVerify(env: AdminEnv, req: FastifyRequest, reply: FastifyReply) {
  const { deps, now, staffTx, refresh, context, csrfOk, jsonErr } = env;

  const ctx = await context(req, 'sso');
  if (ctx === null || ctx.session.stage !== 'sso' || !csrfOk(req, ctx.session))
    return jsonErr(reply, 401);
  const body = WithResponse.safeParse(req.body);
  const { challenge, enrolHash } = ctx.session;
  // The challenge is single use: it is cleared in the cookie whatever happens next.
  refresh(reply, withoutCeremony(ctx.session));
  if (!body.success || challenge === undefined || enrolHash === undefined)
    return jsonErr(reply, 400);
  const result = await deps.webauthn.verifyRegistration(body.data.response, challenge);
  if (!result.ok) {
    await staffTx((tx) =>
      tx.record(ctx.staff.staffId, 'staff.sign_in_failed', `reason=register_${result.reason}`),
    );
    return jsonErr(reply, 403);
  }
  try {
    await staffTx((tx) =>
      tx.registerKey({ staffId: ctx.staff.staffId, codeHash: enrolHash, ...result.key }),
    );
  } catch {
    await staffTx((tx) =>
      tx.record(ctx.staff.staffId, 'staff.sign_in_failed', 'reason=bad_enrolment_code'),
    );
    return jsonErr(reply, 403);
  }
  await staffTx((tx) => tx.record(ctx.staff.staffId, 'staff.sign_in', 'method=enrol'));
  refresh(
    reply,
    newSession(
      'full',
      {
        staffId: ctx.staff.staffId,
        authSubject: ctx.session.authSubject,
        epoch: ctx.staff.sessionEpoch,
        verifiedEmail: ctx.session.verifiedEmail,
      },
      now(),
    ),
  );
  return { ok: true };
}

async function postMfaAssertOptions(env: AdminEnv, req: FastifyRequest, reply: FastifyReply) {
  const { deps, staffTx, refresh, context, csrfOk, jsonErr } = env;

  const ctx = await context(req, 'sso');
  if (ctx === null || ctx.session.stage !== 'sso' || !csrfOk(req, ctx.session))
    return jsonErr(reply, 401);
  const keys = await staffTx((tx) => tx.keys(ctx.staff.staffId));
  if (keys.length === 0) return jsonErr(reply, 409);
  const { options, challenge } = await deps.webauthn.authenticationOptions(keys);
  refresh(reply, { ...ctx.session, challenge });
  return { options };
}

async function postMfaAssertVerify(env: AdminEnv, req: FastifyRequest, reply: FastifyReply) {
  const { deps, now, staffTx, refresh, context, csrfOk, jsonErr } = env;

  const ctx = await context(req, 'sso');
  if (ctx === null || ctx.session.stage !== 'sso' || !csrfOk(req, ctx.session))
    return jsonErr(reply, 401);
  const body = WithResponse.safeParse(req.body);
  const challenge = ctx.session.challenge;
  refresh(reply, withoutCeremony(ctx.session));
  if (!body.success || challenge === undefined) return jsonErr(reply, 400);
  const keys = await staffTx((tx) => tx.keys(ctx.staff.staffId));
  const result = await deps.webauthn.verifyAuthentication(body.data.response, challenge, keys);
  if (!result.ok) {
    await staffTx((tx) => tx.record(ctx.staff.staffId, 'staff.sign_in_failed', 'reason=assertion'));
    return jsonErr(reply, 403);
  }
  const advanced = await staffTx((tx) => tx.advanceCounter(result.credentialId, result.newCounter));
  if (!advanced) return jsonErr(reply, 403); // the key was retired as possibly cloned (audited by the database)
  await staffTx((tx) => tx.record(ctx.staff.staffId, 'staff.sign_in', 'method=key'));
  refresh(
    reply,
    newSession(
      'full',
      {
        staffId: ctx.staff.staffId,
        authSubject: ctx.session.authSubject,
        epoch: ctx.staff.sessionEpoch,
        verifiedEmail: ctx.session.verifiedEmail,
      },
      now(),
    ),
  );
  return { ok: true };
}
