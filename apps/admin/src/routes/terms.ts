/**
 * Support console routes: the terms register (T-953 part 2c, docs/design/T-953.md D4). Who may confirm
 * what a site's terms allow, the confirmations themselves, and the watcher's operator tasks.
 *
 * The acting person is ALWAYS the signed-in staff member from the session cookie; no body field names
 * one, and an `actorId` in a body is dropped by the schemas below. Confirming and granting need a fresh
 * hardware-key assertion bound to that one action (the challenge names the entry hash, or the person and
 * the direction), so a key touch for one thing cannot authorise another. Withdrawing a confirmation and
 * closing a task need the signed-in session and the CSRF token; the database function checks the grant
 * and a security key again.
 */
import { createHash } from 'node:crypto';
import { HiringSystemSchema } from '@autopilot/contracts';
import { TERMS_REGISTER_VERSION, entryContentHash } from '@autopilot/core';
import type { StaffTx } from '@autopilot/db/support';
import { type FastifyInstance, type FastifyReply, type FastifyRequest } from 'fastify';
import { z } from 'zod';
import { html, type Raw } from '../html.js';
import { entryRows, findEntry } from '../terms-model.js';
import type { AdminEnv, Ctx } from './env.js';
import { WithResponse, withoutCeremony } from './util.js';
import { termsPage, type GrantRow } from './terms-view.js';

const HASH = /^[0-9a-f]{64}$/u;
const Employer = z
  .string()
  .regex(/^[a-z0-9][a-z0-9-]{0,63}$/u)
  .nullish()
  .transform((v) => (v === undefined || v === '' ? null : v));

const ConfirmBody = z.object({
  system: HiringSystemSchema,
  employer: Employer,
  capacity: z.enum(['owner', 'counsel']),
  evidence: z.string().trim().min(1).max(500),
  /** What the page showed; compared with the deployed register's hash, never used as the hash. */
  entryHash: z.string().regex(HASH),
});
const GrantBody = z.object({ target: z.uuid(), on: z.boolean() });
const WithdrawBody = z.object({ id: z.uuid(), _csrf: z.string() });
const CloseBody = z.object({
  id: z.uuid(),
  note: z.string().trim().min(10).max(500),
  _csrf: z.string(),
});

/** The session keeps at most 80 characters of what a challenge is for, so the binding is hashed down to a tag. */
const tied = (binding: string): string =>
  `terms:${createHash('sha256').update(binding).digest('hex').slice(0, 48)}`;

/** The SQLSTATE of a database error, however many layers wrap it. */
function pgCode(e: unknown): string | undefined {
  let x: unknown = e;
  for (let i = 0; i < 3 && typeof x === 'object' && x !== null; i += 1) {
    const c = (x as { code?: unknown }).code;
    if (typeof c === 'string' && /^[0-9A-Z]{5}$/u.test(c)) return c;
    x = (x as { cause?: unknown }).cause;
  }
  return undefined;
}

const STATUS_OF: Readonly<Record<string, number>> = {
  '42501': 403,
  '23505': 409,
  '23514': 400,
  P0002: 404,
};
const statusOf = (e: unknown): number => STATUS_OF[pgCode(e) ?? ''] ?? 403;

/** A confirmer or an admin. Anyone else, support staff included, gets a refusal. */
async function mayConfirm(env: AdminEnv, ctx: Ctx): Promise<boolean> {
  if (ctx.staff.role === 'admin') return true;
  return env.staffTx((tx) => tx.termsConfirmer(ctx.staff.staffId));
}

async function peopleOf(tx: StaffTx, ctx: Ctx): Promise<GrantRow[] | null> {
  if (ctx.staff.role !== 'admin') return null;
  const staff = (await tx.listStaff(ctx.staff.staffId)).filter((s) => s.disabledAt === null);
  const out: GrantRow[] = [];
  for (const s of staff) {
    out.push({ id: s.id, email: s.email, isConfirmer: await tx.termsConfirmer(s.id) });
  }
  return out;
}

