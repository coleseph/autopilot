/** Support console routes: staff. Split out of app.ts (T-818); behaviour is unchanged. */
import { STAFF_ROLES } from '@autopilot/contracts';
import type { StaffTx } from '@autopilot/db/support';
import { type FastifyInstance, type FastifyReply, type FastifyRequest } from 'fastify';
import { z } from 'zod';
import { html, raw } from '../html.js';
import { SESSION_COOKIE, cookieHeader } from '../session.js';
import { enrolmentCodeHash, newEnrolmentCode } from '../enrolment.js';
import type { AdminEnv, Ctx } from './env.js';
import { layout } from './views.js';

const CreateBody = z.object({
  email: z.email().max(200),
  authSubject: z.string().min(1).max(200),
  role: z.enum(STAFF_ROLES),
  _csrf: z.string(),
});

const IdParam = z.object({ id: z.uuid() });

export function registerStaff(app: FastifyInstance, env: AdminEnv): void {
  app.get('/staff', (req, reply) => getStaff(env, req, reply));
  app.post('/staff', (req, reply) => postStaff(env, req, reply));
  app.post('/staff/:id/enrol', (req, reply) => postStaffByIdEnrol(env, req, reply));
  app.post('/signout-all', (req, reply) => postSignoutAll(env, req, reply));
  app.post('/staff/:id/signout-all', (req, reply) => postStaffByIdSignoutAll(env, req, reply));
  app.post('/staff/:id/disable', (req, reply) => postStaffByIdDisable(env, req, reply));
}

/** One line of the staff table, with the three actions for anyone but the signed-in person. */
function staffRow(s: Awaited<ReturnType<StaffTx['listStaff']>>[number], ctx: Ctx) {
  return html`<tr>
    <td>${s.email}</td>
    <td>${s.role}</td>
    <td>${s.disabledAt === null ? 'active' : 'disabled'}</td>
    <td>${s.keyCount}</td>
    <td>
      ${
        s.disabledAt === null && s.id !== ctx.staff.staffId
          ? html`<form method="post" action="/staff/${s.id}/enrol">
                <input type="hidden" name="_csrf" value="${ctx.session.csrf}" /><button>
                  New enrolment code
                </button>
              </form>
              <form method="post" action="/staff/${s.id}/signout-all">
                <input type="hidden" name="_csrf" value="${ctx.session.csrf}" /><button>
                  Sign out everywhere
                </button>
              </form>
              <form method="post" action="/staff/${s.id}/disable">
                <input type="hidden" name="_csrf" value="${ctx.session.csrf}" /><button>
                  Disable
                </button>
              </form>`
          : raw('')
      }
    </td>
  </tr>`;
}

async function getStaff(env: AdminEnv, req: FastifyRequest, reply: FastifyReply) {
  const { staffTx, send, guard } = env;

  const ctx = await guard(req, reply, 'admin');
  if (ctx === null) return reply;
  const staff = await staffTx((tx) => tx.listStaff(ctx.staff.staffId));
  const rows = staff.map((s) => staffRow(s, ctx));
  return send(
    reply,
    200,
    layout(
      ctx,
      'Staff',
      html`<h1>Staff</h1>
        <table>
          <thead>
            <tr>
              <th>Email</th>
              <th>Role</th>
              <th>Status</th>
              <th>Keys</th>
              <th></th>
            </tr>
          </thead>
          <tbody>
            ${rows}
          </tbody>
        </table>
        <h2>Add staff</h2>
        <form method="post" action="/staff">
          <input type="hidden" name="_csrf" value="${ctx.session.csrf}" />
          <label>Email <input name="email" type="email" required /></label>
          <label>Identity provider subject <input name="authSubject" required /></label>
          <label
            >Role
            <select name="role">
              ${STAFF_ROLES.map((r) => html`<option>${r}</option>`)}
            </select></label
          >
          <button>Add</button>
        </form>`,
    ),
  );
}

async function postStaff(env: AdminEnv, req: FastifyRequest, reply: FastifyReply) {
  const { deps, staffTx, deny, csrfOk, guard } = env;

  const ctx = await guard(req, reply, 'admin');
  if (ctx === null) return reply;
  const body = CreateBody.safeParse(req.body);
  if (!csrfOk(req, ctx.session) || !body.success) return deny(reply, 400);
  if (!body.data.email.toLowerCase().endsWith(`@${deps.ssoPolicy.emailDomain.toLowerCase()}`))
    return deny(reply, 400);
  try {
    await staffTx((tx) => tx.createStaff(ctx.staff.staffId, body.data));
  } catch {
    return deny(reply, 409);
  }
  return reply.redirect('/staff', 303);
}

async function postStaffByIdEnrol(env: AdminEnv, req: FastifyRequest, reply: FastifyReply) {
  const { staffTx, send, deny, csrfOk, guard } = env;

  const ctx = await guard(req, reply, 'admin');
  if (ctx === null) return reply;
  const p = IdParam.safeParse(req.params);
  if (!csrfOk(req, ctx.session) || !p.success) return deny(reply, 400);
  const code = newEnrolmentCode();
  try {
    await staffTx((tx) =>
      tx.issueEnrolment(ctx.staff.staffId, p.data.id, enrolmentCodeHash(code), 60),
    );
  } catch {
    return deny(reply, 409);
  }
  // Shown once, here only. It is stored hashed and expires in an hour.
  return send(
    reply,
    200,
    layout(
      ctx,
      'Enrolment code',
      html`<h1>Enrolment code</h1>
        <p>Give this to the staff member in person. It works once and expires in 60 minutes.</p>
        <p><code>${code}</code></p>
        <p><a href="/staff">Back to staff</a></p>`,
    ),
  );
}

async function postSignoutAll(env: AdminEnv, req: FastifyRequest, reply: FastifyReply) {
  const { staffTx, deny, csrfOk, guard } = env;

  const ctx = await guard(req, reply);
  if (ctx === null) return reply;
  if (!csrfOk(req, ctx.session)) return deny(reply, 400);
  await staffTx((tx) => tx.signOutAll(ctx.staff.staffId, ctx.staff.staffId));
  reply.header('set-cookie', cookieHeader(SESSION_COOKIE, '', 0));
  return reply.redirect('/auth/login', 303);
}

async function postStaffByIdSignoutAll(env: AdminEnv, req: FastifyRequest, reply: FastifyReply) {
  const { staffTx, deny, csrfOk, guard } = env;

  const ctx = await guard(req, reply, 'admin');
  if (ctx === null) return reply;
  const p = IdParam.safeParse(req.params);
  if (!csrfOk(req, ctx.session) || !p.success) return deny(reply, 400);
  try {
    await staffTx((tx) => tx.signOutAll(ctx.staff.staffId, p.data.id));
  } catch {
    return deny(reply, 409);
  }
  // Signing yourself out leaves this cookie stale too; the next request sends you to sign in.
  return reply.redirect('/staff', 303);
}

async function postStaffByIdDisable(env: AdminEnv, req: FastifyRequest, reply: FastifyReply) {
  const { staffTx, deny, csrfOk, guard } = env;

  const ctx = await guard(req, reply, 'admin');
  if (ctx === null) return reply;
  const p = IdParam.safeParse(req.params);
  if (!csrfOk(req, ctx.session) || !p.success) return deny(reply, 400);
  try {
    await staffTx((tx) => tx.disableStaff(ctx.staff.staffId, p.data.id));
  } catch {
    return deny(reply, 409);
  }
  return reply.redirect('/staff', 303);
}
