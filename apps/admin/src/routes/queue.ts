/**
 * Support console routes: the one work queue (T-860). Lists what waits for a person on staff, the
 * kinds the member's role may see, with age, the promised time and a link to the audited action.
 * It shows no more than each existing page shows: ids, counts and the system's own words. The
 * database functions behind each list check the role again.
 */
import { type FastifyInstance, type FastifyReply, type FastifyRequest } from 'fastify';
import { html } from '../html.js';
import { buildQueue, kindsFor, type StaffTask } from '../queue/kinds.js';
import type { AdminEnv, Ctx } from './env.js';
import { layout } from './views.js';

const LIMIT = 200;

/** The waiting items of the kinds a role may see, one existing list each. */
async function collectTasks(env: AdminEnv, ctx: Ctx): Promise<StaffTask[]> {
  const kinds = new Set(kindsFor(ctx.staff.role).map((k) => k.kind));
  const out: StaffTask[] = [];
  await env.supportTx(ctx, async (tx) => {
    if (kinds.has('outbox_dead'))
      for (const d of await tx.listDeadOutbox(LIMIT))
        out.push({ kind: 'outbox_dead', ref: d.id, since: d.deadSince });
    if (kinds.has('crawl_paused'))
      for (const b of await tx.listPausedCrawlBoards(LIMIT))
        out.push({ kind: 'crawl_paused', ref: b.boardId, since: null });
    if (kinds.has('board_unconfirmed'))
      for (const b of await tx.listUnconfirmedBoards(LIMIT))
        out.push({ kind: 'board_unconfirmed', ref: b.boardId, since: b.addedAt });
  });
  return out;
}

export function registerQueue(app: FastifyInstance, env: AdminEnv): void {
  app.get('/queue', (req, reply) => getQueue(env, req, reply));
}

async function getQueue(env: AdminEnv, req: FastifyRequest, reply: FastifyReply) {
  const ctx = await env.guard(req, reply);
  if (ctx === null) return reply;
  const view = buildQueue(await collectTasks(env, ctx), ctx.staff.role, new Date(env.now()));
  return env.send(reply, 200, queuePage(ctx, view));
}

function queuePage(ctx: Ctx, view: ReturnType<typeof buildQueue>): string {
  const lines = view.summary.map(
    (s) =>
      html`<tr>
        <td>${s.label}</td>
        <td>${s.waiting}</td>
        <td>${s.arrivedLastDay}</td>
        <td>${s.dueWithinDay}</td>
        <td>${s.overdue}</td>
      </tr>`,
  );
  const rows = view.items.map(
    (i) =>
      html`<tr>
        <td>${i.label}</td>
        <td><code>${i.ref}</code></td>
        <td>${i.since === null ? 'not recorded' : i.since.toISOString()}</td>
        <td>${i.promiseAt === null ? '' : i.promiseAt.toISOString()}</td>
        <td>${i.overdue ? 'overdue' : ''}</td>
        <td><a href="${i.path}">Open</a></td>
      </tr>`,
  );
  return layout(
    ctx,
    'Work queue',
    html`<h1>Work queue</h1>
      <p class="note">
        What waits for a person on staff, for your role. The action itself is on the page each row
        opens, with its ticket and audit.
      </p>
      <h2>Today</h2>
      <table>
        <tr>
          <th>Kind</th>
          <th>Waiting</th>
          <th>Came in the last 24 hours</th>
          <th>Due within 24 hours</th>
          <th>Overdue</th>
        </tr>
        ${lines}
      </table>
      <p class="note">Closed items are not counted here yet: the lists show only what waits.</p>
      ${
        view.items.length === 0
          ? html`<p>Nothing is waiting.</p>`
          : html`<p>${view.items.length} waiting, ${view.overdue} overdue.</p>
              <table>
                <tr>
                  <th>What</th>
                  <th>Id</th>
                  <th>Waiting since</th>
                  <th>Promised by</th>
                  <th></th>
                  <th></th>
                </tr>
                ${rows}
              </table>`
      }`,
  );
}
