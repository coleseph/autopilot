/**
 * The every-minute sweep of expired candidate visibility (T-975 part 3, docs/design/T-975.md D5).
 * One system transaction in the `visibility_expire` scope deletes every expired card and marks the
 * candidates' rows expired. An expired card already stops showing in a search at read time, so the
 * sweep only removes what is left. The longest lag between `expires_at` and the sweep goes to the
 * log and the metric; an alarm fires above 120 seconds.
 */
import { expireCards, type DataAccess, type ExpiryReport } from '@autopilot/db';
import { currentOrigin } from '@autopilot/observability';

/** The alarm line from the design: a card must not outlive its end by more than two minutes. */
export const EXPIRY_LAG_ALARM_SECONDS = 120;

export interface ExpireResult extends ExpiryReport {
  readonly lagAlarm: boolean;
}

export async function runVisibilityExpire(deps: {
  readonly data: DataAccess;
  readonly onLag?: (seconds: number) => void;
}): Promise<ExpireResult> {
  const report = await deps.data.withSystemTx(
    {
      scope: 'visibility_expire',
      reason: 'remove expired candidate cards',
      trace: currentOrigin(),
    },
    (tx) => expireCards(tx),
  );
  deps.onLag?.(report.lagSeconds);
  return { ...report, lagAlarm: report.lagSeconds > EXPIRY_LAG_ALARM_SECONDS };
}
