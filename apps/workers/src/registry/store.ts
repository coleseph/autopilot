/** The user-added-company store on the worker role (T-304), apart from the jobs that use it. */
import { countCompaniesAddedBy, upsertBoards, type DataAccess, type Tx } from '@autopilot/db';
import { currentOrigin } from '@autopilot/observability';
import { normalizeCompanyName, type RegistryStore } from '@autopilot/sources';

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
