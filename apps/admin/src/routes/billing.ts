/** Support console routes: billing. Split out of app.ts (T-818); behaviour is unchanged. */
import { type FastifyInstance, type FastifyReply, type FastifyRequest } from 'fastify';
import { z } from 'zod';
import { html, raw, type Raw } from '../html.js';
import type { AdminEnv, Ctx } from './env.js';
import { layout } from './views.js';

const billingPage = (ctx: Ctx, outcome: Raw | null): string =>
  layout(
    ctx,
    'Allow a blocked card',
    html`<h1>Allow a card that was blocked as a duplicate</h1>
      <p class="note">
        Use this only after you have confirmed, on the user's ticket, that the card may pay for more
        than one account (for example a shared household card). The user must have given you an
        access grant for their account. The block is lifted and their next subscription on that card
        is allowed. It is recorded in their audit log, which they can see.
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

export function registerBilling(app: FastifyInstance, env: AdminEnv): void {
  app.get('/billing', (req, reply) => getBilling(env, req, reply));
  app.post('/billing/allow-card', (req, reply) => postBillingAllowCard(env, req, reply));
}

async function getBilling(env: AdminEnv, req: FastifyRequest, reply: FastifyReply) {
  const { send, guard } = env;

  const ctx = await guard(req, reply);
  if (ctx === null) return reply;
  return send(reply, 200, billingPage(ctx, null));
}

async function postBillingAllowCard(env: AdminEnv, req: FastifyRequest, reply: FastifyReply) {
  const { send, deny, csrfOk, guard, supportTx } = env;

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
}
