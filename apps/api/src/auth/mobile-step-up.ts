/**
 * Mobile step-up through the system browser (T-901 section 2.1, docs/design/T-901.md).
 *
 * Passkeys live in WorkOS, so the app cannot prove a fresh second factor itself. Instead:
 * 1. the app gets a single-use ticket bound to its pairing and a PKCE challenge (`startMobileStepUp`);
 * 2. the system browser opens the web step-up page, which re-authenticates as today and then trades
 *    the ticket for a one-time code, only for the ticket's own user (`completeMobileStepUp`);
 * 3. the app exchanges code plus verifier for a grant JWT bound to its pairing (`exchangeMobileStepUp`)
 *    and sends it as `X-AP-Step-Up` on step-up routes, where `readMobileStepUp` checks it.
 *
 * The grant expires STEP_UP_MAX_AGE_S after the browser step-up, never later than the web grant
 * would. The extension has no part in this and still cannot step up (rule 8).
 */
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import {
  AppError,
  MOBILE_STEP_UP_CODE_TTL_S,
  MOBILE_STEP_UP_TICKET_TTL_S,
  STEP_UP_MAX_AGE_S,
  StepUpMethod,
} from '@autopilot/contracts';
import { z } from 'zod';
import { safeEqual } from './cookies.js';
import { signJwt, verifyJwt } from './jwt.js';
import { MOBILE_KIND } from './mobile-tokens.js';
import { MOBILE_STEP_UP_AUDIENCE, type AuthServices } from './services.js';

const sha256b64u = (v: string) => createHash('sha256').update(v).digest('base64url');
const ticketKey = (t: string) => `mstep:t:${sha256b64u(t)}`;
const codeKey = (c: string) => `mstep:c:${sha256b64u(c)}`;

/** KV records are read back through Zod: a malformed one counts as missing. */
const TicketRecord = z.object({ u: z.string(), p: z.string(), c: z.string() }).strict();
type TicketRecord = z.infer<typeof TicketRecord>;

/** Adds the browser step-up: its method, its time, and the web sign-in it rested on. */
const CodeRecord = z
  .object({
    u: z.string(),
    p: z.string(),
    c: z.string(),
    m: StepUpMethod,
    at: z.number().int(),
    auth: z.number().int(),
  })
  .strict();
type CodeRecord = z.infer<typeof CodeRecord>;

