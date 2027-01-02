/**
 * Lane placement of scored jobs at the match stage (T-956 part 4, docs/design/T-956.md section 6).
 * The lane policy v2 runs on what is known before any form is read: the profile's choice, the
 * person's approval (profile-level rules only), the T-959 switch of the hiring system, the terms
 * register and the fit. The placement is provisional and stored on `matches` with its reason codes
 * and `lane-v2`; the draft step and the send check place again on fresh facts.
 *
 * Without a profile context every job fails closed to by hand.
 */
import { SEND_APPROVAL_VERSION } from '@autopilot/contracts';
import {
  matchStageCover,
  matchStagePlacementInput,
  placeApplication,
  type JobLaneContext,
  type Placement,
} from '@autopilot/core';
import {
  loadLaneContext,
  loadMatchJobFacts,
  readSendApproval,
  widenCompanyIds,
  type ScoredResult,
  type Tx,
} from '@autopilot/db';
import { loadTermsReader } from '@autopilot/intents';

/** Lane policy settings for this deployment. */
export interface LaneSettings {
  /** ATS kinds with a shipped fill adapter (packages/ats-adapters). */
  readonly readyAdapters: ReadonlySet<string>;
  /**
   * Whether this person may send automatically on this hiring system by any route (T-959, T-957).
   * Production passes `sendRouteOpen`, the database switch; a throw counts as closed.
   */
  readonly routeOpen: (tx: Tx, ats: string, userId: string) => Promise<boolean>;
}

/** A job the lane loader did not find has no board, so no ATS: by hand. */
const NO_JOB_CONTEXT: JobLaneContext = {
  ats: null,
  adapterReady: false,
  daysSinceChallenge: null,
  companyConfirmed: false,
};

/** The T-959 switch, asked once per hiring system in a run. */
function routeReader(
  tx: Tx,
  settings: LaneSettings,
  userId: string,
): (ats: string | null) => Promise<boolean> {
  const seen = new Map<string, Promise<boolean>>();
  return (ats) => {
    if (ats === null) return Promise.resolve(false);
    let open = seen.get(ats);
    if (open === undefined) {
      open = settings.routeOpen(tx, ats, userId).catch(() => false);
      seen.set(ats, open);
    }
    return open;
  };
}

/** The standing approval. T-894 D4: a same-named company of an excluded one is excluded too (as at the send check). */
async function approvalOf(tx: Tx, userId: string) {
  const stored = await readSendApproval(tx, userId);
  if (stored === null) return null;
  const excludedCompanyIds = await widenCompanyIds(tx, stored.scope.excludedCompanyIds);
  return { ...stored, scope: { ...stored.scope, excludedCompanyIds } };
}

export async function decideLanes(
  tx: Tx,
  input: { readonly userId: string; readonly profileId: string },
  jobs: readonly { jobId: string; result: ScoredResult }[],
  settings: LaneSettings,
  at: Date,
): Promise<{ jobId: string; result: ScoredResult; lane: Placement }[]> {
  const ids = jobs.map((j) => j.jobId);
  const ctx = await loadLaneContext(tx, input.userId, input.profileId, ids, {
    now: at,
    autoAvailable: true,
    readyAdapters: settings.readyAdapters,
  });
  if (ctx === null) return jobs.map((j) => ({ ...j, lane: placeApplication(null) }));
  const facts = await loadMatchJobFacts(tx, input.userId, input.profileId, ids);
  const approval = await approvalOf(tx, input.userId);
  const termsFor = await loadTermsReader(tx, at);
  const routeOpen = routeReader(tx, settings, input.userId);
  const { settings: profile } = ctx.profile;
  const out: { jobId: string; result: ScoredResult; lane: Placement }[] = [];
  for (const j of jobs) {
    const job = ctx.jobs.get(j.jobId) ?? NO_JOB_CONTEXT;
    const more = facts.get(j.jobId);
    const lane = placeApplication(
      matchStagePlacementInput({
        ats: { kind: job.ats, adapterReady: job.adapterReady },
        autonomy: profile.autonomy,
        routeOpen: await routeOpen(job.ats),
        terms:
          job.ats === null
            ? 'one_click'
            : termsFor({
                system: job.ats,
                boardSlug: more?.boardSlug ?? null,
                employerTermsVersion: more?.employerTermsVersion ?? null,
              }),
        interactiveCheckDaysAgo: job.daysSinceChallenge,
        cover: matchStageCover(
          approval,
          { profileId: input.profileId, companyId: more?.companyId ?? null },
          SEND_APPROVAL_VERSION,
        ),
        knockoutUnknowns: j.result.unknowns.length,
        companyExcluded: more?.companyExcluded ?? false,
        companyConfirmed: job.companyConfirmed,
        fit: { score: j.result.score, minimum: profile.fitThreshold },
      }),
    );
    out.push({ ...j, lane });
  }
  return out;
}
