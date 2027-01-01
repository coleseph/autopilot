/**
 * T-829 part 2: for each board retired as gone, look for the employer on the other hiring systems
 * (the same board name, and the links of its careers page) and store what lists jobs as a proposal.
 * Network work happens outside any transaction: claim, search, store. A search that fails for a
 * reason of ours is not retried: the board was stamped, and the proposal list is only a help.
 */
import { addBoardProposals, claimMoveSearches, type DataAccess, type Tx } from '@autopilot/db';
import { currentOrigin } from '@autopilot/observability';
import { findMovedBoards, type ConnectorRegistry, type DiscoveryRuntime } from '@autopilot/sources';
import { jobCheck } from './company-pages.js';

/** Each search costs about six probes and one careers page, so a run takes a few boards. */
export const MOVE_SEARCHES_PER_RUN = 5;

function sys<T>(data: DataAccess, reason: string, fn: (tx: Tx) => Promise<T>): Promise<T> {
  return data.withSystemTx({ scope: 'discovery', reason, trace: currentOrigin() }, fn);
}

export interface MoveSummary {
  readonly searched: number;
  readonly proposed: number;
}

export async function searchMovedBoards(
  data: DataAccess,
  registry: ConnectorRegistry,
  runtime: DiscoveryRuntime,
  signal?: AbortSignal,
): Promise<MoveSummary> {
  const due = await sys(data, 'claim searches for moved boards', (tx) =>
    claimMoveSearches(tx, MOVE_SEARCHES_PER_RUN),
  );
  let proposed = 0;
  for (const search of due) {
    const found = await findMovedBoards(
      { fetcher: runtime.fetcher, robots: runtime.robots, hasJobs: jobCheck(registry, runtime) },
      search,
      signal,
    );
    if (found.length === 0) continue;
    proposed += await sys(data, 'store proposed boards', (tx) =>
      addBoardProposals(tx, search, found),
    );
  }
  return { searched: due.length, proposed };
}
