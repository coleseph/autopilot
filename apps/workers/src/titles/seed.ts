/**
 * The job title catalog seed (T-989): the scheduled job `titles.seed_catalog` in the general service
 * loads the curated list, so a fresh database can answer the title search in the first steps within a
 * minute of the first deploy. It writes only rows that differ, so a run against a current catalog
 * changes nothing, and it never deletes: titles loaded by the O*NET import (an operator command,
 * `pnpm --filter @autopilot/db seed:titles --onet-dir <dir>`) stay.
 */
import type { ImportResult } from '@autopilot/db';

export async function runTitleSeed(deps: {
  readonly load: () => Promise<ImportResult>;
}): Promise<ImportResult> {
  return deps.load();
}
