/** The start page's service as the API process runs it: the database count and, when there is one, the model (T-865, T-866). */
import type { Gateway } from '@autopilot/llm-gateway';
import { buildStart } from './build.js';
import { databaseSearch } from './search-db.js';

type Deps = Parameters<typeof buildStart>[0];

export function buildLiveStart(
  data: Deps['data'],
  kv: Deps['kv'],
  logger: Deps['logger'],
  limits: Deps['limits'],
  gateway?: Pick<Gateway, 'run'>,
): ReturnType<typeof buildStart> {
  return buildStart({
    data,
    kv,
    limits,
    logger,
    search: databaseSearch({ data, kv, logger }),
    ...(gateway ? { gateway } : {}),
  });
}
