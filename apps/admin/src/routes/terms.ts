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
import { HiringSystemSchema, PersonSendsSystemSchema } from '@autopilot/contracts';
import {
  FILL_TERMS_REGISTER_VERSION,
  TERMS_REGISTER_VERSION,
  entryContentHash,
  fillEntryContentHash,
} from '@autopilot/core';
import type { StaffTx } from '@autopilot/db/support';
import { type FastifyInstance, type FastifyReply, type FastifyRequest } from 'fastify';
import { z } from 'zod';
import { fillEntryRows, findFillEntry } from '../fill-model.js';
import { html, type Raw } from '../html.js';
import { entryRows, findEntry } from '../terms-model.js';
import type { AdminEnv, Ctx } from './env.js';
import { statusOf, stepUpOptions, stepUpVerify, type StepUp } from './step-up.js';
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
const FillConfirmBody = z.object({
  system: PersonSendsSystemSchema,
  capacity: z.enum(['owner', 'counsel']),
  evidence: z.string().trim().min(1).max(500),
  /** What the page showed; compared with the deployed fill register's hash, never used as the hash. */
  entryHash: z.string().regex(HASH),
});
const GrantBody = z.object({ target: z.uuid(), on: z.boolean() });
const WithdrawBody = z.object({ id: z.uuid(), _csrf: z.string() });
const CloseBody = z.object({
  id: z.uuid(),
  note: z.string().trim().min(10).max(500),
  _csrf: z.string(),
});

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
    fillSwitches: await tx.listFillSwitches(ctx.staff.staffId),
  }));
  const entries = entryRows(today, data.effective, data.all);
  const page = termsPage({
    ctx,
    entries,
    tasks: data.tasks,
    fillEntries: fillEntryRows(data.all),
    fillSwitches: data.fillSwitches,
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
  allowed: mayConfirm,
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
  async run(tx, actor, b) {
    await tx.confirmTerms(actor, {
      system: b.system,
      employer: b.employer,
      entryHash: b.hash,
      registerVersion: TERMS_REGISTER_VERSION,
      capacity: b.capacity,
      evidence: b.evidence,
    });
    return undefined;
  },
};

type FillConfirmArgs = z.infer<typeof FillConfirmBody> & { readonly hash: string };

/**
 * T-754: confirming one entry of the fill register. The same rules as a send confirmation, and a
 * different binding, so a key touch for a send entry can never confirm a fill entry or the reverse.
 * It confirms words only: no switch moves here.
 */
const FILL_CONFIRM: StepUp<FillConfirmArgs> = {
  name: 'fill_terms_confirm',
  allowed: mayConfirm,
  parse(body) {
    const p = FillConfirmBody.safeParse(body);
    if (!p.success) return null;
    const entry = findFillEntry(p.data.system);
    if (entry === undefined) return null;
    return { ...p.data, hash: fillEntryContentHash(entry) };
  },
  refuse: (b) => (b.entryHash !== b.hash ? 409 : null),
  bind: (b) => `fill-terms-confirm:${b.system}:${b.hash}:${b.capacity}`,
  async run(tx, actor, b) {
    await tx.confirmFillTerms(actor, {
      system: b.system,
      entryHash: b.hash,
      registerVersion: FILL_TERMS_REGISTER_VERSION,
      capacity: b.capacity,
      evidence: b.evidence,
    });
    return undefined;
  },
};

const GRANT: StepUp<z.infer<typeof GrantBody>> = {
  name: 'terms_grant',
  allowed: (_env, ctx) => ctx.staff.role === 'admin',
  parse: (body) => {
    const p = GrantBody.safeParse(body);
    return p.success ? p.data : null;
  },
  refuse: () => null,
  bind: (b) => `terms-grant:${b.target}:${String(b.on)}`,
  async run(tx, actor, b) {
    await tx.grantTermsConfirmer(actor, b.target, b.on);
    return undefined;
  },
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
  app.post('/terms/fill/confirm/options', (req, reply) =>
    stepUpOptions(FILL_CONFIRM, env, req, reply),
  );
  app.post('/terms/fill/confirm/verify', limited, (req, reply) =>
    stepUpVerify(FILL_CONFIRM, env, req, reply),
  );
  app.post('/terms/grant/options', (req, reply) => stepUpOptions(GRANT, env, req, reply));
  app.post('/terms/grant/verify', limited, (req, reply) => stepUpVerify(GRANT, env, req, reply));
}
