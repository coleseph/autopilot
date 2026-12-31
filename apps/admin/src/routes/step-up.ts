/**
 * One console action behind a fresh hardware-key touch (T-953 D4, T-968 section 5). The challenge is
 * tied to the action and everything the page showed, so a touch for one thing cannot authorise another.
 * The acting person is always the signed-in staff member. Split out of terms.ts (T-968).
 */
import { createHash } from 'node:crypto';
import type { StaffTx } from '@autopilot/db/support';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type { AdminEnv, Ctx } from './env.js';
import { WithResponse, withoutCeremony } from './util.js';

/** The session keeps at most 80 characters of what a challenge is for, so the binding is hashed down to a tag. */
const tied = (binding: string): string =>
  `act:${createHash('sha256').update(binding).digest('hex').slice(0, 48)}`;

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
export const statusOf = (e: unknown): number => STATUS_OF[pgCode(e) ?? ''] ?? 403;

/** One action behind a fresh key touch. `bind` is what the assertion's challenge is tied to. */
export interface StepUp<B> {
  readonly name: string;
  readonly allowed: (env: AdminEnv, ctx: Ctx) => Promise<boolean>;
  readonly parse: (body: unknown) => B | null;
  /** A status to refuse with before any challenge is issued or any action runs. */
  readonly refuse: (b: B) => number | null;
  readonly bind: (b: B) => string;
  /** May return a number: the status to answer with when the action was refused. */
  readonly run: (tx: StaffTx, actor: string, b: B) => Promise<unknown>;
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
  if (!(await s.allowed(env, ctx))) return jsonErr(reply, 403);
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
  if (!(await s.allowed(env, ctx))) return jsonErr(reply, 403);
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
  let refused: unknown;
  try {
    // The actor is the session's staff id. Nothing from the body can name another.
    refused = await staffTx((tx) => s.run(tx, ctx.staff.staffId, b));
  } catch (e) {
    return jsonErr(reply, statusOf(e));
  }
  return typeof refused === 'number' ? jsonErr(reply, refused) : { ok: true };
}

export const adminOnly = (_env: AdminEnv, ctx: Ctx): Promise<boolean> =>
  Promise.resolve(ctx.staff.role === 'admin');

export function registerStepUp<B>(
  app: FastifyInstance,
  env: AdminEnv,
  prefix: string,
  s: StepUp<B>,
): void {
  const limited = { config: { rateLimit: { max: 10, timeWindow: '1 minute' } } };
  app.post(`${prefix}/options`, (req, reply) => stepUpOptions(s, env, req, reply));
  app.post(`${prefix}/verify`, limited, (req, reply) => stepUpVerify(s, env, req, reply));
}
