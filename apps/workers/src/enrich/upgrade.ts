/**
 * Profile upgrade (T-713 section 4.3, AC 3): before a profile's matches are refreshed, the open
 * basic jobs of its target titles get the model enrichment, up to UPGRADE_SYNC_CAP, so the first
 * match list has no gap. Jobs past the cap stay basic and come in on the next refresh (the batch
 * path of design section 5 is a later part). Basic jobs are never scored: match queries read
 * `enrich_level = 'full'` only.
 */
import { UPGRADE_SYNC_CAP, markBasicForUpgrade } from '@autopilot/db';
import { currentTraceId } from '@autopilot/observability';
import { randomUUID } from 'node:crypto';
import { runEnrichPass, type EnrichDeps } from './pass.js';

export interface UpgradeSummary {
  /** Basic jobs put back to pending for this profile. */
  readonly marked: number;
  /** Of those, written at the full level. */
  readonly upgraded: number;
  /** A spent budget stopped the upgrade; the jobs stay basic and the next refresh retries. */
  readonly budgetExhausted: boolean;
}

export async function upgradeForProfile(
  deps: EnrichDeps,
  titleIds: readonly string[],
  cap: number = UPGRADE_SYNC_CAP,
): Promise<UpgradeSummary> {
  const ids = await deps.data.withSystemTx(
    {
      scope: 'discovery',
      reason: 'mark basic jobs for profile upgrade',
      traceId: currentTraceId() ?? randomUUID(),
    },
    (tx) => markBasicForUpgrade(tx, titleIds, cap),
  );
  if (ids.length === 0) return { marked: 0, upgraded: 0, budgetExhausted: false };
  const s = await runEnrichPass(deps, {
    only: ids,
    limit: ids.length,
    extraDemandTitleIds: titleIds,
  });
  return {
    marked: ids.length,
    upgraded: s.enriched - s.basic,
    budgetExhausted: s.budgetExhausted,
  };
}
