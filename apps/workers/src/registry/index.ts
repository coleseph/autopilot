/**
 * Registry jobs for the workers app (T-304): directory seeding, board health passes and the
 * user-added-company store. Network work happens outside any transaction: claim, probe, record.
 */
import {
  claimBoardsForHealthProbe,
  countCompaniesAddedBy,
  recordHealthProbe,
  upsertBoards,
  type DataAccess,
  type ProbeOutcome,
  type Tx,
} from '@autopilot/db';
import {
  normalizeCompanyName,
  probeBoard,
  type Fetcher,
  type RegistryStore,
} from '@autopilot/sources';

import { currentOrigin } from '@autopilot/observability';
function sys<T>(data: DataAccess, reason: string, fn: (tx: Tx) => Promise<T>): Promise<T> {
  return data.withSystemTx({ scope: 'discovery', reason, trace: currentOrigin() }, fn);
}

export function dbRegistryStore(data: DataAccess): RegistryStore {
  return {
    upsertBoards: (inputs) =>
      sys(data, 'upsert company boards', (tx) =>
        upsertBoards(
          tx,
          inputs.map((i) => ({ ...i, normalizedName: normalizeCompanyName(i.company) })),
        ),
      ),
    countAddedBy: (userId) =>
      sys(data, 'count user-added companies', (tx) => countCompaniesAddedBy(tx, userId)),
  };
}

export interface HealthPassSummary {
  readonly probed: number;
  readonly ok: number;
  readonly gone: number;
  readonly errors: number;
  readonly unsupported: number;
}

/**
 * Probes up to `limit` boards that discovery has not scheduled (never checked, failing or
 * unsupported) and records each result. The claim stamps last_checked_at, so concurrent workers
 * skip the same boards, and it leaves a board with a due time to discovery; retirement happens
 * inside recordHealthProbe.
 */
export async function runHealthPass(
  data: DataAccess,
  fetcher: Fetcher,
  limit = 200,
  signal?: AbortSignal,
): Promise<HealthPassSummary> {
  const due = await sys(data, 'claim boards for health probe', (tx) =>
    claimBoardsForHealthProbe(tx, limit),
  );
  let ok = 0;
  let gone = 0;
  let errors = 0;
  let unsupported = 0;
  for (const board of due) {
    const outcome = await probeBoard(fetcher, board, signal);
    if (outcome.kind === 'unsupported') {
      unsupported += 1;
      continue;
    }
    const record: ProbeOutcome = outcome.kind === 'error' ? { kind: 'error' } : outcome;
    if (outcome.kind === 'ok' || outcome.kind === 'not_modified') ok += 1;
    else if (outcome.kind === 'gone') gone += 1;
    else errors += 1;
    await sys(data, 'record board health', (tx) => recordHealthProbe(tx, board.id, record));
  }
  return { probed: due.length, ok, gone, errors, unsupported };
}
