/** Support console routes: grants. Split out of app.ts (T-818); behaviour is unchanged. */
import { SUPPORT_SCOPES, type SupportScope } from '@autopilot/contracts';
import { type FastifyInstance, type FastifyReply, type FastifyRequest } from 'fastify';
import { z } from 'zod';
import { html } from '../html.js';
import type { AdminEnv } from './env.js';
import { cell, layout } from './views.js';

const GrantParam = z.object({ grantId: z.uuid() });

export function registerGrants(app: FastifyInstance, env: AdminEnv): void {
  app.get('/grants', (req, reply) => getGrants(env, req, reply));
  app.get('/grants/:grantId', (req, reply) => getGrantsByGrantId(env, req, reply));
}

async function getGrants(env: AdminEnv, req: FastifyRequest, reply: FastifyReply) {
  const { send, guard, supportTx } = env;

  const ctx = await guard(req, reply);
  if (ctx === null) return reply;
  const grants = await supportTx(ctx, (tx) => tx.listGrants());
  const rows = grants.map(
    (g) =>
      html`<tr>
        <td><a href="/grants/${g.grantId}">${g.userId}</a></td>
        <td>${g.scopes.join(', ')}</td>
        <td>${g.expiresAt.toISOString()}</td>
        <td>${g.ticketRef ?? ''}</td>
      </tr>`,
  );
  return send(
    reply,
    200,
    layout(
      ctx,
      'Access grants',
      html`<h1>Access grants</h1>
        <p class="note">
          Users have agreed to this access. Opening a grant is recorded in their audit log.
        </p>
        <table>
          <thead>
            <tr>
              <th>User</th>
              <th>Scopes</th>
              <th>Expires</th>
              <th>Ticket</th>
            </tr>
          </thead>
          <tbody>
            ${rows}
          </tbody>
        </table>`,
    ),
  );
}

async function getGrantsByGrantId(env: AdminEnv, req: FastifyRequest, reply: FastifyReply) {
  const { send, deny, guard, supportTx } = env;

  const ctx = await guard(req, reply);
  if (ctx === null) return reply;
  const p = GrantParam.safeParse(req.params);
  if (!p.success) return deny(reply, 400);
  let result: {
    userId: string;
    views: { scope: SupportScope; rows: Record<string, unknown>[] }[];
  };
  try {
    result = await supportTx(ctx, async (tx) => {
      const grant = (await tx.listGrants()).find((g) => g.grantId === p.data.grantId);
      if (grant === undefined) throw new Error('grant not available');
      const views: { scope: SupportScope; rows: Record<string, unknown>[] }[] = [];
      for (const scope of SUPPORT_SCOPES) {
        if (!grant.scopes.includes(scope)) continue;
        views.push({ scope, rows: await tx.read(scope, grant.userId, grant.grantId) });
      }
      return { userId: grant.userId, views };
    });
  } catch {
    // Unknown, expired, revoked or other staff's grant: one answer, no detail.
    return deny(reply, 404);
  }
  const tables = result.views.map((v) => {
    const cols = Object.keys(v.rows[0] ?? {});
    return html`<h2>${v.scope}</h2>
      ${
        v.rows.length === 0
          ? html`<p class="note">No rows.</p>`
          : html`<table>
              <thead>
                <tr>
                  ${cols.map((c) => html`<th>${c}</th>`)}
                </tr>
              </thead>
              <tbody>
                ${v.rows.map(
                  (r) =>
                    html`<tr>
                      ${cols.map((c) => html`<td>${cell(r[c])}</td>`)}
                    </tr>`,
                )}
              </tbody>
            </table>`
      }`;
  });
  return send(
    reply,
    200,
    layout(
      ctx,
      'Grant',
      html`<h1>User ${result.userId}</h1>
        ${tables}
        <p><a href="/grants">Back to grants</a></p>`,
    ),
  );
}