async function renderPage(
  env: AdminEnv,
  ctx: Ctx,
  reply: FastifyReply,
  status: number,
  banner?: Raw,
) {
  const today = new Date(env.now()).toISOString().slice(0, 10);
  const data = await env.staffTx(async (tx) => ({
    all: await tx.listTermsConfirmations(ctx.staff.staffId),
    effective: await tx.listEffectiveTermsConfirmations(ctx.staff.staffId),
    tasks: await tx.listTermsTasks(ctx.staff.staffId),
    people: await peopleOf(tx, ctx),
  }));
  const entries = entryRows(today, data.effective, data.all);
  const page = termsPage({
    ctx,
    entries,
    tasks: data.tasks,
    people: data.people,
    ...(banner ? { banner } : {}),
  });
  return env.send(reply, status, page);
}

/** The signed-in person if they may use this page; otherwise the refusal has been sent. */
async function termsCtx(
  env: AdminEnv,
  req: FastifyRequest,
  reply: FastifyReply,
): Promise<Ctx | null> {
  const ctx = await env.guard(req, reply);
  if (ctx === null) return null;
  if (!(await mayConfirm(env, ctx))) {
    env.deny(reply, 403);
    return null;
  }
  return ctx;
}

async function getTerms(env: AdminEnv, req: FastifyRequest, reply: FastifyReply) {
  const ctx = await termsCtx(env, req, reply);
  if (ctx === null) return reply;
  return renderPage(env, ctx, reply, 200);
}

/** One action behind a fresh key touch. `bind` is what the assertion's challenge is tied to. */
interface StepUp<B> {
  readonly name: string;
  readonly adminOnly: boolean;
  readonly parse: (body: unknown) => B | null;
  /** A status to refuse with before any challenge is issued or any action runs. */
  readonly refuse: (b: B) => number | null;
  readonly bind: (b: B) => string;
  readonly run: (tx: StaffTx, actor: string, b: B) => Promise<unknown>;
}

async function stepUpAllowed(env: AdminEnv, ctx: Ctx, adminOnly: boolean): Promise<boolean> {
  return adminOnly ? ctx.staff.role === 'admin' : mayConfirm(env, ctx);
}

async function stepUpOptions<B>(
  s: StepUp<B>,
  env: AdminEnv,
  req: FastifyRequest,
  reply: FastifyReply,
) {
  const { deps, staffTx, refresh, context, csrfOk, jsonErr } = env;
  const ctx = await context(req, 'full');
  if (ctx === null || !csrfOk(req, ctx.session)) return jsonErr(reply, 401);
  if (!(await stepUpAllowed(env, ctx, s.adminOnly))) return jsonErr(reply, 403);
  const b = s.parse(req.body);
  if (b === null) return jsonErr(reply, 400);
  const refusal = s.refuse(b);
  if (refusal !== null) return jsonErr(reply, refusal);
  const keys = await staffTx((tx) => tx.keys(ctx.staff.staffId));
  if (keys.length === 0) return jsonErr(reply, 409);
  const { options, challenge } = await deps.webauthn.authenticationOptions(keys);
  refresh(reply, { ...ctx.session, challenge, challengeFor: tied(s.bind(b)) });
  return { options };
}

async function stepUpVerify<B>(
  s: StepUp<B>,
  env: AdminEnv,
  req: FastifyRequest,
  reply: FastifyReply,
) {
  const { deps, staffTx, refresh, context, csrfOk, jsonErr } = env;
  const ctx = await context(req, 'full');
  if (ctx === null || !csrfOk(req, ctx.session)) return jsonErr(reply, 401);
  const { challenge, challengeFor } = ctx.session;
  // Single use and tied to one action: cleared whatever happens next.
  refresh(reply, withoutCeremony(ctx.session));
  if (!(await stepUpAllowed(env, ctx, s.adminOnly))) return jsonErr(reply, 403);
  const b = s.parse(req.body);
  const response = WithResponse.safeParse(req.body);
  if (b === null || !response.success || challenge === undefined) return jsonErr(reply, 400);
  const refusal = s.refuse(b);
  if (refusal !== null) return jsonErr(reply, refusal);
  if (challengeFor !== tied(s.bind(b))) return jsonErr(reply, 400);
  const keys = await staffTx((tx) => tx.keys(ctx.staff.staffId));
  const result = await deps.webauthn.verifyAuthentication(response.data.response, challenge, keys);
  if (!result.ok) {
    await staffTx((tx) =>
      tx.record(ctx.staff.staffId, 'staff.sign_in_failed', `reason=${s.name}_assertion`),
    );
    return jsonErr(reply, 403);
  }
  const advanced = await staffTx((tx) => tx.advanceCounter(result.credentialId, result.newCounter));
  if (!advanced) return jsonErr(reply, 403);
  try {
    // The actor is the session's staff id. Nothing from the body can name another.
    await staffTx((tx) => s.run(tx, ctx.staff.staffId, b));
  } catch (e) {
    return jsonErr(reply, statusOf(e));
  }
  return { ok: true };
}

