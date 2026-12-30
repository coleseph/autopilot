/**
 * The phone's Gmail connect flow on the API (T-926, docs/design/T-926.md). A flow can be finished
 * only by the phone that started it, through the browser it opened: the ticket is single use, the
 * browser must present the flow cookie the web hand-off set, and the app finishes with its pairing
 * and PKCE verifier. The code goes browser, web server, API; the phone never sees it.
 */
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { AppError, type AuditReason } from '@autopilot/contracts';
import type { DataAccess } from '@autopilot/db';
import { writeAudit, type Logger } from '@autopilot/observability';
import * as z from 'zod/v4';
import type { GmailStatusView, GoogleOAuth } from './types.js';

/** The slice of the KV store this flow uses. */
export interface MobileFlowStore {
  get(key: string): Promise<string | null>;
  set(key: string, value: string, ttlSeconds: number): Promise<void>;
  setNx(key: string, value: string, ttlSeconds: number): Promise<boolean>;
  delete(key: string): Promise<void>;
  take(key: string): Promise<string | null>;
}

export interface MobileConnectDeps {
  readonly data: DataAccess;
  readonly oauth: Pick<GoogleOAuth, 'authorizationUrl'>;
  readonly store: MobileFlowStore;
  /** The web origin the app opens (`https://<app host>`). */
  readonly appOrigin: string;
  readonly logger?: Logger | undefined;
}

type Finish = (userId: string, code: string, verifier: string) => Promise<GmailStatusView>;
type Status = (userId: string) => Promise<GmailStatusView>;
export type MobileResult = GmailStatusView & { readonly declined: boolean };

const STATE_TTL_S = 600;
const TICKET_TTL_S = 120;
const STASH_TTL_S = 120;
const b64url = (b: Buffer) => b.toString('base64url');
const sha256 = (v: string) => createHash('sha256').update(v).digest();
const stateKey = (s: string) => `gmail-oauth:${s}`;
const ticketKey = (t: string) => `gmail-oauth-ticket:${t}`;
const stashKey = (s: string) => `gmail-oauth-stash:${s}`;

const Record_ = z.object({
  userId: z.uuid(),
  verifier: z.string().min(43).max(128),
  client: z.literal('mobile'),
  pairingId: z.string().min(1).max(128),
  challenge: z.string().regex(/^[A-Za-z0-9_-]{43}$/),
  flowCookieHash: z.string().length(43).optional(),
});
type FlowRecord = z.infer<typeof Record_>;
/** What Google returned, with the hash of the one-time return nonce the browser's app link carries. */
const Stash = z.intersection(
  z.union([z.object({ code: z.string().min(1) }), z.object({ declined: z.literal(true) })]),
  z.object({ returnHash: z.string().length(43) }),
);

const refused = () =>
  new AppError('forbidden', 'This Gmail sign-in did not start on this phone. Start again.');

function sameHash(a: Buffer, b: Buffer): boolean {
  return a.length === b.length && timingSafeEqual(a, b);
}

interface Ctx {
  readonly deps: MobileConnectDeps;
  readonly finish: Finish;
  readonly status: Status;
}

type AuditAction =
  'inbox.gmail_connect_started' | 'inbox.gmail_connect_mismatch' | 'inbox.gmail_connect_declined';

async function audit(
  { deps }: Ctx,
  userId: string,
  action: AuditAction,
  reason: AuditReason,
): Promise<void> {
  await deps.data.withUserTx(userId, (tx) =>
    writeAudit(
      tx,
      {
        userId,
        actor: `user:${userId}`,
        action,
        target: { type: 'integration', id: userId },
        reason,
      },
      deps.logger,
    ),
  );
}

async function read(ctx: Ctx, state: string): Promise<FlowRecord | null> {
  const raw = await ctx.deps.store.get(stateKey(state));
  if (raw === null) return null;
  const parsed = Record_.safeParse(JSON.parse(raw) as unknown);
  return parsed.success ? parsed.data : null;
}

async function refuse(ctx: Ctx, rec: FlowRecord, reason: AuditReason): Promise<never> {
  await audit(ctx, rec.userId, 'inbox.gmail_connect_mismatch', reason);
  ctx.deps.logger?.info('gmail mobile connect refused', { userId: rec.userId, outcome: reason });
  throw refused();
}

/** Step 1: the app's request. Returns the hand-off link the app opens in the system browser. */
async function start(
  ctx: Ctx,
  userId: string,
  pairingId: string,
  clientChallenge: string,
): Promise<{ url: string; state: string }> {
  const { store, appOrigin } = ctx.deps;
  const state = `m.${b64url(randomBytes(24))}`;
  const ticket = b64url(randomBytes(24));
  const rec: FlowRecord = {
    userId,
    verifier: b64url(randomBytes(48)),
    client: 'mobile',
    pairingId,
    challenge: clientChallenge,
  };
  await store.set(stateKey(state), JSON.stringify(rec), STATE_TTL_S);
  await store.set(ticketKey(ticket), state, TICKET_TTL_S);
  await audit(ctx, userId, 'inbox.gmail_connect_started', 'client_mobile');
  return { url: `${appOrigin}/m/gmail-start?t=${ticket}`, state };
}

