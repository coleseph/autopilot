/**
 * The Question Intent Library seed (T-728 gap): writes the taxonomy to `question_intents` and
 * `intent_lexicon` in the `intent_catalog` system scope, which only the worker role can enter. It
 * runs as the scheduled job `intents.seed_catalog` in the general service, so a fresh database has a
 * catalog within a minute of the first deploy and a taxonomy version bump lands on the next run.
 * Idempotent: a (key, version) row that exists is left alone, so a re-run, or two tasks racing, writes
 * nothing twice. The migrate task cannot do this: its login has no write grant on the catalog.
 */
import type { DataAccess } from '@autopilot/db';
import { seedIntentCatalog } from '@autopilot/intents';
import { currentTraceId } from '@autopilot/observability';
import { randomUUID } from 'node:crypto';

export interface IntentSeedSummary {
  /** Intent versions written by this run (0 once the catalog is current). */
  readonly inserted: number;
}

export async function runIntentSeed(deps: {
  readonly data: DataAccess;
  readonly onSeeded?: (summary: IntentSeedSummary) => void;
}): Promise<IntentSeedSummary> {
  const inserted = await seedIntentCatalog(deps.data, {
    traceId: currentTraceId() ?? randomUUID(),
  });
  const summary = { inserted };
  deps.onSeeded?.(summary);
  return summary;
}
