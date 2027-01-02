/** Support console routes: home. Split out of app.ts (T-818); behaviour is unchanged. */
import { type FastifyInstance, type FastifyReply, type FastifyRequest } from 'fastify';
import { html, raw } from '../html.js';
import type { AdminEnv } from './env.js';
import { mayInvite } from './invites.js';
import { layout } from './views.js';

export function registerHome(app: FastifyInstance, env: AdminEnv): void {
  app.get('/', (req, reply) => getHome(env, req, reply));
}

async function getHome(env: AdminEnv, req: FastifyRequest, reply: FastifyReply) {
  const { deps, send, refresh, context } = env;

  const ctx = await context(req, 'full');
  if (ctx === null) return reply.redirect('/auth/login', 303);
  refresh(reply, ctx.session);
  const terms =
    ctx.staff.role === 'admin' || (await env.staffTx((tx) => tx.termsConfirmer(ctx.staff.staffId)));
  return send(
    reply,
    200,
    layout(
      ctx,
      'Support console',
      html`<h1>Support console</h1>
        <ul>
          <li><a href="/queue">Work queue</a></li>
          <li><a href="/grants">Access grants</a></li>
          <li><a href="/sessions">End a user's sessions</a></li>
          <li><a href="/billing">Allow a blocked card</a></li>
          ${deps.breakglass === undefined ? raw('') : html`<li><a href="/breakglass">Break-glass access</a></li>`}
          ${terms ? html`<li><a href="/terms">What application sites' terms allow</a></li>` : raw('')}
          ${mayInvite(env, ctx) ? html`<li><a href="/invites">Invite codes</a></li>` : raw('')}
          ${ctx.staff.role === 'admin' ? html`<li><a href="/staff">Staff</a></li>` : raw('')}
          ${ctx.staff.role === 'admin' ? html`<li><a href="/outbox">Dead background tasks</a></li>` : raw('')}
          ${ctx.staff.role === 'admin' ? html`<li><a href="/crawl">Paused crawl boards</a></li>` : raw('')}
          ${ctx.staff.role === 'admin' ? html`<li><a href="/job-checks">Employer jobs waiting for us</a></li>` : raw('')}
          ${ctx.staff.role === 'admin' ? html`<li><a href="/boards">Unconfirmed boards</a></li>` : raw('')}
          ${ctx.staff.role === 'admin' ? html`<li><a href="/send-routes">Send routes</a></li>` : raw('')}
          ${ctx.staff.role === 'admin' ? html`<li><a href="/crawl/sources">New job sources</a></li>` : raw('')}
        </ul>
        <form method="post" action="/signout-all">
          <input type="hidden" name="_csrf" value="${ctx.session.csrf}" />
          <button>Sign out of every session</button>
        </form>`,
    ),
  );
}
