/**
 * Support console routes: one crawl board and the four actions on it (T-828 D6, D7). An administrator
 * finds a board by system and slug, reads its state, and can recheck, pause, retire or restore it.
 * Each action needs a ticket reference and is audited; retiring needs the board's slug typed again
 * and says first how many open jobs the board owns and how many sibling boards will be read in full.
 * Admin role only: the guard and the database functions both check it. Slugs and hosts are untrusted
 * text and go through the `html` template.
 */
import { type FastifyInstance, type FastifyReply, type FastifyRequest } from 'fastify';
import { z } from 'zod';
import type { CrawlBoardState, CrawlActionResult } from '@autopilot/db/support';
import { html, raw, type Raw } from '../html.js';
import type { AdminEnv, Ctx } from './env.js';
import { layout } from './views.js';

const TICKET = '[A-Za-z0-9-]{1,40}';
const iso = (d: Date | null): string => (d === null ? 'never' : d.toISOString());

function ticketInput(): Raw {
  return html`<input
    name="ticketRef"
    required
    pattern="${TICKET}"
    maxlength="40"
    placeholder="Ticket"
  />`;
}

function form(ctx: Ctx, action: string, b: CrawlBoardState, fields: Raw, label: string): Raw {
  return html`<form method="post" action="/crawl/board/${action}" class="inline">
    <input type="hidden" name="_csrf" value="${ctx.session.csrf}" />
    <input type="hidden" name="id" value="${b.boardId}" />
    <input type="hidden" name="ats" value="${b.ats}" />
    <input type="hidden" name="lookup" value="${b.slug}" />
    ${fields} ${ticketInput()}
    <button>${label}</button>
  </form>`;
}

function actions(ctx: Ctx, b: CrawlBoardState): Raw {
  if (b.retiredAt !== null)
    return b.retiredBy === 'operator'
      ? form(ctx, 'restore', b, raw(''), 'Restore (the next listing is read in full)')
      : html`<p>
          Retired by the crawler (${b.retiredBy ?? 'before T-828'}); only an operator's own
          retirement can be restored here.
        </p>`;
  const pause =
    b.pausedUntil === null
      ? form(
          ctx,
          'pause',
          b,
          html`<select name="days">
            <option value="7">7 days</option>
            <option value="30">30 days</option>
            <option value="90">90 days</option>
          </select>`,
          'Pause',
        )
      : html`<p>
          Paused until ${iso(b.pausedUntil)} (${b.pausedReason ?? ''}). Lift the pause first to
          recheck it.
        </p>`;
  const recheck =
    b.pausedUntil === null ? form(ctx, 'recheck', b, raw(''), 'Recheck now') : raw('');
  const retire = form(
    ctx,
    'retire',
    b,
    html`<input name="slug" required maxlength="200" placeholder="Type the slug to confirm" />`,
    `Retire (${String(b.openJobs)} open jobs; ${String(b.siblings)} sibling boards read in full first)`,
  );
  return html`${recheck} ${pause} ${retire}`;
}

function boardView(ctx: Ctx, b: CrawlBoardState | null, outcome: Raw | null): Raw {
  if (b === null) return html`<p>No such board.</p>`;
  return html`${outcome ?? raw('')}
    <table>
      <tr>
        <th>Board</th>
        <td><code>${b.boardId}</code></td>
      </tr>
      <tr>
        <th>System / slug</th>
        <td>${b.ats} / ${b.slug}</td>
      </tr>
      <tr>
        <th>Host / lane</th>
        <td>${b.hostKey ?? ''} / ${b.lane ?? ''}</td>
      </tr>
      <tr>
        <th>Health</th>
        <td>${b.health ?? 'unknown'}, ${String(b.failureCount)} failures</td>
      </tr>
      <tr>
        <th>Last read ok</th>
        <td>${iso(b.readOkAt)}</td>
      </tr>
      <tr>
        <th>Last checked</th>
        <td>${iso(b.lastCheckedAt)}</td>
      </tr>
      <tr>
        <th>Failing</th>
        <td>
          ${b.failReason ?? 'no'}${b.failingSince === null ? '' : ` since ${iso(b.failingSince)}`}
        </td>
      </tr>
      <tr>
        <th>Paused</th>
        <td>
          ${b.pausedUntil === null ? 'no' : `until ${iso(b.pausedUntil)} (${b.pausedReason ?? ''})`}
        </td>
      </tr>
      <tr>
        <th>Retired</th>
        <td>
          ${b.retiredAt === null ? 'no' : `${iso(b.retiredAt)} by ${b.retiredBy ?? 'unknown'} ${b.retiredReason ?? ''}`}
        </td>
      </tr>
      <tr>
        <th>Open jobs owned</th>
        <td>${String(b.openJobs)}</td>
      </tr>
    </table>
    ${actions(ctx, b)}`;
}

