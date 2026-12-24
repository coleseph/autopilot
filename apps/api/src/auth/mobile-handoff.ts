/**
 * T-901 section 2.3, built in T-902: a web session that a phone hand-off created is ended once the
 * hand-off code is issued, so nothing is left signed in inside an Android Custom Tab. A provider
 * failure never costs the app its code: the cookies are cleared anyway and the failure is audited,
 * so the leftover provider session is visible and still dies at its idle limit.
 */
import type { Principal } from '../deps';
import type { AuthServices } from './services.js';
import type { StepUpActor } from './step-up.js';
import { clearSessionCookies } from './web-session.js';

interface HandoffCtx {
  readonly principal: Principal | null;
  readonly traceId: string;
  readonly setCookie: (n: string, v: string, o?: { maxAgeSeconds?: number }) => void;
}

/** Runs after the code is minted; never throws, so the code always reaches the app. */
export async function endHandoffSession(
  s: AuthServices,
  ctx: HandoffCtx,
  actor: StepUpActor,
): Promise<void> {
  const ended = ctx.principal?.mobileFlow === true;
  let revoked = true;
  if (ended) {
    for (const c of clearSessionCookies()) ctx.setCookie(c.name, c.value, c.options);
    revoked = await s.provider.revokeSession(actor.sid).then(
      () => true,
      () => false,
    );
  }
  await s.audit.record({
    name: !ended
      ? 'auth.mobile.flow_session_kept'
      : revoked
        ? 'auth.mobile.flow_session_ended'
        : 'auth.mobile.flow_session_end_failed',
    userId: actor.userId,
    traceId: ctx.traceId,
    subjectId: actor.sid,
    outcome: revoked ? 'ok' : 'error',
  });
}

/**
 * A step-up re-auth inside a hand-off session replaces that session; its cookie is already gone,
 * so end it at the provider too. A failure is audited and does not fail the sign-in.
 */
export async function endReplacedHandoffSession(
  s: AuthServices,
  input: { readonly userId: string; readonly replacedSid: string; readonly traceId: string },
): Promise<void> {
  const revoked = await s.provider.revokeSession(input.replacedSid).then(
    () => true,
    () => false,
  );
  if (revoked) return;
  await s.audit.record({
    name: 'auth.mobile.flow_session_end_failed',
    userId: input.userId,
    traceId: input.traceId,
    subjectId: input.replacedSid,
    outcome: 'error',
  });
}