function parseRecord<S extends z.ZodType>(schema: S, raw: string | null): z.infer<S> | null {
  if (!raw) return null;
  try {
    const parsed = schema.safeParse(JSON.parse(raw));
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}

/** Step 1 (mobile): a single-use ticket, and the web URL the app opens in the system browser. */
export async function startMobileStepUp(
  s: AuthServices,
  actor: { userId: string; pairingId: string },
  codeChallenge: string,
): Promise<{ url: string; expiresIn: number }> {
  const ticket = randomBytes(32).toString('base64url');
  const record: TicketRecord = { u: actor.userId, p: actor.pairingId, c: codeChallenge };
  await s.kv.set(ticketKey(ticket), JSON.stringify(record), MOBILE_STEP_UP_TICKET_TTL_S);
  // The ticket rides in the fragment, which the browser never sends to a server, so it stays out
  // of web access logs, caches and Referer (T-902).
  const url = new URL('/m/step-up', s.redirectUri);
  url.hash = new URLSearchParams({ t: ticket }).toString();
  return { url: url.href, expiresIn: MOBILE_STEP_UP_TICKET_TTL_S };
}

/**
 * Step 2 (web, after the route's own step-up guard passed): the ticket, once, for a code. A ticket
 * of another user is refused and audited, and no code is minted.
 */
export async function completeMobileStepUp(
  s: AuthServices,
  actor: {
    userId: string;
    authTime: number | undefined;
    stepUp: { method: StepUpMethod; at: number } | undefined;
  },
  input: { ticket: string; redirectUri: string },
  traceId: string,
): Promise<{ code: string; expiresIn: number }> {
  if (!(s.mobileRedirectUris ?? []).includes(input.redirectUri)) {
    throw new AppError('invalid_request', 'Redirect not allowed', [
      { path: 'redirectUri', code: 'not_allowed' },
    ]);
  }
  // The route is a step-up route, so both are present and fresh; checked again, never assumed.
  if (actor.authTime === undefined || !actor.stepUp) {
    throw new AppError('step_up_required', 'Recent authentication required');
  }
  const ticket = parseRecord(TicketRecord, await s.kv.take(ticketKey(input.ticket)));
  if (!ticket) throw new AppError('invalid_request', 'Step-up failed');
  if (ticket.u !== actor.userId) {
    await s.audit.record({
      name: 'auth.mobile.step_up_mismatch',
      userId: ticket.u,
      traceId,
      subjectId: ticket.p,
      outcome: 'denied',
      detail: 'other_user',
    });
    throw new AppError('forbidden', 'Not allowed');
  }
  const code = randomBytes(32).toString('base64url');
  const record: CodeRecord = {
    ...ticket,
    m: actor.stepUp.method,
    at: actor.stepUp.at,
    auth: actor.authTime,
  };
  await s.kv.set(codeKey(code), JSON.stringify(record), MOBILE_STEP_UP_CODE_TTL_S);
  return { code, expiresIn: MOBILE_STEP_UP_CODE_TTL_S };
}

/**
 * Step 3 (mobile): code plus verifier for a grant. The code is single use even when the verifier
 * is wrong, and works only for the pairing that asked for the ticket.
 */
export async function exchangeMobileStepUp(
  s: AuthServices,
  actor: { userId: string; pairingId: string },
  input: { code: string; codeVerifier: string },
  traceId: string,
): Promise<{ grant: string; expiresIn: number }> {
  const rec = parseRecord(CodeRecord, await s.kv.take(codeKey(input.code)));
  if (!rec || !safeEqual(sha256b64u(input.codeVerifier), rec.c)) {
    throw new AppError('invalid_request', 'Step-up failed');
  }
  if (rec.u !== actor.userId || rec.p !== actor.pairingId) {
    await s.audit.record({
      name: 'auth.mobile.step_up_mismatch',
      userId: rec.u,
      traceId,
      subjectId: rec.p,
      outcome: 'denied',
      detail: 'other_pairing',
    });
    throw new AppError('forbidden', 'Not allowed');
  }
  const nowS = Math.floor(s.now() / 1000);
  // Fresh only as long as both the browser step-up and its sign-in are (T-103 section 6).
  const exp = Math.min(rec.at, rec.auth) + STEP_UP_MAX_AGE_S;
  if (exp <= nowS) throw new AppError('step_up_required', 'Recent authentication required');
  const grant = await signJwt(s.signer, {
    iss: MOBILE_KIND.issuer(s),
    aud: MOBILE_STEP_UP_AUDIENCE,
    sub: rec.u,
    pid: rec.p,
    jti: randomUUID(),
    iat: nowS,
    exp,
    amr: rec.m,
    su_at: rec.at,
    auth_time: rec.auth,
  });
  await s.audit.record({
    name: 'auth.mobile.step_up',
    userId: rec.u,
    traceId,
    subjectId: rec.p,
    outcome: 'ok',
    detail: rec.m,
  });
  return { grant, expiresIn: exp - nowS };
}

export type MobileStepUp =
  | { readonly kind: 'none' }
  | { readonly kind: 'mismatch'; readonly jti: string }
  | {
      readonly kind: 'ok';
      readonly authTime: number;
      readonly stepUp: { method: StepUpMethod; at: number };
    };

/**
 * Reads an `X-AP-Step-Up` grant for an already verified mobile principal. `none`: absent, invalid,
 * expired or stale (the route then answers step_up_required). `mismatch`: a genuine grant of another
 * pairing or user. Never throws on attacker input.
 */
/** How long one foreign grant is audited once: its whole possible lifetime. */
const MISMATCH_AUDIT_TTL_S = STEP_UP_MAX_AGE_S;

/**
 * True the first time a foreign grant is seen on this pairing, so a stuck client that keeps
 * resending it writes one audit row, not one per request (watchdog review of #574).
 */
export const firstMismatch = (s: AuthServices, pairingId: string, jti: string) =>
  s.kv.setNx(`mstep:mm:${pairingId}:${jti}`, '1', MISMATCH_AUDIT_TTL_S);

export function readMobileStepUp(
  s: AuthServices,
  grant: string | undefined,
  principal: { userId: string; pairingId: string },
): MobileStepUp {
  if (!grant) return { kind: 'none' };
  const nowS = Math.floor(s.now() / 1000);
  const claims = verifyJwt<Record<string, unknown>>(grant, s.verifierKeys, {
    audience: MOBILE_STEP_UP_AUDIENCE,
    issuer: MOBILE_KIND.issuer(s),
    nowSeconds: nowS,
    leewaySeconds: 0,
  });
  if (!claims) return { kind: 'none' };
  const method = StepUpMethod.safeParse(claims['amr']);
  const at = claims['su_at'];
  const auth = claims['auth_time'];
  if (!method.success || typeof at !== 'number' || typeof auth !== 'number')
    return { kind: 'none' };
  if (claims['sub'] !== principal.userId || claims['pid'] !== principal.pairingId)
    return { kind: 'mismatch', jti: typeof claims['jti'] === 'string' ? claims['jti'] : '' };
  return { kind: 'ok', authTime: auth, stepUp: { method: method.data, at } };
}
