/**
 * Sign-up invitation codes (T-991 AC 5). Only the one staff account named in the deploy
 * configuration may see, create or cancel codes: the admin role alone is not enough, and with no
 * name set nobody can. Creating and cancelling each need a fresh key touch and are audited by the
 * database function. A code is returned once, in the answer to the touch, and never stored.
 *
 * Nothing else in the repository may create a code (AC 7, `invite-callers.test.ts`).
 */
import { randomUUID } from 'node:crypto';
import { inviteHash, newInviteCode } from '@autopilot/db/support';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import type { AdminEnv, Ctx } from './env.js';
import { invitesPage } from './invites-view.js';
import { stepUpOptions, stepUpVerify, type StepUp } from './step-up.js';

const CancelBody = z.object({ id: z.uuid() });

export function mayInvite(env: AdminEnv, ctx: Ctx): boolean {
  const { key, staffEmail } = env.deps.invites ?? {};
  // The identity provider's address, not `ctx.staff.email`: an admin types that one, so a second
  // staff row could carry the named address.
  return (
    key !== undefined &&
    staffEmail !== undefined &&
    ctx.session.verifiedEmail?.toLowerCase() === staffEmail
  );
}

async function getInvites(env: AdminEnv, req: FastifyRequest, reply: FastifyReply) {
  const ctx = await env.guard(req, reply);
  if (ctx === null) return reply;
  if (!mayInvite(env, ctx)) return env.deny(reply, 403);
  const invites = await env.staffTx((tx) => tx.listInvites(ctx.staff.staffId));
  return env.send(reply, 200, invitesPage({ ctx, invites, now: env.now() }));
}

const createStep = (env: AdminEnv): StepUp<true> => ({
  name: 'invite_create',
  allowed: mayInvite,
  parse: () => true,
  bind: () => 'invite-create',
  async run(tx, actor) {
    const key = env.deps.invites?.key;
    if (key === undefined) throw new Error('no invite key');
    const code = newInviteCode();
    const id = randomUUID();
    const expiresAt = await tx.createInvite(actor, { id, codeHash: inviteHash(key, code) });
    return { code, expiresAt: expiresAt.toISOString() };
  },
});

const CANCEL: StepUp<z.infer<typeof CancelBody>> = {
  name: 'invite_cancel',
  allowed: mayInvite,
  parse: (body) => {
    const p = CancelBody.safeParse(body);
    return p.success ? p.data : null;
  },
  bind: (b) => `invite-cancel:${b.id}`,
  async run(tx, actor, b) {
    await tx.cancelInvite(actor, b.id);
    return undefined;
  },
};

export function registerInvites(app: FastifyInstance, env: AdminEnv): void {
  const limited = { config: { rateLimit: { max: 10, timeWindow: '1 minute' } } };
  const create = createStep(env);
  app.get('/invites', (req, reply) => getInvites(env, req, reply));
  app.post('/invites/create/options', (req, reply) => stepUpOptions(create, env, req, reply));
  app.post('/invites/create/verify', limited, (req, reply) =>
    stepUpVerify(create, env, req, reply),
  );
  app.post('/invites/cancel/options', (req, reply) => stepUpOptions(CANCEL, env, req, reply));
  app.post('/invites/cancel/verify', limited, (req, reply) =>
    stepUpVerify(CANCEL, env, req, reply),
  );
}
