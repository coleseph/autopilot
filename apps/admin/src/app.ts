/**
 * The support console web app (docs/design/T-512.md sections 2 and 5). Sign-in is two steps: the
 * company identity provider (SSO), then a hardware security key checked here. Until both pass the
 * session has no data access. Every request looks the staff member up again, so disabling someone
 * takes effect at once. The app holds only the `autopilot_support` login.
 */
import { createHash, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import { readFileSync } from 'node:fs';
import formbody from '@fastify/formbody';
import rateLimit from '@fastify/rate-limit';
import {
  STAFF_ROLES,
  SUPPORT_SCOPES,
  type StaffRole,
  type SupportScope,
} from '@autopilot/contracts';
import {
  withStaffTx,
  withSupportTx,
  type StaffIdentity,
  type StaffTx,
  type SupportDatabase,
} from '@autopilot/db/support';
import {
  currentOrigin,
  newTraceId,
  startRequestTrace,
  type RequestTrace,
} from '@autopilot/observability';
import Fastify, { type FastifyInstance, type FastifyReply, type FastifyRequest } from 'fastify';
import { z } from 'zod';
import {
  APPROVAL_WINDOW_MS,
  BreakglassRequestInput,
  approvalRefusal,
  issueRefusal,
  requestAuditDetail,
  type BreakglassBroker,
  type BreakglassRecord,
} from './breakglass.js';
import { html, page, raw, type Raw } from './html.js';
import type { ProviderSessions } from './provider-sessions.js';
import { seal, sealKey, unseal } from './seal.js';
import {
  SESSION_COOKIE,
  cookieHeader,
  newSession,
  readSession,
  sealSession,
  type AdminSession,
} from './session.js';
import { checkSsoIdentity, type SsoPolicy, type StaffSso } from './sso.js';
import type { WebAuthn } from './webauthn.js';

const STATE_COOKIE = '__Host-admin_state';

export interface AdminDeps {
  readonly db: SupportDatabase;
  readonly sso: StaffSso;
  readonly ssoPolicy: SsoPolicy;
  readonly webauthn: WebAuthn;
  readonly providerSessions: ProviderSessions;
  /** Absent in environments with no break-glass broker: the pages then answer 404. */
  readonly breakglass?: BreakglassBroker;
  readonly sessionSecret: string;
  readonly now?: () => number;
  readonly trustProxyHops?: number;
}

const PUBLIC = (name: string) => {
  try {
    return readFileSync(new URL(`../public/${name}`, import.meta.url));
  } catch {
    return Buffer.from('');
  }
};

const sha256 = (s: string) => createHash('sha256').update(s).digest('hex');
const same = (a: string, b: string) => {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
};

function cookieOf(req: FastifyRequest, name: string): string | undefined {
  const header = req.headers.cookie;
  if (header === undefined) return undefined;
  for (const part of header.split(';')) {
    const i = part.indexOf('=');
    if (i > 0 && part.slice(0, i).trim() === name) return part.slice(i + 1).trim();
  }
  return undefined;
}

/** One-time enrolment codes look like ABCD-EFGH-IJKL-MNOP (80 bits, no look-alike characters). */
export function newEnrolmentCode(): string {
  const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  const bytes = randomBytes(16);
  const chars = Array.from(bytes, (b) => alphabet[b % alphabet.length]).join('');
  return (chars.match(/.{4}/g) ?? []).join('-');
}
export const hashEnrolmentCode = (code: string) =>
  sha256(code.trim().toUpperCase().replaceAll(/[\s-]/g, ''));
/** The code is hashed without dashes, so the same value works however it is typed. */
export const enrolmentCodeHash = hashEnrolmentCode;

/** The session without any pending WebAuthn challenge or enrolment hash (they are single use). */
function withoutCeremony(s: AdminSession): AdminSession {
  const copy = { ...s };
  delete copy.challenge;
  delete copy.challengeFor;
  delete copy.enrolHash;
  return copy;
}

interface Ctx {
  readonly session: AdminSession;
  readonly staff: StaffIdentity;
}

export async function buildAdminApp(deps: AdminDeps): Promise<FastifyInstance> {
  const now = deps.now ?? Date.now;
  const sessionKey = sealKey(deps.sessionSecret, 'session');
  const stateKey = sealKey(deps.sessionSecret, 'state');
  const app = Fastify({
    trustProxy: (_addr: string, hop: number) => hop < (deps.trustProxyHops ?? 0),
    bodyLimit: 64 * 1024,
    logger: false,
  });
  await app.register(formbody);
  await app.register(rateLimit, { max: 120, timeWindow: '1 minute' });
  const staffTx = <T>(fn: (tx: StaffTx) => Promise<T>) =>
    withStaffTx(deps.db, { traceId: currentOrigin().traceId }, fn);

  // T-805: every admin request runs inside its own span, so a staff audit row always has a real
  // trace id (the admin has no inbound trace to adopt).
  const traces = new WeakMap<object, RequestTrace>();
  app.addHook('onRequest', (req, _reply, done) => {
    const t = startRequestTrace({
      traceId: newTraceId(),
      name: 'admin request',
    });
    traces.set(req.raw, t);
    t.enter(done);
  });
  app.addHook('onResponse', (req, reply, done) => {
    traces.get(req.raw)?.end(reply.statusCode >= 500);
    done();
  });
  app.addHook('onRequestAbort', (req, done) => {
    traces.get(req.raw)?.end(true);
    done();
  });

  app.addHook('onSend', (_req, reply, payload, done) => {
    reply.header('cache-control', 'no-store');
    reply.header('x-content-type-options', 'nosniff');
    reply.header('referrer-policy', 'no-referrer');
    reply.header('x-frame-options', 'DENY');
    reply.header('strict-transport-security', 'max-age=63072000; includeSubDomains');
    reply.header(
      'content-security-policy',
      "default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'",
    );
    done(null, payload);
  });

  const send = (reply: FastifyReply, status: number, body: string) =>
    reply.code(status).type('text/html; charset=utf-8').send(body);
  const deny = (reply: FastifyReply, status = 403) =>
    send(
      reply,
      status,
      page(
        'Not allowed',
        html`<h1>Not allowed</h1>
          <p><a href="/auth/login">Sign in</a></p>`,
      ),
    );
  const refresh = (reply: FastifyReply, s: AdminSession) =>
    reply.header(
      'set-cookie',
      cookieHeader(SESSION_COOKIE, sealSession(sessionKey, { ...s, lastSeen: now() }), 8 * 3600),
    );

  /** The session, with a fresh staff lookup. Null means "not signed in" (the caller redirects or refuses). */
  async function context(req: FastifyRequest, stage: 'sso' | 'full'): Promise<Ctx | null> {
    const session = readSession(sessionKey, cookieOf(req, SESSION_COOKIE), now());
    if (session === null) return null;
    if (stage === 'full' && session.stage !== 'full') return null;
    const staff = await staffTx((tx) => tx.lookup(session.authSubject));
    // A bumped epoch ends every session issued before it ("sign out everywhere", a retired cloned key).
    if (staff === null || staff.staffId !== session.staffId || staff.sessionEpoch !== session.epoch)
      return null;
    return { session, staff };
  }

  function csrfOk(req: FastifyRequest, s: AdminSession): boolean {
    const header = req.headers['x-csrf-token'];
    const body = (req.body as { _csrf?: unknown } | undefined)?._csrf;
    const given = typeof header === 'string' ? header : typeof body === 'string' ? body : '';
    return given !== '' && same(given, s.csrf);
  }

  const staticFiles: Record<string, [Buffer, string]> = {
    '/static/admin.js': [PUBLIC('admin.js'), 'text/javascript; charset=utf-8'],
    '/static/admin.css': [PUBLIC('admin.css'), 'text/css; charset=utf-8'],
  };
  for (const [path, [body, type]] of Object.entries(staticFiles)) {
    app.get(path, (_req, reply) => reply.type(type).send(body));
  }
  app.get('/healthz', () => ({ ok: true }));

  // ---- sign-in: SSO ----
  app.get('/auth/login', (_req, reply) => {
    const state = randomBytes(24).toString('base64url');
    reply.header(
      'set-cookie',
      cookieHeader(STATE_COOKIE, seal(stateKey, { state, at: now() }), 600),
    );
    return reply.redirect(deps.sso.authorizationUrl(state), 303);
  });

  const CallbackQuery = z.object({
    code: z.string().min(1).max(2048),
    state: z.string().min(1).max(256),
  });
  app.get('/auth/callback', async (req, reply) => {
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
        { staffId: staff.staffId, authSubject: identity.authSubject, epoch: staff.sessionEpoch },
        now(),
      ),
    );
    return reply.redirect('/mfa', 303);
  });

  app.post('/auth/logout', (_req, reply) => {
    reply.header('set-cookie', cookieHeader(SESSION_COOKIE, '', 0));
    return reply.redirect('/auth/login', 303);
  });

  // ---- sign-in: hardware key ----
  app.get('/mfa', async (req, reply) => {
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
                You have no security key yet. An admin gives you a one-time code; enter it, then
                touch a company-issued key.
              </p>
              <label>One-time code <input id="code" autocomplete="off" maxlength="40" /></label>
              <button id="register" type="button">Register security key</button>`
      }`;
    return send(reply, 200, page('Security key', body, '/static/admin.js'));
  });

  const jsonErr = (reply: FastifyReply, status: number) =>
    reply.code(status).send({ error: 'refused' });
  const OptionsBody = z.object({ code: z.string().min(8).max(64).optional() });
  const WithResponse = z.object({ response: z.record(z.string(), z.unknown()) });

  app.post(
    '/mfa/register/options',
    { config: { rateLimit: { max: 10, timeWindow: '1 minute' } } },
    async (req, reply) => {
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
    },
  );

  app.post(
    '/mfa/register/verify',
    { config: { rateLimit: { max: 10, timeWindow: '1 minute' } } },
    async (req, reply) => {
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
          },
          now(),
        ),
      );
      return { ok: true };
    },
  );

  app.post(
    '/mfa/assert/options',
    { config: { rateLimit: { max: 20, timeWindow: '1 minute' } } },
    async (req, reply) => {
      const ctx = await context(req, 'sso');
      if (ctx === null || ctx.session.stage !== 'sso' || !csrfOk(req, ctx.session))
        return jsonErr(reply, 401);
      const keys = await staffTx((tx) => tx.keys(ctx.staff.staffId));
      if (keys.length === 0) return jsonErr(reply, 409);
      const { options, challenge } = await deps.webauthn.authenticationOptions(keys);
      refresh(reply, { ...ctx.session, challenge });
      return { options };
    },
  );

  app.post(
    '/mfa/assert/verify',
    { config: { rateLimit: { max: 10, timeWindow: '1 minute' } } },
    async (req, reply) => {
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
        await staffTx((tx) =>
          tx.record(ctx.staff.staffId, 'staff.sign_in_failed', 'reason=assertion'),
        );
        return jsonErr(reply, 403);
      }
      const advanced = await staffTx((tx) =>
        tx.advanceCounter(result.credentialId, result.newCounter),
      );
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
          },
          now(),
        ),
      );
      return { ok: true };
    },
  );

  // ---- signed in ----
  const layout = (ctx: Ctx, title: string, body: Raw, script?: string): string =>
    page(
      title,
      html`<p class="note">${ctx.staff.email} · ${ctx.staff.role}
        <form method="post" action="/auth/logout" class="inline"><input type="hidden" name="_csrf" value="${ctx.session.csrf}"><button>Sign out</button></form></p>
        ${body}`,
      script,
    );

  const guard = async (
    req: FastifyRequest,
    reply: FastifyReply,
    role?: StaffRole,
  ): Promise<Ctx | null> => {
    const ctx = await context(req, 'full');
    if (ctx === null) {
      await deny(reply, 401);
      return null;
    }
    if (role !== undefined && ctx.staff.role !== role) {
      await deny(reply, 403);
      return null;
    }
    refresh(reply, ctx.session);
    return ctx;
  };

  app.get('/', async (req, reply) => {
    const ctx = await context(req, 'full');
    if (ctx === null) return reply.redirect('/auth/login', 303);
    refresh(reply, ctx.session);
    return send(
      reply,
      200,
      layout(
        ctx,
        'Support console',
        html`<h1>Support console</h1>
          <ul>
            <li><a href="/grants">Access grants</a></li>
            <li><a href="/sessions">End a user's sessions</a></li>
            <li><a href="/billing">Allow a blocked card</a></li>
            ${deps.breakglass === undefined ? raw('') : html`<li><a href="/breakglass">Break-glass access</a></li>`}
            ${ctx.staff.role === 'admin' ? html`<li><a href="/staff">Staff</a></li>` : raw('')}
            ${ctx.staff.role === 'admin' ? html`<li><a href="/outbox">Dead background tasks</a></li>` : raw('')}
          </ul>
          <form method="post" action="/signout-all">
            <input type="hidden" name="_csrf" value="${ctx.session.csrf}" />
            <button>Sign out of every session</button>
          </form>`,
      ),
    );
  });

  // ---- support: consented access grants and scoped views ----
  const supportTx = <T>(ctx: Ctx, fn: Parameters<typeof withSupportTx<T>>[2]) =>
    withSupportTx(deps.db, { staffId: ctx.staff.staffId, traceId: currentOrigin().traceId }, fn);

  const cell = (v: unknown): string => {
    if (v === null || v === undefined) return '';
    if (v instanceof Date) return v.toISOString();
    if (typeof v === 'string') return v;
    if (typeof v === 'number' || typeof v === 'boolean' || typeof v === 'bigint') return String(v);
    return JSON.stringify(v);
  };

  app.get('/grants', async (req, reply) => {
    const ctx = await guard(req, reply);
    if (ctx === null) return reply;
    const grants = await supportTx(ctx, (tx) => tx.listGrants());
    const rows = grants.map(
      (g) =>
        html`<tr>
          <td><a href="/grants/${g.grantId}">${g.userId}</a></td>
          <td>${g.scopes.join(', ')}</td>
          <td>${g.expiresAt.toISOString()}</td>
          <td>${g.ticketRef ?? ''}</td>
        </tr>`,
    );
    return send(
      reply,
      200,
      layout(
        ctx,
        'Access grants',
        html`<h1>Access grants</h1>
          <p class="note">
            Users have agreed to this access. Opening a grant is recorded in their audit log.
          </p>
          <table>
            <thead>
              <tr>
                <th>User</th>
                <th>Scopes</th>
                <th>Expires</th>
                <th>Ticket</th>
              </tr>
            </thead>
            <tbody>
              ${rows}
            </tbody>
          </table>`,
      ),
    );
  });

  const GrantParam = z.object({ grantId: z.uuid() });
  app.get('/grants/:grantId', async (req, reply) => {
    const ctx = await guard(req, reply);
    if (ctx === null) return reply;
    const p = GrantParam.safeParse(req.params);
    if (!p.success) return deny(reply, 400);
    let result: {
      userId: string;
      views: { scope: SupportScope; rows: Record<string, unknown>[] }[];
    };
    try {
      result = await supportTx(ctx, async (tx) => {
        const grant = (await tx.listGrants()).find((g) => g.grantId === p.data.grantId);
        if (grant === undefined) throw new Error('grant not available');
        const views: { scope: SupportScope; rows: Record<string, unknown>[] }[] = [];
        for (const scope of SUPPORT_SCOPES) {
          if (!grant.scopes.includes(scope)) continue;
          views.push({ scope, rows: await tx.read(scope, grant.userId, grant.grantId) });
        }
        return { userId: grant.userId, views };
      });
    } catch {
      // Unknown, expired, revoked or other staff's grant: one answer, no detail.
      return deny(reply, 404);
    }
    const tables = result.views.map((v) => {
      const cols = Object.keys(v.rows[0] ?? {});
      return html`<h2>${v.scope}</h2>
        ${
          v.rows.length === 0
            ? html`<p class="note">No rows.</p>`
            : html`<table>
                <thead>
                  <tr>
                    ${cols.map((c) => html`<th>${c}</th>`)}
                  </tr>
                </thead>
                <tbody>
                  ${v.rows.map(
                    (r) =>
                      html`<tr>
                        ${cols.map((c) => html`<td>${cell(r[c])}</td>`)}
                      </tr>`,
                  )}
                </tbody>
              </table>`
        }`;
    });
    return send(
      reply,
      200,
      layout(
        ctx,
        'Grant',
        html`<h1>User ${result.userId}</h1>
          ${tables}
          <p><a href="/grants">Back to grants</a></p>`,
      ),
    );
  });

  // ---- support: end a user's sessions (needs no grant, V7.4.5) ----
  app.get('/sessions', async (req, reply) => {
    const ctx = await guard(req, reply);
    if (ctx === null) return reply;
    return send(reply, 200, sessionsPage(ctx, null));
  });

  const sessionsPage = (ctx: Ctx, outcome: Raw | null): string =>
    layout(
      ctx,
      'End sessions',
      html`<h1>End a user's sessions</h1>
        <p class="note">
          Use this when a user reports a stolen device or you suspect misuse. It signs them out
          everywhere and unpairs their browser extensions. It is recorded in their audit log and
          they are told.
        </p>
        ${outcome ?? raw('')}
        <form method="post" action="/sessions/revoke">
          <input type="hidden" name="_csrf" value="${ctx.session.csrf}" />
          <label>User id <input name="userId" required pattern="[0-9a-fA-F-]{36}" /></label>
          <label
            >Reason
            <select name="reason">
              <option value="user_request">User asked</option>
              <option value="suspected_compromise">Suspected compromise</option>
              <option value="abuse">Abuse</option>
            </select></label
          >
          <button>End sessions</button>
        </form>`,
    );

  const RevokeBody = z.object({
    userId: z.uuid(),
    reason: z.enum(['user_request', 'suspected_compromise', 'abuse']),
    _csrf: z.string(),
  });
  app.post('/sessions/revoke', async (req, reply) => {
    const ctx = await guard(req, reply);
    if (ctx === null) return reply;
    const body = RevokeBody.safeParse(req.body);
    if (!csrfOk(req, ctx.session) || !body.success) return deny(reply, 400);
    let target: { revoked: number; providerUserId: string | null };
    try {
      target = await supportTx(ctx, (tx) =>
        tx.revokeSessionsWithTarget(body.data.userId, body.data.reason),
      );
    } catch {
      return deny(reply, 404);
    }
    if (target.providerUserId === null) return deny(reply, 404);
    let providerCount: number;
    try {
      providerCount = await deps.providerSessions.revokeAll(target.providerUserId);
    } catch {
      // The audit row and the extension unpairing are already committed; running this again is safe.
      return send(
        reply,
        502,
        sessionsPage(
          ctx,
          html`<p class="error">
            Browser extensions were unpaired, but the sign-in provider did not answer. Try again.
          </p>`,
        ),
      );
    }
    return send(
      reply,
      200,
      sessionsPage(
        ctx,
        html`<p class="ok">
          Done. ${providerCount} sign-in session(s) ended and ${target.revoked} extension pairing(s)
          revoked.
        </p>`,
      ),
    );
  });

  // ---- support: lift a duplicate-card block (T-508, needs the user's account grant) ----
  app.get('/billing', async (req, reply) => {
    const ctx = await guard(req, reply);
    if (ctx === null) return reply;
    return send(reply, 200, billingPage(ctx, null));
  });

  const billingPage = (ctx: Ctx, outcome: Raw | null): string =>
    layout(
      ctx,
      'Allow a blocked card',
      html`<h1>Allow a card that was blocked as a duplicate</h1>
        <p class="note">
          Use this only after you have confirmed, on the user's ticket, that the card may pay for
          more than one account (for example a shared household card). The user must have given you
          an access grant for their account. The block is lifted and their next subscription on that
          card is allowed. It is recorded in their audit log, which they can see.
        </p>
        ${outcome ?? raw('')}
        <form method="post" action="/billing/allow-card">
          <input type="hidden" name="_csrf" value="${ctx.session.csrf}" />
          <label>User id <input name="userId" required pattern="[0-9a-fA-F-]{36}" /></label>
          <label>Grant id <input name="grantId" required pattern="[0-9a-fA-F-]{36}" /></label>
          <label
            >Ticket <input name="ticketRef" required pattern="[A-Za-z0-9-]{1,40}" maxlength="40"
          /></label>
          <button>Allow the card</button>
        </form>`,
    );

  const AllowCardBody = z.object({
    userId: z.uuid(),
    grantId: z.uuid(),
    ticketRef: z.string().regex(/^[A-Za-z0-9-]{1,40}$/u),
    _csrf: z.string(),
  });
  app.post('/billing/allow-card', async (req, reply) => {
    const ctx = await guard(req, reply);
    if (ctx === null) return reply;
    const body = AllowCardBody.safeParse(req.body);
    if (!csrfOk(req, ctx.session) || !body.success) return deny(reply, 400);
    let unblocked: number;
    try {
      unblocked = await supportTx(ctx, (tx) =>
        tx.allowBillingCard(body.data.userId, body.data.grantId, body.data.ticketRef),
      );
    } catch {
      // No grant, an expired grant or another member's grant: one answer, no detail.
      return deny(reply, 404);
    }
    return send(
      reply,
      200,
      billingPage(
        ctx,
        html`<p class="ok">
          Done. ${unblocked} blocked subscription(s) lifted. The user can subscribe again with the
          same card.
        </p>`,
      ),
    );
  });

  // ---- admin: dead outbox rows, requeue with a ticket (T-711 AC 4) ----
  async function outboxPage(ctx: Ctx, outcome: Raw | null): Promise<string> {
    const dead = await supportTx(ctx, (tx) => tx.listDeadOutbox(100));
    const rows = dead.map(
      (d) =>
        html`<tr>
          <td><code>${d.id}</code></td>
          <td>${d.topic}</td>
          <td>${d.attempts}</td>
          <td>${d.lastErrorCode ?? ''}</td>
          <td>${d.deadSince.toISOString()}</td>
          <td>
            <form method="post" action="/outbox/requeue" class="inline">
              <input type="hidden" name="_csrf" value="${ctx.session.csrf}" />
              <input type="hidden" name="id" value="${d.id}" />
              <input
                name="ticketRef"
                required
                pattern="[A-Za-z0-9-]{1,40}"
                maxlength="40"
                placeholder="Ticket"
              />
              <button>Requeue</button>
            </form>
          </td>
        </tr>`,
    );
    return layout(
      ctx,
      'Dead background tasks',
      html`<h1>Dead background tasks</h1>
        <p class="note">
          These deliveries failed every retry. Fix the cause first, then requeue: the row gets a
          fresh set of retries and runs at once. Each requeue is recorded in the owning user's audit
          log. Payloads and users are not shown here.
        </p>
        ${outcome ?? raw('')}
        ${
          dead.length === 0
            ? html`<p>None.</p>`
            : html`<table>
                <tr>
                  <th>Id</th>
                  <th>Topic</th>
                  <th>Attempts</th>
                  <th>Last error</th>
                  <th>Dead since</th>
                  <th></th>
                </tr>
                ${rows}
              </table>`
        }`,
    );
  }

  app.get('/outbox', async (req, reply) => {
    const ctx = await guard(req, reply, 'admin');
    if (ctx === null) return reply;
    return send(reply, 200, await outboxPage(ctx, null));
  });

  const RequeueBody = z.object({
    id: z.uuid(),
    ticketRef: z.string().regex(/^[A-Za-z0-9-]{1,40}$/u),
    _csrf: z.string(),
  });
  app.post('/outbox/requeue', async (req, reply) => {
    const ctx = await guard(req, reply, 'admin');
    if (ctx === null) return reply;
    const body = RequeueBody.safeParse(req.body);
    if (!csrfOk(req, ctx.session) || !body.success) return deny(reply, 400);
    const requeued = await supportTx(ctx, (tx) =>
      tx.requeueOutbox(body.data.id, body.data.ticketRef),
    );
    if (!requeued) return deny(reply, 404);
    return send(
      reply,
      200,
      await outboxPage(ctx, html`<p class="ok">Requeued. Workers pick it up now.</p>`),
    );
  });

  // ---- break-glass: request, approve with a fresh key assertion, collect (design section 6) ----
  const minutesLeft = (from: number) =>
    Math.max(0, Math.ceil((from + APPROVAL_WINDOW_MS - now()) / 60_000));

  async function breakglassPage(ctx: Ctx, banner?: Raw): Promise<string> {
    const broker = deps.breakglass as BreakglassBroker;
    const records = await broker.list();
    const row = (r: BreakglassRecord) => {
      const mine = r.requesterId === ctx.staff.staffId;
      let action: Raw = raw('');
      if (
        r.status === 'pending' &&
        !mine &&
        ctx.staff.role === 'admin' &&
        minutesLeft(r.createdAt) > 0
      ) {
        action = html`<button type="button" class="approve-bg" data-id="${r.id}">
          Approve with security key
        </button>`;
      } else if (
        r.status === 'approved' &&
        mine &&
        r.approvedAt !== undefined &&
        minutesLeft(r.approvedAt) > 0
      ) {
        action = html`<button type="button" class="issue-bg" data-id="${r.id}">
          Collect access with security key
        </button>`;
      }
      return html`<tr>
        <td>${r.incidentId}</td>
        <td>${r.environment}</td>
        <td>${String(r.durationMinutes)} min</td>
        <td>${r.requesterEmail}</td>
        <td>${r.status}</td>
        <td>${new Date(r.createdAt).toISOString()}</td>
        <td>${action}</td>
      </tr>`;
    };
    return layout(
      ctx,
      'Break-glass access',
      html`<h1>Break-glass access</h1>
        <meta name="csrf" content="${ctx.session.csrf}" />
        ${banner ?? raw('')}
        <p id="status" class="note"></p>
        <pre id="creds" hidden></pre>
        <p class="note">
          Read-only database access for an incident. A different admin must approve within 15
          minutes, using their security key. Every step is audited and the people whose data is read
          are told afterwards.
        </p>
        <form method="post" action="/breakglass/request">
          <input type="hidden" name="_csrf" value="${ctx.session.csrf}" />
          <label>Incident id <input name="incidentId" required maxlength="64" /></label>
          <label
            >Reason
            <textarea name="reason" required minlength="10" maxlength="1000" rows="3"></textarea>
          </label>
          <label
            >Environment
            <select name="environment">
              <option>staging</option>
              <option>prod</option>
            </select>
          </label>
          <label
            >Minutes (15 to 60)
            <input name="durationMinutes" type="number" min="15" max="60" value="60" required
          /></label>
          <button>Request access</button>
        </form>
        <h2>Requests</h2>
        <table>
          <thead>
            <tr>
              <th>Incident</th>
              <th>Env</th>
              <th>Length</th>
              <th>Requested by</th>
              <th>Status</th>
              <th>Requested at</th>
              <th></th>
            </tr>
          </thead>
          <tbody>
            ${records.map(row)}
          </tbody>
        </table>`,
      '/static/admin.js',
    );
  }
  const bgPage = async (ctx: Ctx, reply: FastifyReply, status: number, banner?: Raw) =>
    send(reply, status, await breakglassPage(ctx, banner));

  app.get('/breakglass', async (req, reply) => {
    if (deps.breakglass === undefined) return deny(reply, 404);
    const ctx = await guard(req, reply);
    if (ctx === null) return reply;
    return bgPage(ctx, reply, 200);
  });

  app.post('/breakglass/request', async (req, reply) => {
    if (deps.breakglass === undefined) return deny(reply, 404);
    const ctx = await guard(req, reply);
    if (ctx === null) return reply;
    if (!csrfOk(req, ctx.session)) return deny(reply, 400);
    const body = BreakglassRequestInput.safeParse(req.body);
    if (!body.success) {
      return bgPage(
        ctx,
        reply,
        400,
        html`<p class="error">
          Check the incident id, reason (at least 10 characters), environment and length (15 to 60
          minutes).
        </p>`,
      );
    }
    const id = randomUUID();
    const input = body.data;
    const rec: BreakglassRecord = {
      id,
      incidentId: input.incidentId,
      environment: input.environment,
      durationMinutes: input.durationMinutes,
      requesterId: ctx.staff.staffId,
      requesterEmail: ctx.staff.email,
      status: 'pending',
      createdAt: now(),
    };
    // The audit row comes first: no request exists that was not recorded.
    try {
      await staffTx((tx) =>
        tx.recordBreakglass(
          ctx.staff.staffId,
          'breakglass.request',
          requestAuditDetail(rec, input.reason),
        ),
      );
    } catch {
      return deny(reply, 403);
    }
    await deps.breakglass.create(rec);
    return bgPage(
      ctx,
      reply,
      200,
      html`<p class="ok">Requested. Ask another admin to approve it within 15 minutes.</p>`,
    );
  });

  const BgId = z.object({ id: z.uuid() });

  app.post('/breakglass/:id/approve/options', async (req, reply) => {
    if (deps.breakglass === undefined) return jsonErr(reply, 404);
    const ctx = await context(req, 'full');
    const params = BgId.safeParse(req.params);
    if (ctx === null || ctx.staff.role !== 'admin' || !csrfOk(req, ctx.session) || !params.success)
      return jsonErr(reply, 401);
    const rec = await deps.breakglass.get(params.data.id);
    if (rec === null) return jsonErr(reply, 404);
    if (approvalRefusal(rec, ctx.staff.staffId, now()) !== null) return jsonErr(reply, 409);
    const keys = await staffTx((tx) => tx.keys(ctx.staff.staffId));
    if (keys.length === 0) return jsonErr(reply, 409);
    const { options, challenge } = await deps.webauthn.authenticationOptions(keys);
    refresh(reply, { ...ctx.session, challenge, challengeFor: `approve:${rec.id}` });
    return { options };
  });

  app.post(
    '/breakglass/:id/approve/verify',
    { config: { rateLimit: { max: 10, timeWindow: '1 minute' } } },
    async (req, reply) => {
      if (deps.breakglass === undefined) return jsonErr(reply, 404);
      const ctx = await context(req, 'full');
      const params = BgId.safeParse(req.params);
      const body = WithResponse.safeParse(req.body);
      if (
        ctx === null ||
        ctx.staff.role !== 'admin' ||
        !csrfOk(req, ctx.session) ||
        !params.success
      )
        return jsonErr(reply, 401);
      const { challenge, challengeFor } = ctx.session;
      // The challenge is single use and belongs to one request: it is cleared whatever happens next.
      refresh(reply, withoutCeremony(ctx.session));
      if (!body.success || challenge === undefined || challengeFor !== `approve:${params.data.id}`)
        return jsonErr(reply, 400);
      const keys = await staffTx((tx) => tx.keys(ctx.staff.staffId));
      const result = await deps.webauthn.verifyAuthentication(body.data.response, challenge, keys);
      if (!result.ok) {
        await staffTx((tx) =>
          tx.record(ctx.staff.staffId, 'staff.sign_in_failed', 'reason=breakglass_assertion'),
        );
        return jsonErr(reply, 403);
      }
      const advanced = await staffTx((tx) =>
        tx.advanceCounter(result.credentialId, result.newCounter),
      );
      if (!advanced) return jsonErr(reply, 403);
      const rec = await deps.breakglass.get(params.data.id);
      if (rec === null) return jsonErr(reply, 404);
      if (approvalRefusal(rec, ctx.staff.staffId, now()) !== null) return jsonErr(reply, 409);
      try {
        await staffTx((tx) =>
          tx.recordBreakglass(
            ctx.staff.staffId,
            'breakglass.approve',
            `request=${rec.id} incident=${rec.incidentId} requester=${rec.requesterId}`,
          ),
        );
      } catch {
        return jsonErr(reply, 403);
      }
      const done = await deps.breakglass.approve(rec.id, ctx.staff.staffId);
      if (!done.ok) return jsonErr(reply, 409);
      return { ok: true };
    },
  );

  // Collecting live credentials is the most sensitive step, so it needs its own fresh key assertion.
  app.post('/breakglass/:id/issue/options', async (req, reply) => {
    if (deps.breakglass === undefined) return jsonErr(reply, 404);
    const ctx = await context(req, 'full');
    const params = BgId.safeParse(req.params);
    if (ctx === null || !csrfOk(req, ctx.session) || !params.success) return jsonErr(reply, 401);
    const rec = await deps.breakglass.get(params.data.id);
    if (rec === null) return jsonErr(reply, 404);
    if (issueRefusal(rec, ctx.staff.staffId, now()) !== null) return jsonErr(reply, 409);
    const keys = await staffTx((tx) => tx.keys(ctx.staff.staffId));
    if (keys.length === 0) return jsonErr(reply, 409);
    const { options, challenge } = await deps.webauthn.authenticationOptions(keys);
    refresh(reply, { ...ctx.session, challenge, challengeFor: `issue:${rec.id}` });
    return { options };
  });

  app.post(
    '/breakglass/:id/issue/verify',
    { config: { rateLimit: { max: 10, timeWindow: '1 minute' } } },
    async (req, reply) => {
      if (deps.breakglass === undefined) return jsonErr(reply, 404);
      const ctx = await context(req, 'full');
      const params = BgId.safeParse(req.params);
      const body = WithResponse.safeParse(req.body);
      if (ctx === null || !csrfOk(req, ctx.session) || !params.success) return jsonErr(reply, 401);
      const { challenge, challengeFor } = ctx.session;
      // Single use, and bound to collecting this one request: cleared whatever happens next.
      refresh(reply, withoutCeremony(ctx.session));
      if (!body.success || challenge === undefined || challengeFor !== `issue:${params.data.id}`)
        return jsonErr(reply, 400);
      const keys = await staffTx((tx) => tx.keys(ctx.staff.staffId));
      const result = await deps.webauthn.verifyAuthentication(body.data.response, challenge, keys);
      if (!result.ok) {
        await staffTx((tx) =>
          tx.record(ctx.staff.staffId, 'staff.sign_in_failed', 'reason=breakglass_assertion'),
        );
        return jsonErr(reply, 403);
      }
      const advanced = await staffTx((tx) =>
        tx.advanceCounter(result.credentialId, result.newCounter),
      );
      if (!advanced) return jsonErr(reply, 403);
      const rec = await deps.breakglass.get(params.data.id);
      if (rec === null) return jsonErr(reply, 404);
      if (issueRefusal(rec, ctx.staff.staffId, now()) !== null) return jsonErr(reply, 409);
      try {
        await staffTx((tx) =>
          tx.recordBreakglass(
            ctx.staff.staffId,
            'breakglass.issue',
            `request=${rec.id} incident=${rec.incidentId} approver=${rec.approverId ?? ''}`,
          ),
        );
      } catch {
        return jsonErr(reply, 403);
      }
      const out = await deps.breakglass.issue(rec.id, ctx.staff.staffId);
      if (!out.ok) return jsonErr(reply, 409);
      // Shown once, in the page, never stored or logged here (responses are `no-store`).
      return { ok: true, credentials: out.value };
    },
  );

  // ---- staff administration (admins only) ----
  app.get('/staff', async (req, reply) => {
    const ctx = await guard(req, reply, 'admin');
    if (ctx === null) return reply;
    const staff = await staffTx((tx) => tx.listStaff(ctx.staff.staffId));
    const rows = staff.map(
      (s) =>
        html`<tr>
          <td>${s.email}</td>
          <td>${s.role}</td>
          <td>${s.disabledAt === null ? 'active' : 'disabled'}</td>
          <td>${s.keyCount}</td>
          <td>
            ${
              s.disabledAt === null && s.id !== ctx.staff.staffId
                ? html`<form method="post" action="/staff/${s.id}/enrol">
                      <input type="hidden" name="_csrf" value="${ctx.session.csrf}" /><button>
                        New enrolment code
                      </button>
                    </form>
                    <form method="post" action="/staff/${s.id}/signout-all">
                      <input type="hidden" name="_csrf" value="${ctx.session.csrf}" /><button>
                        Sign out everywhere
                      </button>
                    </form>
                    <form method="post" action="/staff/${s.id}/disable">
                      <input type="hidden" name="_csrf" value="${ctx.session.csrf}" /><button>
                        Disable
                      </button>
                    </form>`
                : raw('')
            }
          </td>
        </tr>`,
    );
    return send(
      reply,
      200,
      layout(
        ctx,
        'Staff',
        html`<h1>Staff</h1>
          <table>
            <thead>
              <tr>
                <th>Email</th>
                <th>Role</th>
                <th>Status</th>
                <th>Keys</th>
                <th></th>
              </tr>
            </thead>
            <tbody>
              ${rows}
            </tbody>
          </table>
          <h2>Add staff</h2>
          <form method="post" action="/staff">
            <input type="hidden" name="_csrf" value="${ctx.session.csrf}" />
            <label>Email <input name="email" type="email" required /></label>
            <label>Identity provider subject <input name="authSubject" required /></label>
            <label
              >Role
              <select name="role">
                ${STAFF_ROLES.map((r) => html`<option>${r}</option>`)}
              </select></label
            >
            <button>Add</button>
          </form>`,
      ),
    );
  });

  const CreateBody = z.object({
    email: z.email().max(200),
    authSubject: z.string().min(1).max(200),
    role: z.enum(STAFF_ROLES),
    _csrf: z.string(),
  });
  app.post('/staff', async (req, reply) => {
    const ctx = await guard(req, reply, 'admin');
    if (ctx === null) return reply;
    const body = CreateBody.safeParse(req.body);
    if (!csrfOk(req, ctx.session) || !body.success) return deny(reply, 400);
    if (!body.data.email.toLowerCase().endsWith(`@${deps.ssoPolicy.emailDomain.toLowerCase()}`))
      return deny(reply, 400);
    try {
      await staffTx((tx) => tx.createStaff(ctx.staff.staffId, body.data));
    } catch {
      return deny(reply, 409);
    }
    return reply.redirect('/staff', 303);
  });

  const IdParam = z.object({ id: z.uuid() });
  app.post('/staff/:id/enrol', async (req, reply) => {
    const ctx = await guard(req, reply, 'admin');
    if (ctx === null) return reply;
    const p = IdParam.safeParse(req.params);
    if (!csrfOk(req, ctx.session) || !p.success) return deny(reply, 400);
    const code = newEnrolmentCode();
    try {
      await staffTx((tx) =>
        tx.issueEnrolment(ctx.staff.staffId, p.data.id, enrolmentCodeHash(code), 60),
      );
    } catch {
      return deny(reply, 409);
    }
    // Shown once, here only. It is stored hashed and expires in an hour.
    return send(
      reply,
      200,
      layout(
        ctx,
        'Enrolment code',
        html`<h1>Enrolment code</h1>
          <p>Give this to the staff member in person. It works once and expires in 60 minutes.</p>
          <p><code>${code}</code></p>
          <p><a href="/staff">Back to staff</a></p>`,
      ),
    );
  });

  // Ends every session of the member: the epoch in their cookies no longer matches.
  app.post('/signout-all', async (req, reply) => {
    const ctx = await guard(req, reply);
    if (ctx === null) return reply;
    if (!csrfOk(req, ctx.session)) return deny(reply, 400);
    await staffTx((tx) => tx.signOutAll(ctx.staff.staffId, ctx.staff.staffId));
    reply.header('set-cookie', cookieHeader(SESSION_COOKIE, '', 0));
    return reply.redirect('/auth/login', 303);
  });

  app.post('/staff/:id/signout-all', async (req, reply) => {
    const ctx = await guard(req, reply, 'admin');
    if (ctx === null) return reply;
    const p = IdParam.safeParse(req.params);
    if (!csrfOk(req, ctx.session) || !p.success) return deny(reply, 400);
    try {
      await staffTx((tx) => tx.signOutAll(ctx.staff.staffId, p.data.id));
    } catch {
      return deny(reply, 409);
    }
    // Signing yourself out leaves this cookie stale too; the next request sends you to sign in.
    return reply.redirect('/staff', 303);
  });

  app.post('/staff/:id/disable', async (req, reply) => {
    const ctx = await guard(req, reply, 'admin');
    if (ctx === null) return reply;
    const p = IdParam.safeParse(req.params);
    if (!csrfOk(req, ctx.session) || !p.success) return deny(reply, 400);
    try {
      await staffTx((tx) => tx.disableStaff(ctx.staff.staffId, p.data.id));
    } catch {
      return deny(reply, 409);
    }
    return reply.redirect('/staff', 303);
  });

  return app;
}
