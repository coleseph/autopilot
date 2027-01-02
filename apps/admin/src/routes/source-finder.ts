/**
 * Support console: the source finder's weekly report (T-971 D6). Read only, admin role only: the
 * guard and the database function both check it. The page shows counts by finder and reason and
 * nothing else; no address, company or user is in the figures.
 */
import { type FastifyInstance } from 'fastify';
import type { WeeklyFigures } from '@autopilot/db/support';
import { html, raw, type Raw } from '../html.js';
import type { AdminEnv } from './env.js';
import { layout } from './views.js';

const WEEKS_SHOWN = 12;

const percent = (part: number, whole: number): string =>
  whole === 0 ? '-' : `${String(Math.round((part / whole) * 100))}%`;

const megabytes = (bytes: number): string => (bytes / 1_000_000).toFixed(1);

function finderRows(f: WeeklyFigures): Raw[] {
  const finders = [
    ...new Set([
      ...Object.keys(f.added),
      ...Object.keys(f.rejected),
      ...Object.keys(f.dead),
      ...Object.keys(f.budget),
    ]),
  ].sort();
  return finders.map((finder) => {
    const reasons = Object.entries(f.rejected[finder] ?? {})
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([reason, n]) => `${reason} ${String(n)}`)
      .join(', ');
    const dead = f.dead[finder];
    const budget = f.budget[finder];
    return html`<tr>
      <td>${finder}</td>
      <td>${f.added[finder] ?? 0}</td>
      <td>${reasons === '' ? '-' : reasons}</td>
      <td>
        ${
          dead === undefined
            ? '-'
            : `${percent(dead.dead, dead.accepted)} (${String(dead.dead)} of ${String(dead.accepted)})`
        }
      </td>
      <td>
        ${
          budget === undefined
            ? '-'
            : `${String(budget.runs)} runs, ${String(budget.requests)} requests, ${megabytes(budget.bytes)} MB`
        }
      </td>
    </tr>`;
  });
}

function week(f: WeeklyFigures): Raw {
  const rows = finderRows(f);
  return html`<h2>Week of ${f.weekStart}</h2>
    <p>Duplicates found: ${f.duplicates}. Employers found at a new address: ${f.moved}.</p>
    ${
      rows.length === 0
        ? html`<p>Nothing was found or checked this week.</p>`
        : html`<table>
            <tr>
              <th>Finder</th>
              <th>Added</th>
              <th>Rejected, by reason</th>
              <th>Dead share, last 90 days</th>
              <th>Budget used</th>
            </tr>
            ${rows}
          </table>`
    }`;
}

export function registerSourceFinder(app: FastifyInstance, env: AdminEnv): void {
  app.get('/crawl/sources', async (req, reply) => {
    const ctx = await env.guard(req, reply, 'admin');
    if (ctx === null) return reply;
    const reports = await env.supportTx(ctx, (tx) => tx.listSourceFinderReports(WEEKS_SHOWN));
    return env.send(
      reply,
      200,
      layout(
        ctx,
        'New job sources',
        html`<h1>New job sources</h1>
          <p class="note">
            What the source finder proposed and what its checker decided, week by week. A source is
            added only after it passes every check; a board added this way stays hidden from users
            until it is confirmed. The dead share is the part of a finder's boards from the last 90
            days that are now retired or failing: over 50% two weeks running raises a ticket,
            because that finder's rules are finding bad sources (docs/runbooks/crawl.md).
          </p>
          ${reports.length === 0 ? html`<p>No report yet.</p>` : raw('')} ${reports.map(week)}`,
      ),
    );
  });
}
