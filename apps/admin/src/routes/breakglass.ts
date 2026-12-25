/** Support console routes: breakglass. Split out of app.ts (T-818); behaviour is unchanged. */
import { randomUUID } from 'node:crypto';
import { type FastifyInstance, type FastifyReply, type FastifyRequest } from 'fastify';
import { z } from 'zod';
import {
  APPROVAL_WINDOW_MS,
  BreakglassRequestInput,
  approvalRefusal,
  issueRefusal,
  requestAuditDetail,
  type BreakglassBroker,
  type BreakglassRecord,
} from '../breakglass.js';
import { html, raw, type Raw } from '../html.js';
import type { AdminEnv, Ctx } from './env.js';
import { layout } from './views.js';
import { WithResponse, withoutCeremony } from './util.js';

const minutesLeft = (now: () => number, from: number) =>
  Math.max(0, Math.ceil((from + APPROVAL_WINDOW_MS - now()) / 60_000));

function breakglassRow(r: BreakglassRecord, ctx: Ctx, now: () => number) {
  const mine = r.requesterId === ctx.staff.staffId;
  let action: Raw = raw('');
  if (
    r.status === 'pending' &&
    !mine &&
    ctx.staff.role === 'admin' &&
    minutesLeft(now, r.createdAt) > 0
  ) {
    action = html`<button type="button" class="approve-bg" data-id="${r.id}">
      Approve with security key
    </button>`;
  } else if (
    r.status === 'approved' &&
    mine &&
    r.approvedAt !== undefined &&
    minutesLeft(now, r.approvedAt) > 0
  ) {
    action = html`<button type="button" class="issue-bg" data-id="${r.id}">
      Collect access with security key
    </button>`;
  }
  return html`<tr>
    <td>${r.incidentId}</td>
    <td>${r.environment}</td>
    <td>${String(r.durationMinutes)} min</td>
    <td>${r.requesterEmail}</td>
    <td>${r.status}</td>
    <td>${new Date(r.createdAt).toISOString()}</td>
    <td>${action}</td>
  </tr>`;
}

function requestForm(csrf: string) {
  return html`<form method="post" action="/breakglass/request">
    <input type="hidden" name="_csrf" value="${csrf}" />
    <label>Incident id <input name="incidentId" required maxlength="64" /></label>
    <label
      >Reason
      <textarea name="reason" required minlength="10" maxlength="1000" rows="3"></textarea>
    </label>
    <label
      >Environment
      <select name="environment">
        <option>staging</option>
        <option>prod</option>
      </select>
    </label>
    <label
      >Minutes (15 to 60)
      <input name="durationMinutes" type="number" min="15" max="60" value="60" required
    /></label>
    <button>Request access</button>
  </form>`;
}

async function breakglassPage(env: AdminEnv, ctx: Ctx, banner?: Raw): Promise<string> {
  const { deps, now } = env;
  const broker = deps.breakglass as BreakglassBroker;
  const records = await broker.list();
  return layout(
    ctx,
    'Break-glass access',
    html`<h1>Break-glass access</h1>
      <meta name="csrf" content="${ctx.session.csrf}" />
      ${banner ?? raw('')}
      <p id="status" class="note"></p>
      <pre id="creds" hidden></pre>
      <p class="note">
        Read-only database access for an incident. A different admin must approve within 15 minutes,
        using their security key. Every step is audited and the people whose data is read are told
        afterwards.
      </p>
      ${requestForm(ctx.session.csrf)}
      <h2>Requests</h2>
      <table>
        <thead>
          <tr>
            <th>Incident</th>
            <th>Env</th>
            <th>Length</th>
            <th>Requested by</th>
            <th>Status</th>
            <th>Requested at</th>
            <th></th>
          </tr>
        </thead>
        <tbody>
          ${records.map((r) => breakglassRow(r, ctx, now))}
        </tbody>
      </table>`,
    '/static/admin.js',
  );
}

const bgPage = async (env: AdminEnv, ctx: Ctx, reply: FastifyReply, status: number, banner?: Raw) =>
  env.send(reply, status, await breakglassPage(env, ctx, banner));

const BgId = z.object({ id: z.uuid() });

