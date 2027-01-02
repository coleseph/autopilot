/**
 * How each job in a queue page would get sent, read now (T-962 AC 3). It runs lane policy v2 on the
 * facts the matcher uses (the same loaders, the same input builder), so the sentence on a job can
 * never disagree with the lane decision. Every fact is loaded once for the whole page, never per
 * job. What it says is what would happen now: the switch and the approval can change before the
 * person sends, and the send check still decides.
 */
import { SEND_APPROVAL_VERSION, type SendHow } from '@autopilot/contracts';
import {
  matchStageCover,
  matchStagePlacementInput,
  placeApplication,
  sendHowOf,
  type JobLaneContext,
} from '@autopilot/core';
import {
  anySendRouteOpen,
  loadLaneContext,
  loadMatchJobFacts,
  readSendApproval,
  widenCompanyIds,
  type Tx,
} from '@autopilot/db';
import { loadTermsReader } from '@autopilot/intents';

export interface SendHowItem {
  readonly matchId: string;
  readonly jobId: string;
  readonly fit: number;
  /** The eligibility questions the scorer could not answer, from the stored fit components. */
  readonly knockoutUnknowns: number;
}

export interface SendHowDeps {
  /** ATS kinds with a shipped fill adapter. */
  readonly readyAdapters: ReadonlySet<string>;
  readonly now: () => Date;
}

const NO_JOB: JobLaneContext = {
  ats: null,
  adapterReady: false,
  daysSinceChallenge: null,
  companyConfirmed: false,
};

/** The unanswered eligibility questions in a stored match's components; unreadable counts as none. */
export function unknownsIn(components: unknown): number {
  const list = (components as { unknowns?: unknown } | null)?.unknowns;
  return Array.isArray(list) ? list.length : 0;
}

/** The person's send approval with excluded companies widened as at the send check (T-894 D4). */
async function widenedApproval(tx: Tx, userId: string) {
  const stored = await readSendApproval(tx, userId);
  if (stored === null) return null;
  return {
    ...stored,
    scope: {
      ...stored.scope,
      excludedCompanyIds: await widenCompanyIds(tx, stored.scope.excludedCompanyIds),
    },
  };
}

/** Whether a send route is open for a hiring system, asked once each; a failed read counts as closed. */
function routeReader(tx: Tx, userId: string): (ats: string | null) => Promise<boolean> {
  const routes = new Map<string, Promise<boolean>>();
  return (ats) => {
    if (ats === null) return Promise.resolve(false);
    let open = routes.get(ats);
    if (open === undefined) {
      open = anySendRouteOpen(tx, userId, ats).catch(() => false);
      routes.set(ats, open);
    }
    return open;
  };
}

export async function sendHowFor(
  tx: Tx,
  userId: string,
  profileId: string,
  items: readonly SendHowItem[],
  deps: SendHowDeps,
): Promise<Map<string, SendHow>> {
  const out = new Map<string, SendHow>();
  if (items.length === 0) return out;
  const at = deps.now();
  const jobIds = items.map((i) => i.jobId);
  const ctx = await loadLaneContext(tx, userId, profileId, jobIds, {
    now: at,
    autoAvailable: true,
    readyAdapters: deps.readyAdapters,
  });
  if (ctx === null) {
    for (const i of items) out.set(i.matchId, sendHowOf(placeApplication(null)));
    return out;
  }
  const facts = await loadMatchJobFacts(tx, userId, profileId, jobIds);
  const approval = await widenedApproval(tx, userId);
  const termsFor = await loadTermsReader(tx, at);
  const routeOpen = routeReader(tx, userId);
  const { settings } = ctx.profile;
  for (const item of items) {
    const job = ctx.jobs.get(item.jobId) ?? NO_JOB;
    const more = facts.get(item.jobId);
    const placement = placeApplication(
      matchStagePlacementInput({
        ats: { kind: job.ats, adapterReady: job.adapterReady },
        autonomy: settings.autonomy,
        routeOpen: await routeOpen(job.ats),
        terms:
          job.ats === null
            ? 'one_click'
            : termsFor({ system: job.ats, boardSlug: more?.boardSlug ?? null }),
        interactiveCheckDaysAgo: job.daysSinceChallenge,
        cover: matchStageCover(
          approval,
          { profileId, companyId: more?.companyId ?? null },
          SEND_APPROVAL_VERSION,
        ),
        knockoutUnknowns: item.knockoutUnknowns,
        companyExcluded: more?.companyExcluded ?? false,
        companyConfirmed: job.companyConfirmed,
        fit: { score: item.fit, minimum: settings.fitThreshold },
      }),
    );
    out.set(item.matchId, sendHowOf(placement));
  }
  return out;
}
