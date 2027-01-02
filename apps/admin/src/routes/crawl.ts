/**
 * Support console routes: paused crawl boards (T-950 part 4). A site that answers a bot check or a
 * robots.txt refusal pauses its boards for days (docs/design/T-950.md D5); an administrator who has
 * read the site's answer can lift one pause early. Admin role only: the guard and the database
 * function both check it. Each clear needs a ticket reference and is audited as crawl.pause_cleared.
 */
import { type FastifyInstance, type FastifyReply, type FastifyRequest } from 'fastify';
import { z } from 'zod';
import { html, raw, type Raw } from '../html.js';
import type { AdminEnv, Ctx } from './env.js';
import { crawlMeasuresView } from './crawl-measures-view.js';
import { registerSourceFinder } from './source-finder.js';
import { layout } from './views.js';

function liftForm(ctx: Ctx, boardId: string): Raw {
  return html`<form method="post" action="/crawl/clear" class="inline">
    <input type="hidden" name="_csrf" value="${ctx.session.csrf}" />
    <input type="hidden" name="id" value="${boardId}" />
    <input
      name="ticketRef"
      required
      pattern="[A-Za-z0-9-]{1,40}"
      maxlength="40"
      placeholder="Ticket"
    />
    <button>Lift pause</button>
  </form>`;
}

async function crawlPage(env: AdminEnv, ctx: Ctx, outcome: Raw | null): Promise<string> {
  const paused = await env.supportTx(ctx, (tx) => tx.listPausedCrawlBoards(200));
  const measures = await env.supportTx(ctx, (tx) => crawlMeasuresView(tx, Date.now()));
  const rows = paused.map(
    (b) =>
      html`<tr>
        <td><code>${b.boardId}</code></td>
        <td>${b.ats}</td>
        <td>${b.slug}</td>
        <td>${b.hostKey ?? ''}</td>
        <td>${b.reason}</td>
        <td>${b.pauseCount}</td>
        <td>${b.pausedUntil.toISOString()}</td>
        <td>${liftForm(ctx, b.boardId)}</td>
      </tr>`,
  );
  return layout(
    ctx,
    'Crawler',
    html`<h1>Crawler</h1>
      ${measures}
      <h2>Paused boards</h2>
      <p class="note">
        A site answered the crawler with a bot check or a robots.txt refusal, so its boards wait
        until the date shown (7 days, doubling to 30). Read the site's answer first and never work
        around a challenge: lifting a pause only lets the next crawl ask again, and a site that
        refuses again is paused again. Each lift is recorded in the audit log with your name and the
        ticket.
      </p>
      <p><a href="/crawl/board">Find a board</a> to recheck, pause, retire or restore it.</p>
      ${outcome ?? raw('')}
      ${
        paused.length === 0
          ? html`<p>None.</p>`
          : html`<table>
              <tr>
                <th>Board</th>
                <th>Connector</th>
                <th>Slug</th>
                <th>Host</th>
                <th>Reason</th>
                <th>In a row</th>
                <th>Paused until</th>
                <th></th>
              </tr>
              ${rows}
            </table>`
      }`,
  );
}

const ClearBody = z.object({
  id: z.uuid(),
  ticketRef: z.string().regex(/^[A-Za-z0-9-]{1,40}$/u),
  _csrf: z.string(),
});

export function registerCrawl(app: FastifyInstance, env: AdminEnv): void {
  app.get('/crawl', (req, reply) => getCrawl(env, req, reply));
  app.post('/crawl/clear', (req, reply) => postCrawlClear(env, req, reply));
  registerSourceFinder(app, env);
}

async function getCrawl(env: AdminEnv, req: FastifyRequest, reply: FastifyReply) {
  const ctx = await env.guard(req, reply, 'admin');
  if (ctx === null) return reply;
  return env.send(reply, 200, await crawlPage(env, ctx, null));
}

async function postCrawlClear(env: AdminEnv, req: FastifyRequest, reply: FastifyReply) {
  const ctx = await env.guard(req, reply, 'admin');
  if (ctx === null) return reply;
  const body = ClearBody.safeParse(req.body);
  if (!env.csrfOk(req, ctx.session) || !body.success) return env.deny(reply, 400);
  const cleared = await env.supportTx(ctx, (tx) =>
    tx.clearCrawlPause(body.data.id, body.data.ticketRef),
  );
  if (!cleared) return env.deny(reply, 404);
  return env.send(
    reply,
    200,
    await crawlPage(
      env,
      ctx,
      html`<p class="ok">Pause lifted. The next crawl asks the site again.</p>`,
    ),
  );
}
