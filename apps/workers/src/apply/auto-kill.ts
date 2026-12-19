/**
 * The SubmitGate's read of the global `auto.kill` incident switch (T-510 CO-8), for the Auto
 * runner (T-409). Read fresh on every gate check, as the user whose application is submitting
 * (the app role can read `feature_flags`; a user override never counts). A read error rejects,
 * and the gate refuses with `kill_switch_unavailable`.
 */
import type { AutoKillCheck } from '@autopilot/ats-core';
import { anySwitchOn, type DataAccess } from '@autopilot/db';

export function createDbAutoKill(
  data: Pick<DataAccess, 'withUserTx'>,
  userId: string,
): AutoKillCheck {
  return () => data.withUserTx(userId, (tx) => anySwitchOn(tx, ['auto.kill']));
}
