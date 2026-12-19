/**
 * Daily AI opt-out check (T-602 AC 5). Reads the Organization's effective AI services opt-out
 * policy and records `ok` in system_checks('aws_ai_opt_out'). The voice_practice flag is off for
 * everyone unless this check is ok and under 36 hours old, so a policy that is detached, or a
 * check that stops running, turns voice off by itself.
 */
import { recordSystemCheck, type DataAccess } from '@autopilot/db';
import { verifyAiOptOut } from '@autopilot/speech';
import { currentTraceId } from '@autopilot/observability';
import { randomUUID } from 'node:crypto';

export interface OptOutCheckDeps {
  readonly data: DataAccess;
  /** An Organizations client (or a test double). */
  readonly organizations: Parameters<typeof verifyAiOptOut>[0];
}

export async function runOptOutCheck(
  deps: OptOutCheckDeps,
): Promise<{ ok: boolean; reason?: string }> {
  const result = await verifyAiOptOut(deps.organizations);
  await deps.data.withSystemTx(
    {
      scope: 'audio_sweep',
      reason: 'ai opt-out check',
      traceId: currentTraceId() ?? randomUUID(),
    },
    (tx) => recordSystemCheck(tx, 'aws_ai_opt_out', result.ok, result.ok ? null : result.reason),
  );
  return result;
}
