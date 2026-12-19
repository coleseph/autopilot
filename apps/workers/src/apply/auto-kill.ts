/**
 * SubmitGate's `autoKilled` for the Auto runner (T-510 CO-8, T-409): reads the global `auto.kill`
 * switch fresh on every gate check, as the user whose application is submitting (the app role can
 * read `feature_flags`; a user override never counts). A read error rejects, and the gate refuses
 * with `kill_switch_unreadable`. Inside an existing user transaction use `isAutoKilled(tx)`.
 */
import type { AutoKillCheck } from '@autopilot/ats-core';
import { isAutoKilled, type DataAccess } from '@autopilot/db';

export function createDbAutoKill(
  data: Pick<DataAccess, 'withUserTx'>,
  userId: string,
): AutoKillCheck {
  return () => data.withUserTx(userId, (tx) => isAutoKilled(tx));
}
