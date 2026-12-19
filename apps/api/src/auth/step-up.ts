/**
 * Step-up MFA (T-103 section 1 and 6). A route passes only when the sign-in is
 * fresh AND there is a grant for this session AND the grant is fresh. The grant
 * is minted by a passkey re-authentication (user verification counts as the
 * second factor) or by a verified TOTP challenge. maxAge=0 alone is never enough.
 */
import { randomBytes } from 'node:crypto';
import { AppError, STEP_UP_MAX_AGE_S, type StepUpMethod } from '@autopilot/contracts';
import { COOKIE, signPayload, verifyPayload, type SetCookie } from './cookies.js';
import { assertNotLocked, recordFailure, RULES } from './lockout.js';
import type { AuthServices } from './services.js';

export interface Grant {
  readonly sid: string;
  readonly userId: string;
  readonly method: StepUpMethod;
  readonly iat: number;
}

export type GuardResult = 'pass' | 'required' | 'grant_mismatch';

/** The truth table of design section 6 as a pure function. Times are seconds since epoch. */
export function stepUpGuard(input: {
  nowS: number;
  authTime: number | undefined;
  sid: string | undefined;
  grant: Grant | undefined;
}): GuardResult {
  const { nowS, authTime, sid, grant } = input;
  if (authTime === undefined || nowS - authTime > STEP_UP_MAX_AGE_S) return 'required';
  if (!grant) return 'required';
  if (grant.sid !== sid) return 'grant_mismatch';
  return nowS - grant.iat > STEP_UP_MAX_AGE_S ? 'required' : 'pass';
}

export function mintGrantCookie(s: AuthServices, grant: Grant): SetCookie {
  return {
    name: COOKIE.stepUp,
    value: signPayload(s.secrets.grantKey, grant),
    options: { maxAgeSeconds: STEP_UP_MAX_AGE_S },
  };
}

export function readGrant(s: AuthServices, cookieValue: string | undefined): Grant | null {
  const grant = verifyPayload<Grant>(s.secrets.grantKey, cookieValue);
  if (!grant || typeof grant.sid !== 'string' || typeof grant.iat !== 'number') return null;
  return grant;
}

const CHALLENGE_TTL_S = 300;
const MAX_ATTEMPTS_PER_CHALLENGE = 5;

interface ChallengeRecord {
  readonly sid: string;
  readonly userId: string;
  readonly providerChallengeId: string;
}

export interface StepUpActor {
  readonly userId: string;
  readonly sid: string;
  readonly idpUserId: string;
  readonly authTime: number | undefined;
}

const enroll = () =>
  new AppError('step_up_required', 'Add a second factor first', [
    { path: 'factor', code: 'enroll_factor' },
  ]);

/** Starts a TOTP challenge for a fresh sign-in. Fails closed when the user has no TOTP factor. */
export async function startChallenge(s: AuthServices, actor: StepUpActor): Promise<string> {
  const nowS = Math.floor(s.now() / 1000);
  if (actor.authTime === undefined || nowS - actor.authTime > STEP_UP_MAX_AGE_S) {
    throw new AppError('step_up_required', 'Recent authentication required');
  }
  const [factor] = await s.provider.listTotpFactors(actor.idpUserId);
  if (!factor) throw enroll();
  const { challengeId: providerChallengeId } = await s.provider.challenge(factor.id);
  const challengeId = randomBytes(18).toString('base64url');
  const record: ChallengeRecord = { sid: actor.sid, userId: actor.userId, providerChallengeId };
  await s.kv.set(`su:ch:${challengeId}`, JSON.stringify(record), CHALLENGE_TTL_S);
  return challengeId;
}

/** Verifies a code. Returns the grant cookie to set; throws invalid_request without saying which part failed. */
export async function verifyChallenge(
  s: AuthServices,
  actor: StepUpActor,
  challengeId: string,
  code: string,
  traceId: string,
): Promise<SetCookie> {
  const fail = async (detail: string): Promise<never> => {
    await s.audit.record({
      name: 'auth.step_up.failure',
      userId: actor.userId,
      traceId,
      subjectId: actor.sid,
      outcome: 'denied',
      detail,
    });
    throw new AppError('invalid_request', 'Verification failed');
  };
  await assertNotLocked(s, RULES.stepUpVerify, actor.userId);
  const raw = await s.kv.get(`su:ch:${challengeId}`);
  const record = raw ? (JSON.parse(raw) as ChallengeRecord) : null;
  if (!record || record.sid !== actor.sid || record.userId !== actor.userId) {
    return fail('unknown_challenge');
  }
  if ((await s.kv.incr(`su:att:${challengeId}`, CHALLENGE_TTL_S)) > MAX_ATTEMPTS_PER_CHALLENGE) {
    await s.kv.delete(`su:ch:${challengeId}`);
    return fail('too_many_attempts');
  }
  if (!(await s.provider.verifyChallenge(record.providerChallengeId, code))) {
    await recordFailure(s, RULES.stepUpVerify, actor.userId, (seconds) =>
      s.audit.record({
        name: 'auth.lockout',
        userId: actor.userId,
        traceId,
        outcome: 'denied',
        detail: `step_up_verify:${String(seconds)}s`,
      }),
    );
    return fail('bad_code');
  }
  await s.kv.delete(`su:ch:${challengeId}`);
  await s.audit.record({
    name: 'auth.step_up.success',
    userId: actor.userId,
    traceId,
    subjectId: actor.sid,
    outcome: 'ok',
    detail: 'totp',
  });
  return mintGrantCookie(s, {
    sid: actor.sid,
    userId: actor.userId,
    method: 'totp',
    iat: Math.floor(s.now() / 1000),
  });
}

export { enroll as enrollFactorError };
