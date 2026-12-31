/**
 * What every console route needs: the dependencies, the sealing keys, the staff lookup, the CSRF
 * check and the response helpers. `createEnv` builds it once per app, so the route modules hold
 * no state of their own. Split out of app.ts (T-818); behaviour is unchanged.
 */
import type { StaffRole } from '@autopilot/contracts';
import {
  withStaffTx,
  withSupportTx,
  type StaffIdentity,
  type StaffTx,
  type SupportDatabase,
} from '@autopilot/db/support';
import { currentOrigin } from '@autopilot/observability';
import type { FastifyReply, FastifyRequest } from 'fastify';
import type { BreakglassBroker } from '../breakglass.js';
import { html, page } from '../html.js';
import type { ProviderSessions } from '../provider-sessions.js';
import { sealKey } from '../seal.js';
import {
  SESSION_COOKIE,
  cookieHeader,
  readSession,
  sealSession,
  type AdminSession,
} from '../session.js';
import type { SsoPolicy, StaffSso } from '../sso.js';
import type { WebAuthn } from '../webauthn.js';
import { cookieOf, same } from './util.js';

export interface AdminDeps {
  readonly db: SupportDatabase;
  readonly sso: StaffSso;
  readonly ssoPolicy: SsoPolicy;
  readonly webauthn: WebAuthn;
  readonly providerSessions: ProviderSessions;
  /** Absent in environments with no break-glass broker: the pages then answer 404. */
  readonly breakglass?: BreakglassBroker;
  readonly sessionSecret: string;
  /** T-991: who may make sign-up codes, and the key they are hashed with. Absent: nobody can. */
  readonly invites?: { readonly staffEmail?: string; readonly key?: Uint8Array };
  readonly now?: () => number;
  readonly trustProxyHops?: number;
}

export interface Ctx {
  readonly session: AdminSession;
  readonly staff: StaffIdentity;
}

export interface AdminEnv {
  readonly deps: AdminDeps;
  readonly now: () => number;
  readonly sessionKey: ReturnType<typeof sealKey>;
  readonly stateKey: ReturnType<typeof sealKey>;
  readonly staffTx: <T>(fn: (tx: StaffTx) => Promise<T>) => Promise<T>;
  readonly send: (reply: FastifyReply, status: number, body: string) => FastifyReply;
  readonly deny: (reply: FastifyReply, status?: number) => FastifyReply;
  readonly refresh: (reply: FastifyReply, s: AdminSession) => FastifyReply;
  /** The session, with a fresh staff lookup. Null means "not signed in" (the caller redirects or refuses). */
  readonly context: (req: FastifyRequest, stage: 'sso' | 'full') => Promise<Ctx | null>;
  readonly csrfOk: (req: FastifyRequest, s: AdminSession) => boolean;
  readonly guard: (
    req: FastifyRequest,
    reply: FastifyReply,
    role?: StaffRole,
  ) => Promise<Ctx | null>;
  readonly supportTx: <T>(ctx: Ctx, fn: Parameters<typeof withSupportTx<T>>[2]) => Promise<T>;
  readonly jsonErr: (reply: FastifyReply, status: number) => FastifyReply;
}

const jsonErr = (reply: FastifyReply, status: number) =>
  reply.code(status).send({ error: 'refused' });

/** The response helpers: an HTML reply, a refusal page, and the refreshed session cookie. */
function responders(sessionKey: ReturnType<typeof sealKey>, now: () => number) {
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
  return { send, deny, refresh };
}

/** A support transaction as the signed-in staff member (so the audit trail names them). */
const supportTxOf =
  (deps: AdminDeps): AdminEnv['supportTx'] =>
  (ctx, fn) =>
    withSupportTx(deps.db, { staffId: ctx.staff.staffId, traceId: currentOrigin().traceId }, fn);

export function createEnv(deps: AdminDeps): AdminEnv {
  const now = deps.now ?? Date.now;
  const sessionKey = sealKey(deps.sessionSecret, 'session');
  const stateKey = sealKey(deps.sessionSecret, 'state');
  const staffTx = <T>(fn: (tx: StaffTx) => Promise<T>) =>
    withStaffTx(deps.db, { traceId: currentOrigin().traceId }, fn);

  const { send, deny, refresh } = responders(sessionKey, now);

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

  return {
    deps,
    now,
    sessionKey,
    stateKey,
    staffTx,
    send,
    deny,
    refresh,
    context,
    csrfOk,
    guard,
    supportTx: supportTxOf(deps),
    jsonErr,
  };
}
