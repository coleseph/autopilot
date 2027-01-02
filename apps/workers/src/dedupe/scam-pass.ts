/**
 * Scam pass (CO-16 part 2, TM-DSC-02). Scores every open posting whose current content has not been
 * scored (new, or edited: the score is keyed to `content_hash`) and flags those at or above the
 * threshold through app_posting_auto_flag, which also takes an earlier flag back when an edited
 * posting scores clean and never flags again content a reviewer already cleared. Runs under system
 * scope `discovery`, like the dedupe pass. Only signal codes are stored, logged and counted.
 */
import {
  applyAutoFlag,
  listScamCandidates,
  markScamScored,
  refreshRolesOfJobs,
  type DataAccess,
} from '@autopilot/db';
import { defineCounter } from '@autopilot/observability';
import { scamScore } from '@autopilot/core';

import { currentOrigin } from '@autopilot/observability';
export const postingAutoFlags = defineCounter({
  name: 'posting.auto_flags',
  description: 'Automatic scam flags by result',
  unit: '1',
  attributes: ['outcome'],
  outcomes: ['flagged', 'unchanged', 'cleared', 'retracted', 'none'],
});

export const postingScamSignals = defineCounter({
  name: 'posting.scam_signals',
  description: 'Scam signals found on flagged postings, by signal',
  unit: '1',
  attributes: ['scam_signal'],
});

export interface ScamPassSummary {
  scored: number;
  flagged: number;
  retracted: number;
}

const BATCH = 200;
const MAX_BATCHES = 20;

export async function runScamPass(
  data: DataAccess,
  options: { batch?: number; maxBatches?: number } = {},
): Promise<ScamPassSummary> {
  const summary: ScamPassSummary = { scored: 0, flagged: 0, retracted: 0 };
  const batch = options.batch ?? BATCH;
  for (let i = 0; i < (options.maxBatches ?? MAX_BATCHES); i += 1) {
    const done = await data.withSystemTx(
      {
        scope: 'discovery',
        reason: 'score postings for scam signals',
        trace: currentOrigin(),
      },
      async (tx) => {
        const jobs = await listScamCandidates(tx, batch);
        for (const job of jobs) {
          const result = scamScore({
            title: job.title,
            description: job.description,
            applyUrl: job.applyUrl,
            companyDomain: job.companyDomain,
            boardAts: job.boardAts,
            seniority: job.seniority,
            compMin: job.compMin,
            compMax: job.compMax,
            compPeriod:
              job.compPeriod === 'year' || job.compPeriod === 'month' || job.compPeriod === 'hour'
                ? job.compPeriod
                : null,
            compCurrency: job.compCurrency,
          });
          const verdict = await applyAutoFlag(
            tx,
            job.id,
            job.contentHash,
            result.flagged ? result.signals : [],
          );
          await markScamScored(tx, job.id, job.contentHash);
          // T-961: a flag, or its retraction, moves what search may show of the role, so the role's row
          // is rebuilt now from the copies that are not flagged.
          if (verdict === 'flagged' || verdict === 'retracted')
            await refreshRolesOfJobs(tx, {
              jobIds: [job.id],
              reason: 'scam_flag',
              traceId: currentOrigin().traceId,
            });
          summary.scored += 1;
          if (verdict !== 'none' || result.flagged) postingAutoFlags.add(1, { outcome: verdict });
          if (verdict === 'flagged') {
            summary.flagged += 1;
            for (const s of result.signals) postingScamSignals.add(1, { scam_signal: s });
          }
          if (verdict === 'retracted') summary.retracted += 1;
        }
        return jobs.length < batch;
      },
    );
    if (done) break;
  }
  return summary;
}
