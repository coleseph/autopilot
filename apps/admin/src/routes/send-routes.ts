/**
 * Support console: the send routes (T-959 part 3). Read only. For each hiring system and route it
 * shows who may send automatically, how far the pilot record is, what the daily health check last
 * said and whether the route is held. Nothing on this page changes a route: opening and closing
 * stay with the operator steps in docs/runbooks/zero-click-pilot.md. Admin role only: the guard
 * and the database function both check it. The JSON form is what `gate.ts routes` reads.
 */
import { PILOT_RECORD, ROUTE_HOLD_HOURS, type SendRouteView } from '@autopilot/db/support';
import { type FastifyInstance, type FastifyReply, type FastifyRequest } from 'fastify';
import { html, raw, type Raw } from '../html.js';
import type { AdminEnv } from './env.js';
import { layout } from './views.js';

const yes = (ok: boolean): string => (ok ? 'yes' : 'no');

function recordCell(r: SendRouteView): Raw {
  const census =
    r.census === null
      ? 'none'
      : `${String(r.census.sample)} forms on ${r.census.measuredOn} (${r.census.ok ? 'counts' : 'too old or too small'})`;
  return html`<ul>
    <li>Census: ${census}</li>
    <li>
      Watched runs: ${r.runs.ok} ok of the last ${r.runs.counted} (needs ${PILOT_RECORD.runs}),
      ${r.runs.passive} with a passive check
    </li>
    <li>Review of the deployed commit: ${yes(r.reviewOk)}</li>
    <li><strong>Record complete: ${yes(r.recordComplete)}</strong></li>
  </ul>`;
}

function stateCell(r: SendRouteView): Raw {
  const closed =
    r.closedReason === null
      ? raw('')
      : html`<br />Closed:
          ${r.closedReason}${r.closedAt === null ? '' : ` on ${r.closedAt.toISOString()}`}`;
  const held =
    r.heldSince === null
      ? raw('')
      : html`<br /><strong class="err"
            >Held since ${r.heldSince.toISOString()}: no health check for ${ROUTE_HOLD_HOURS} hours,
            nobody can send on it</strong
          >`;
  return html`${r.audience}${r.passiveChecks ? ', passive checks allowed' : ''}${closed}${held}`;
}

function page(rows: readonly SendRouteView[]): Raw {
  const first = rows[0];
  return html`<h1>Send routes</h1>
    <p class="note">
      Who may send applications automatically on each hiring system, and the evidence behind it.
      This page only reads. A route opens to everyone only through the operator steps in the
      zero-click pilot runbook, and only when its record is complete.
    </p>
    <p>
      Pilot owner set: ${yes(first?.ownerSet ?? false)}. Deployed commit:
      <code>${first?.deployedCommit ?? 'none recorded'}</code>
    </p>
    <table>
      <tr>
        <th>System</th>
        <th>Route</th>
        <th>Who may send</th>
        <th>Pilot record</th>
        <th>Last health check</th>
        <th>Last change</th>
      </tr>
      ${rows.map(
        (r) =>
          html`<tr>
            <td>${r.ats}</td>
            <td>${r.route}</td>
            <td>${stateCell(r)}</td>
            <td>${recordCell(r)}</td>
            <td>
              ${r.health === null ? 'never' : `${r.health.decision} at ${r.health.at.toISOString()}`}
            </td>
            <td>${r.changedAt.toISOString()}</td>
          </tr>`,
      )}
    </table>
    <p><a href="/send-routes.json">Export as JSON</a> (for <code>gate.ts routes</code>)</p>`;
}

export function registerSendRoutes(app: FastifyInstance, env: AdminEnv): void {
  const read = async (req: FastifyRequest, reply: FastifyReply) => {
    const ctx = await env.guard(req, reply, 'admin');
    if (ctx === null) return null;
    return { ctx, rows: await env.supportTx(ctx, (tx) => tx.listSendRoutes()) };
  };
  app.get('/send-routes', async (req, reply) => {
    const got = await read(req, reply);
    if (got === null) return reply;
    return env.send(reply, 200, layout(got.ctx, 'Send routes', page(got.rows)));
  });
  app.get('/send-routes.json', async (req, reply) => {
    const got = await read(req, reply);
    if (got === null) return reply;
    return reply
      .code(200)
      .header('content-type', 'application/json; charset=utf-8')
      .header('cache-control', 'no-store')
      .send(JSON.stringify({ exportedAt: new Date().toISOString(), routes: got.rows }, null, 2));
  });
}
