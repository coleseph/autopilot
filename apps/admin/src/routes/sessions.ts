/** Support console routes: sessions. Split out of app.ts (T-818); behaviour is unchanged. */
import { type FastifyInstance, type FastifyReply, type FastifyRequest } from 'fastify';
import { z } from 'zod';
import { html, raw, type Raw } from '../html.js';
import type { AdminEnv, Ctx } from './env.js';
import { layout } from './views.js';

const sessionsPage = (ctx: Ctx, outcome: Raw | null): string =>
  layout(
    ctx,
    'End sessions',
    html`<h1>End a user's sessions</h1>
      <p class="note">
        Use this when a user reports a stolen device or you suspect misuse. It signs them out
        everywhere and unpairs their browser extensions. It is recorded in their audit log and they
        are told.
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

export function registerSessions(app: FastifyInstance, env: AdminEnv): void {
  app.get('/sessions', (req, reply) => getSessions(env, req, reply));
  app.post('/sessions/revoke', (req, reply) => postSessionsRevoke(env, req, reply));
}

async function getSessions(env: AdminEnv, req: FastifyRequest, reply: FastifyReply) {
  const { send, guard } = env;

  const ctx = await guard(req, reply);
  if (ctx === null) return reply;
  return send(reply, 200, sessionsPage(ctx, null));
}

async function postSessionsRevoke(env: AdminEnv, req: FastifyRequest, reply: FastifyReply) {
  const { deps, send, deny, csrfOk, guard, supportTx } = env;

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
}
