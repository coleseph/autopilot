/**
 * Support console routes: boards that are not confirmed (T-894 D2). A person who adds a careers page
 * gets a board with a company of its own, hidden from everybody else until it is confirmed (an import,
 * a link on the company's own front page, or a staff decision). Admin role only; the guard and the
 * database functions both check it. Each decision needs a ticket reference and is audited as
 * board.confirmed or board.unconfirmed. The list shows how many people added a board, never who,
 * and never the text anybody typed.
 */
import { type FastifyInstance, type FastifyReply, type FastifyRequest } from 'fastify';
import { z } from 'zod';
import { html, raw, type Raw } from '../html.js';
import type { AdminEnv, Ctx } from './env.js';
import { layout } from './views.js';

const TICKET = '[A-Za-z0-9-]{1,40}';

function decisionForm(ctx: Ctx, id: string, action: 'confirm' | 'unconfirm', label: string): Raw {
  return html`<form method="post" action="/boards/${action}" class="inline">
    <input type="hidden" name="_csrf" value="${ctx.session.csrf}" />
    <input type="hidden" name="id" value="${id}" />
    <input name="ticketRef" required pattern="${TICKET}" maxlength="40" placeholder="Ticket" />
    <button>${label}</button>
  </form>`;
}

async function boardsPage(env: AdminEnv, ctx: Ctx, outcome: Raw | null): Promise<string> {
  const boards = await env.supportTx(ctx, (tx) => tx.listUnconfirmedBoards(200));
  const rows = boards.map(
    (b) =>
      html`<tr>
        <td><code>${b.boardId}</code></td>
        <td>${b.ats}</td>
        <td>${b.slug}</td>
        <td>${b.companyName ?? ''}</td>
        <td>${b.people}</td>
        <td>${b.blocked ? 'withdrawn by staff' : b.pending ? 'being applied' : 'not confirmed'}</td>
        <td>${decisionForm(ctx, b.boardId, 'confirm', 'Confirm')}</td>
        <td>${b.blocked ? raw('') : decisionForm(ctx, b.boardId, 'unconfirm', 'Withdraw')}</td>
      </tr>`,
  );
  return layout(
    ctx,
    'Unconfirmed boards',
    html`<h1>Unconfirmed boards</h1>
      <p class="note">
        A person added these careers pages. Their jobs are shown only to the people who added them
        until a board is confirmed. Confirming joins the board to its own company; withdrawing hides
        it again and stops the import and the weekly check from confirming it, until somebody here
        confirms it. Each decision is recorded in the audit log with your name and the ticket.
      </p>
      ${outcome ?? raw('')}
      ${
        boards.length === 0
          ? html`<p>None.</p>`
          : html`<table>
              <tr>
                <th>Board</th>
                <th>System</th>
                <th>Slug</th>
                <th>Its company</th>
                <th>People</th>
                <th>State</th>
                <th></th>
                <th></th>
              </tr>
              ${rows}
            </table>`
      }`,
  );
}

const DecisionBody = z.object({
  id: z.uuid(),
  ticketRef: z.string().regex(/^[A-Za-z0-9-]{1,40}$/u),
  _csrf: z.string(),
});

export function registerBoards(app: FastifyInstance, env: AdminEnv): void {
  app.get('/boards', (req, reply) => getBoards(env, req, reply));
  app.post('/boards/confirm', (req, reply) => postDecision(env, req, reply, true));
  app.post('/boards/unconfirm', (req, reply) => postDecision(env, req, reply, false));
}

async function getBoards(env: AdminEnv, req: FastifyRequest, reply: FastifyReply) {
  const ctx = await env.guard(req, reply, 'admin');
  if (ctx === null) return reply;
  return env.send(reply, 200, await boardsPage(env, ctx, null));
}

async function postDecision(
  env: AdminEnv,
  req: FastifyRequest,
  reply: FastifyReply,
  confirm: boolean,
) {
  const ctx = await env.guard(req, reply, 'admin');
  if (ctx === null) return reply;
  const body = DecisionBody.safeParse(req.body);
  if (!env.csrfOk(req, ctx.session) || !body.success) return env.deny(reply, 400);
  const done = await env.supportTx(ctx, (tx) =>
    confirm
      ? tx.confirmBoard(body.data.id, null, body.data.ticketRef)
      : tx.unconfirmBoard(body.data.id, body.data.ticketRef),
  );
  if (!done) return env.deny(reply, 404);
  return env.send(
    reply,
    200,
    await boardsPage(
      env,
      ctx,
      html`<p class="ok">
        ${confirm ? 'Confirmed.' : 'Withdrawn.'} The jobs follow within a few minutes.
      </p>`,
    ),
  );
}