export function registerBreakglass(app: FastifyInstance, env: AdminEnv): void {
  app.get('/breakglass', (req, reply) => getBreakglass(env, req, reply));
  app.post('/breakglass/request', (req, reply) => postBreakglassRequest(env, req, reply));
  app.post('/breakglass/:id/approve/options', (req, reply) =>
    postBreakglassByIdApproveOptions(env, req, reply),
  );
  app.post(
    '/breakglass/:id/approve/verify',
    { config: { rateLimit: { max: 10, timeWindow: '1 minute' } } },
    (req, reply) => postBreakglassByIdApproveVerify(env, req, reply),
  );
  app.post('/breakglass/:id/issue/options', (req, reply) =>
    postBreakglassByIdIssueOptions(env, req, reply),
  );
  app.post(
    '/breakglass/:id/issue/verify',
    { config: { rateLimit: { max: 10, timeWindow: '1 minute' } } },
    (req, reply) => postBreakglassByIdIssueVerify(env, req, reply),
  );
}

async function getBreakglass(env: AdminEnv, req: FastifyRequest, reply: FastifyReply) {
  const { deps, deny, guard } = env;

  if (deps.breakglass === undefined) return deny(reply, 404);
  const ctx = await guard(req, reply);
  if (ctx === null) return reply;
  return bgPage(env, ctx, reply, 200);
}

async function postBreakglassRequest(env: AdminEnv, req: FastifyRequest, reply: FastifyReply) {
  const { deps, now, staffTx, deny, csrfOk, guard } = env;

  if (deps.breakglass === undefined) return deny(reply, 404);
  const ctx = await guard(req, reply);
  if (ctx === null) return reply;
  if (!csrfOk(req, ctx.session)) return deny(reply, 400);
  const body = BreakglassRequestInput.safeParse(req.body);
  if (!body.success) {
    return bgPage(
      env,
      ctx,
      reply,
      400,
      html`<p class="error">
        Check the incident id, reason (at least 10 characters), environment and length (15 to 60
        minutes).
      </p>`,
    );
  }
  const id = randomUUID();
  const input = body.data;
  const rec: BreakglassRecord = {
    id,
    incidentId: input.incidentId,
    environment: input.environment,
    durationMinutes: input.durationMinutes,
    requesterId: ctx.staff.staffId,
    requesterEmail: ctx.staff.email,
    status: 'pending',
    createdAt: now(),
  };
  // The audit row comes first: no request exists that was not recorded.
  try {
    await staffTx((tx) =>
      tx.recordBreakglass(
        ctx.staff.staffId,
        'breakglass.request',
        requestAuditDetail(rec, input.reason),
      ),
    );
  } catch {
    return deny(reply, 403);
  }
  await deps.breakglass.create(rec);
  return bgPage(
    env,
    ctx,
    reply,
    200,
    html`<p class="ok">Requested. Ask another admin to approve it within 15 minutes.</p>`,
  );
}

async function postBreakglassByIdApproveOptions(
  env: AdminEnv,
  req: FastifyRequest,
  reply: FastifyReply,
) {
  const { deps, now, staffTx, refresh, context, csrfOk, jsonErr } = env;

  if (deps.breakglass === undefined) return jsonErr(reply, 404);
  const ctx = await context(req, 'full');
  const params = BgId.safeParse(req.params);
  if (ctx === null || ctx.staff.role !== 'admin' || !csrfOk(req, ctx.session) || !params.success)
    return jsonErr(reply, 401);
  const rec = await deps.breakglass.get(params.data.id);
  if (rec === null) return jsonErr(reply, 404);
  if (approvalRefusal(rec, ctx.staff.staffId, now()) !== null) return jsonErr(reply, 409);
  const keys = await staffTx((tx) => tx.keys(ctx.staff.staffId));
  if (keys.length === 0) return jsonErr(reply, 409);
  const { options, challenge } = await deps.webauthn.authenticationOptions(keys);
  refresh(reply, { ...ctx.session, challenge, challengeFor: `approve:${rec.id}` });
  return { options };
}