interface ConfirmArgs {
  readonly system: z.infer<typeof HiringSystemSchema>;
  readonly employer: string | null;
  readonly capacity: 'owner' | 'counsel';
  readonly evidence: string;
  readonly entryHash: string;
  /** Computed here from the deployed register, never taken from the request. */
  readonly hash: string;
}

const CONFIRM: StepUp<ConfirmArgs> = {
  name: 'terms_confirm',
  adminOnly: false,
  parse(body) {
    const p = ConfirmBody.safeParse(body);
    if (!p.success) return null;
    const entry = findEntry(p.data.system, p.data.employer);
    if (entry === undefined) return null;
    return { ...p.data, hash: entryContentHash(entry) };
  },
  // The page showed one hash; if the deployed register has moved on since, nothing is confirmed.
  refuse: (b) => (b.entryHash !== b.hash ? 409 : null),
  bind: (b) => `terms-confirm:${b.system}:${b.employer ?? '-'}:${b.hash}:${b.capacity}`,
  run: (tx, actor, b) =>
    tx.confirmTerms(actor, {
      system: b.system,
      employer: b.employer,
      entryHash: b.hash,
      registerVersion: TERMS_REGISTER_VERSION,
      capacity: b.capacity,
      evidence: b.evidence,
    }),
};

const GRANT: StepUp<z.infer<typeof GrantBody>> = {
  name: 'terms_grant',
  adminOnly: true,
  parse: (body) => {
    const p = GrantBody.safeParse(body);
    return p.success ? p.data : null;
  },
  refuse: () => null,
  bind: (b) => `terms-grant:${b.target}:${String(b.on)}`,
  run: (tx, actor, b) => tx.grantTermsConfirmer(actor, b.target, b.on),
};

async function postTermsWithdraw(env: AdminEnv, req: FastifyRequest, reply: FastifyReply) {
  const ctx = await termsCtx(env, req, reply);
  if (ctx === null) return reply;
  const body = WithdrawBody.safeParse(req.body);
  if (!env.csrfOk(req, ctx.session) || !body.success) return env.deny(reply, 400);
  try {
    await env.staffTx((tx) => tx.withdrawTerms(ctx.staff.staffId, body.data.id));
  } catch (e) {
    return env.deny(reply, statusOf(e));
  }
  return renderPage(env, ctx, reply, 200, html`<p class="ok">Confirmation withdrawn.</p>`);
}

async function postTermsTasksClose(env: AdminEnv, req: FastifyRequest, reply: FastifyReply) {
  const ctx = await termsCtx(env, req, reply);
  if (ctx === null) return reply;
  const body = CloseBody.safeParse(req.body);
  if (!env.csrfOk(req, ctx.session) || !body.success) return env.deny(reply, 400);
  try {
    await env.staffTx((tx) => tx.closeTermsTask(ctx.staff.staffId, body.data.id, body.data.note));
  } catch (e) {
    return env.deny(reply, statusOf(e));
  }
  return renderPage(
    env,
    ctx,
    reply,
    200,
    html`<p class="ok">Task closed. Nothing in the register changed.</p>`,
  );
}

export function registerTerms(app: FastifyInstance, env: AdminEnv): void {
  const limited = { config: { rateLimit: { max: 10, timeWindow: '1 minute' } } };
  app.get('/terms', (req, reply) => getTerms(env, req, reply));
  app.post('/terms/withdraw', (req, reply) => postTermsWithdraw(env, req, reply));
  app.post('/terms/tasks/close', (req, reply) => postTermsTasksClose(env, req, reply));
  app.post('/terms/confirm/options', (req, reply) => stepUpOptions(CONFIRM, env, req, reply));
  app.post('/terms/confirm/verify', limited, (req, reply) =>
    stepUpVerify(CONFIRM, env, req, reply),
  );
  app.post('/terms/grant/options', (req, reply) => stepUpOptions(GRANT, env, req, reply));
  app.post('/terms/grant/verify', limited, (req, reply) => stepUpVerify(GRANT, env, req, reply));
}
