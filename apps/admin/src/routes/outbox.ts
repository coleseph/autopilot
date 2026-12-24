/** Support console routes: outbox. Split out of app.ts (T-818); behaviour is unchanged. */
import { type FastifyInstance, type FastifyReply, type FastifyRequest } from 'fastify';
import { z } from 'zod';
import { html, raw, type Raw } from '../html.js';
import type { AdminEnv, Ctx } from './env.js';
import { layout } from './views.js';

async function outboxPage(env: AdminEnv, ctx: Ctx, outcome: Raw | null): Promise<string> {
  const { supportTx } = env;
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
        These deliveries failed every retry. Fix the cause first, then requeue: the row gets a fresh
        set of retries and runs at once. Each requeue is recorded in the owning user's audit log.
        Payloads and users are not shown here.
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

const RequeueBody = z.object({
  id: z.uuid(),
  ticketRef: z.string().regex(/^[A-Za-z0-9-]{1,40}$/u),
  _csrf: z.string(),
});

export function registerOutbox(app: FastifyInstance, env: AdminEnv): void {
  app.get('/outbox', (req, reply) => getOutbox(env, req, reply));
  app.post('/outbox/requeue', (req, reply) => postOutboxRequeue(env, req, reply));
}

async function getOutbox(env: AdminEnv, req: FastifyRequest, reply: FastifyReply) {
  const { send, guard } = env;

  const ctx = await guard(req, reply, 'admin');
  if (ctx === null) return reply;
  return send(reply, 200, await outboxPage(env, ctx, null));
}

async function postOutboxRequeue(env: AdminEnv, req: FastifyRequest, reply: FastifyReply) {
  const { send, deny, csrfOk, guard, supportTx } = env;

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
    await outboxPage(env, ctx, html`<p class="ok">Requeued. Workers pick it up now.</p>`),
  );
}