/** Step 2: the web server trades the ticket (once) for Google's URL and the flow cookie. */
async function begin(ctx: Ctx, ticket: string): Promise<{ googleUrl: string; flowCookie: string }> {
  const { store, oauth } = ctx.deps;
  const state = await store.take(ticketKey(ticket));
  const rec = state === null ? null : await read(ctx, state);
  if (state === null || rec === null || rec.flowCookieHash !== undefined)
    throw new AppError('forbidden', 'This link was not started here.');
  const flowCookie = b64url(randomBytes(32));
  await store.set(
    stateKey(state),
    JSON.stringify({ ...rec, flowCookieHash: b64url(sha256(flowCookie)) }),
    STATE_TTL_S,
  );
  const codeChallenge = b64url(sha256(rec.verifier));
  return { googleUrl: oauth.authorizationUrl({ state, codeChallenge }), flowCookie };
}

interface StashInput {
  state: string;
  code?: string | undefined;
  declined?: boolean | undefined;
  flowCookie: string;
}

/**
 * Step 3: the web callback hands over what Google returned, with the browser's flow cookie. Anything
 * but the browser that took the ticket is refused and nothing is stored.
 */
async function stash(ctx: Ctx, input: StashInput): Promise<{ returnNonce: string }> {
  const rec = await read(ctx, input.state);
  if (rec === null) throw refused();
  const cookieHash = Buffer.from(b64url(sha256(input.flowCookie)));
  if (rec.flowCookieHash === undefined || !sameHash(Buffer.from(rec.flowCookieHash), cookieHash))
    return refuse(ctx, rec, 'mismatch_flow_cookie');
  const entry =
    input.declined === true && input.code === undefined
      ? { declined: true }
      : input.code !== undefined && input.declined !== true
        ? { code: input.code }
        : null;
  if (entry === null) throw new AppError('invalid_request', 'Invalid request');
  // The nonce goes only into the app link of the browser that consented, so it reaches the phone
  // that browser belongs to. Only its hash is stored (T-926 D9).
  const returnNonce = b64url(randomBytes(32));
  const value = JSON.stringify({ ...entry, returnHash: b64url(sha256(returnNonce)) });
  // First write wins: a second callback for the same state is dropped.
  if (!(await ctx.deps.store.setNx(stashKey(input.state), value, STASH_TTL_S))) throw refused();
  return { returnNonce };
}

function mismatchOf(
  rec: FlowRecord,
  userId: string,
  pairingId: string,
  verifier: string,
): AuditReason | null {
  if (rec.userId !== userId) return 'mismatch_user';
  if (rec.pairingId !== pairingId) return 'mismatch_pairing';
  if (!sameHash(sha256(verifier), Buffer.from(rec.challenge, 'base64url')))
    return 'mismatch_verifier';
  return null;
}

function returnMatches(stashed: string | null, nonce: string): boolean {
  const parsed = stashed === null ? null : Stash.safeParse(JSON.parse(stashed) as unknown);
  if (parsed === null || !parsed.success) return false;
  return sameHash(Buffer.from(parsed.data.returnHash), Buffer.from(b64url(sha256(nonce))));
}

/** Step 4: the app finishes with its pairing, the PKCE verifier it kept and the return nonce. */
async function complete(
  ctx: Ctx,
  userId: string,
  pairingId: string,
  input: { state: string; clientVerifier: string; returnNonce: string },
): Promise<MobileResult> {
  const { store } = ctx.deps;
  // Look before taking: another signed-in user who learned the state must not burn this flow.
  const rec = await read(ctx, input.state);
  if (rec === null) throw new AppError('forbidden', 'The Gmail sign-in link expired. Start again.');
  const bad = mismatchOf(rec, userId, pairingId, input.clientVerifier);
  if (bad === 'mismatch_user') return refuse(ctx, rec, bad);
  const raw = await store.take(stateKey(input.state));
  const stashed = await store.take(stashKey(input.state));
  if (raw === null) throw new AppError('forbidden', 'The Gmail sign-in link expired. Start again.');
  // A refused finish drops the stashed code unexchanged.
  if (bad !== null) return refuse(ctx, rec, bad);
  if (!returnMatches(stashed, input.returnNonce)) return refuse(ctx, rec, 'mismatch_return');
  const entry = Stash.safeParse(JSON.parse(stashed ?? 'null') as unknown);
  if (!entry.success)
    throw new AppError('forbidden', 'The Gmail sign-in link expired. Start again.');
  if ('declined' in entry.data) {
    await audit(ctx, userId, 'inbox.gmail_connect_declined', 'user_request');
    return { ...(await ctx.status(userId)), declined: true };
  }
  return { ...(await ctx.finish(userId, entry.data.code, rec.verifier)), declined: false };
}

/** The browser session closed with no answer: drop the state and any stash now. */
async function cancel(ctx: Ctx, userId: string, pairingId: string, state: string): Promise<void> {
  const rec = await read(ctx, state);
  if (rec?.userId !== userId || rec.pairingId !== pairingId) return;
  await ctx.deps.store.delete(stateKey(state));
  await ctx.deps.store.delete(stashKey(state));
}

export function createMobileConnect(deps: MobileConnectDeps, finish: Finish, status: Status) {
  const ctx: Ctx = { deps, finish, status };
  return {
    startMobileConnect: (u: string, p: string, c: string) => start(ctx, u, p, c),
    beginFlow: (ticket: string) => begin(ctx, ticket),
    stashCallback: (input: StashInput) => stash(ctx, input),
    completeMobileConnect: (
      u: string,
      p: string,
      i: { state: string; clientVerifier: string; returnNonce: string },
    ) => complete(ctx, u, p, i),
    cancelMobileConnect: (u: string, p: string, state: string) => cancel(ctx, u, p, state),
  };
}
