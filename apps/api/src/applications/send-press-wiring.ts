/**
 * Production wiring of the Send press (T-1011): Send is offered only where the runner's T-959
 * switch is open for the person and automatic sending is not stopped. Both are read in the
 * request's own transaction; a read error is handled by the caller as closed and stopped.
 */
import { SEND_ATS, sendRouteAllows, type SendAts, type Tx } from '@autopilot/db';
import type { UserTx } from '../deps';
import type { SendPressDeps } from './send-press';

export function sendPressDeps(
  autoKilled: (tx: UserTx) => Promise<boolean>,
  allowFixtureHosts: boolean,
): SendPressDeps {
  return {
    runnerOpen: async (tx: Tx, ats: string) =>
      (SEND_ATS as readonly string[]).includes(ats) &&
      (await sendRouteAllows(tx, ats as SendAts, 'runner')).allowed,
    autoKilled: (tx: Tx) => autoKilled(tx),
    allowFixtureHosts,
  };
}
