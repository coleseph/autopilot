/**
 * T-831: jobs the vector search found that have only rule-based fields get the model's fields
 * before they are scored, up to RECALL_UPGRADE_CAP a run. The pass runs on exactly the marked jobs
 * with `enrichAll`: the regular pass gives the model's fields only to titles an active profile
 * targets, and a vector hit is usually not one of those, so it would write the job back as it was
 * and the next run would mark it again. Like the profile upgrade (enrich/upgrade.ts) this is not
 * paced; the gateway's daily budget still stops it, and a job it stops at stays rule-based and
 * is tried again on the next run.
 */
import { RECALL_UPGRADE_CAP, markRecalledForUpgrade } from '@autopilot/db';
import { currentOrigin } from '@autopilot/observability';
import { runEnrichPass, type EnrichDeps } from '../enrich/pass.js';
import type { UpgradeSummary } from '../enrich/upgrade.js';

export async function upgradeRecalled(
  deps: EnrichDeps,
  jobIds: readonly string[],
  cap: number = RECALL_UPGRADE_CAP,
): Promise<UpgradeSummary> {
  const ids = await deps.data.withSystemTx(
    {
      scope: 'discovery',
      reason: 'mark recalled rule-only jobs for the model',
      trace: currentOrigin(),
    },
    (tx) => markRecalledForUpgrade(tx, jobIds, cap),
  );
  if (ids.length === 0) return { marked: 0, upgraded: 0, budgetExhausted: false };
  const s = await runEnrichPass(deps, { only: ids, limit: ids.length, enrichAll: true });
  return {
    marked: ids.length,
    upgraded: s.enriched - s.basic,
    budgetExhausted: s.budgetExhausted,
  };
}