async function postBreakglassByIdApproveVerify(
  env: AdminEnv,
  req: FastifyRequest,
  reply: FastifyReply,
) {
  const { deps, now, staffTx, refresh, context, csrfOk, jsonErr } = env;

  if (deps.breakglass === undefined) return jsonErr(reply, 404);
  const ctx = await context(req, 'full');
  const params = BgId.safeParse(req.params);
  const body = WithResponse.safeParse(req.body);
  if (ctx === null || ctx.staff.role !== 'admin' || !csrfOk(req, ctx.session) || !params.success)
    return jsonErr(reply, 401);
  const { challenge, challengeFor } = ctx.session;
  // The challenge is single use and belongs to one request: it is cleared whatever happens next.
  refresh(reply, withoutCeremony(ctx.session));
  if (!body.success || challenge === undefined || challengeFor !== `approve:${params.data.id}`)
    return jsonErr(reply, 400);
  const keys = await staffTx((tx) => tx.keys(ctx.staff.staffId));
  const result = await deps.webauthn.verifyAuthentication(body.data.response, challenge, keys);
  if (!result.ok) {
    await staffTx((tx) =>
      tx.record(ctx.staff.staffId, 'staff.sign_in_failed', 'reason=breakglass_assertion'),
    );
    return jsonErr(reply, 403);
  }
  const advanced = await staffTx((tx) => tx.advanceCounter(result.credentialId, result.newCounter));
  if (!advanced) return jsonErr(reply, 403);
  const rec = await deps.breakglass.get(params.data.id);
  if (rec === null) return jsonErr(reply, 404);
  if (approvalRefusal(rec, ctx.staff.staffId, now()) !== null) return jsonErr(reply, 409);
  try {
    await staffTx((tx) =>
      tx.recordBreakglass(
        ctx.staff.staffId,
        'breakglass.approve',
        `request=${rec.id} incident=${rec.incidentId} requester=${rec.requesterId}`,
      ),
    );
  } catch {
    return jsonErr(reply, 403);
  }
  const done = await deps.breakglass.approve(rec.id, ctx.staff.staffId);
  if (!done.ok) return jsonErr(reply, 409);
  return { ok: true };
}

async function postBreakglassByIdIssueOptions(
  env: AdminEnv,
  req: FastifyRequest,
  reply: FastifyReply,
) {
  const { deps, now, staffTx, refresh, context, csrfOk, jsonErr } = env;

  if (deps.breakglass === undefined) return jsonErr(reply, 404);
  const ctx = await context(req, 'full');
  const params = BgId.safeParse(req.params);
  if (ctx === null || !csrfOk(req, ctx.session) || !params.success) return jsonErr(reply, 401);
  const rec = await deps.breakglass.get(params.data.id);
  if (rec === null) return jsonErr(reply, 404);
  if (issueRefusal(rec, ctx.staff.staffId, now()) !== null) return jsonErr(reply, 409);
  const keys = await staffTx((tx) => tx.keys(ctx.staff.staffId));
  if (keys.length === 0) return jsonErr(reply, 409);
  const { options, challenge } = await deps.webauthn.authenticationOptions(keys);
  refresh(reply, { ...ctx.session, challenge, challengeFor: `issue:${rec.id}` });
  return { options };
}

async function postBreakglassByIdIssueVerify(
  env: AdminEnv,
  req: FastifyRequest,
  reply: FastifyReply,
) {
  const { deps, now, staffTx, refresh, context, csrfOk, jsonErr } = env;

  if (deps.breakglass === undefined) return jsonErr(reply, 404);
  const ctx = await context(req, 'full');
  const params = BgId.safeParse(req.params);
  const body = WithResponse.safeParse(req.body);
  if (ctx === null || !csrfOk(req, ctx.session) || !params.success) return jsonErr(reply, 401);
  const { challenge, challengeFor } = ctx.session;
  // Single use, and bound to collecting this one request: cleared whatever happens next.
  refresh(reply, withoutCeremony(ctx.session));
  if (!body.success || challenge === undefined || challengeFor !== `issue:${params.data.id}`)
    return jsonErr(reply, 400);
  const keys = await staffTx((tx) => tx.keys(ctx.staff.staffId));
  const result = await deps.webauthn.verifyAuthentication(body.data.response, challenge, keys);
  if (!result.ok) {
    await staffTx((tx) =>
      tx.record(ctx.staff.staffId, 'staff.sign_in_failed', 'reason=breakglass_assertion'),
    );
    return jsonErr(reply, 403);
  }
  const advanced = await staffTx((tx) => tx.advanceCounter(result.credentialId, result.newCounter));
  if (!advanced) return jsonErr(reply, 403);
  const rec = await deps.breakglass.get(params.data.id);
  if (rec === null) return jsonErr(reply, 404);
  if (issueRefusal(rec, ctx.staff.staffId, now()) !== null) return jsonErr(reply, 409);
  try {
    await staffTx((tx) =>
      tx.recordBreakglass(
        ctx.staff.staffId,
        'breakglass.issue',
        `request=${rec.id} incident=${rec.incidentId} approver=${rec.approverId ?? ''}`,
      ),
    );
  } catch {
    return jsonErr(reply, 403);
  }
  const out = await deps.breakglass.issue(rec.id, ctx.staff.staffId);
  if (!out.ok) return jsonErr(reply, 409);
  // Shown once, in the page, never stored or logged here (responses are `no-store`).
  return { ok: true, credentials: out.value };
}