async function page(
  env: AdminEnv,
  ctx: Ctx,
  ats: string,
  slug: string,
  outcome: Raw | null,
): Promise<string> {
  const board =
    ats === '' || slug === ''
      ? null
      : await env.supportTx(ctx, (tx) => tx.findCrawlBoard(ats, slug));
  return layout(
    ctx,
    'Crawl board',
    html`<h1>Crawl board</h1>
      <form method="get" action="/crawl/board">
        <input
          name="ats"
          required
          maxlength="40"
          placeholder="System, e.g. greenhouse"
          value="${ats}"
        />
        <input name="slug" required maxlength="200" placeholder="Slug" value="${slug}" />
        <button>Find</button>
      </form>
      ${ats === '' ? raw('') : boardView(ctx, board, outcome)}
      <p><a href="/crawl">Paused boards</a></p>`,
  );
}

const Find = z.object({
  ats: z.string().max(40).default(''),
  slug: z.string().max(200).default(''),
});
const Common = z.object({
  id: z.uuid(),
  ats: z.string().max(40),
  lookup: z.string().max(200),
  ticketRef: z.string().regex(/^[A-Za-z0-9-]{1,40}$/u),
  _csrf: z.string(),
});
const Pause = Common.extend({
  days: z.coerce.number().pipe(z.union([z.literal(7), z.literal(30), z.literal(90)])),
});
const Retire = Common.extend({ slug: z.string().min(1).max(200) });

const SAYS: Record<CrawlActionResult, string> = {
  done: 'Done.',
  missing: 'No such board.',
  paused: 'Refused: the board is paused (lift the pause first) or already paused.',
  retired: 'Refused: the board is retired.',
  not_operator: 'Refused: this board was not retired by an operator.',
};

export function registerCrawlBoard(app: FastifyInstance, env: AdminEnv): void {
  app.get('/crawl/board', (req, reply) => getBoard(env, req, reply));
  app.post('/crawl/board/recheck', (req, reply) =>
    act(env, req, reply, Common, (tx, b) => tx.recheckCrawlBoard(b.id, b.ticketRef)),
  );
  app.post('/crawl/board/pause', (req, reply) =>
    act(env, req, reply, Pause, (tx, b) => tx.pauseCrawlBoard(b.id, b.days, b.ticketRef)),
  );
  app.post('/crawl/board/retire', (req, reply) =>
    act(env, req, reply, Retire, (tx, b) => tx.retireCrawlBoard(b.id, b.slug, b.ticketRef)),
  );
  app.post('/crawl/board/restore', (req, reply) =>
    act(env, req, reply, Common, (tx, b) => tx.restoreCrawlBoard(b.id, b.ticketRef)),
  );
}

async function getBoard(env: AdminEnv, req: FastifyRequest, reply: FastifyReply) {
  const ctx = await env.guard(req, reply, 'admin');
  if (ctx === null) return reply;
  const q = Find.safeParse(req.query);
  if (!q.success) return env.deny(reply, 400);
  return env.send(reply, 200, await page(env, ctx, q.data.ats, q.data.slug, null));
}

type Tx = Parameters<Parameters<AdminEnv['supportTx']>[1]>[0];

async function act<S extends z.ZodType<{ id: string; ats: string; lookup: string }>>(
  env: AdminEnv,
  req: FastifyRequest,
  reply: FastifyReply,
  schema: S,
  run: (tx: Tx, body: z.infer<S>) => Promise<CrawlActionResult>,
) {
  const ctx = await env.guard(req, reply, 'admin');
  if (ctx === null) return reply;
  const body = schema.safeParse(req.body);
  if (!env.csrfOk(req, ctx.session) || !body.success) return env.deny(reply, 400);
  let result: CrawlActionResult;
  try {
    result = await env.supportTx(ctx, (tx) => run(tx, body.data));
  } catch (err) {
    // 23514: the typed slug does not match; 42501: over the hourly limit (429) or the person is no
    // longer an active administrator (403, so a disabled admin is not told to wait).
    const cause = (err as { cause?: { code?: string; message?: string } }).cause;
    if (cause?.code === '23514') return env.deny(reply, 400);
    if (cause?.code === '42501')
      return env.deny(reply, /too many/i.test(cause.message ?? '') ? 429 : 403);
    throw err;
  }
  if (result === 'missing') return env.deny(reply, 404);
  const message = html`<p class="${result === 'done' ? 'ok' : 'note'}">${SAYS[result]}</p>`;
  return env.send(reply, 200, await page(env, ctx, body.data.ats, body.data.lookup, message));
}
