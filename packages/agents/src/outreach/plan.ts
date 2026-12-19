/**
 * Outreach agent plan (T-604 sections 2, 3, 7 and 8). Four steps on the T-607 runner:
 *   select  - strong, recent prospect jobs (deterministic, warm path off);
 *   source  - the user's own contacts plus the company's own pages, ranked per job;
 *   persist - discovered contacts stored up to the weekly cap;
 *   draft   - one note per contact with an address, never to a suppressed one.
 * The plan can only produce drafts: nothing here sends, and every draft waits in pending_approval
 * for the user's own approval. The model sees the company, the job, the recipient's role bucket
 * and title, and the user's facts; never the recipient's name or address, and never the sender's.
 */
import { draftOutreach, type Gateway } from '@autopilot/llm-gateway';
import type { DraftSpec } from '../drafts.js';
import type { AgentPlan, AgentStep } from '../runner.js';
import { DEFAULT_BUDGETS } from '../types.js';
import { assembleOutreach, toDraftSpec, type OutreachSender } from './assemble.js';
import { checkOutreachDraft, type OutreachFact } from './check.js';
import {
  rankCandidates,
  type ContactCandidate,
  type RankedContact,
  type RoleBucket,
} from './rank.js';
import { eligibleProspects, type Prospect, type ProspectJobInput } from './select.js';

export type Ask = 'intro_call' | 'referral_question' | 'role_question';

/** Wording the prompt itself asks for (a 15-minute call), so its number is not an invented one. */
export const ASK_CONTEXT: readonly string[] = ['15 minutes', '15-minute'];

export const DEFAULT_ASK: Readonly<Record<RoleBucket, Ask>> = {
  hiring_manager: 'intro_call',
  recruiter: 'role_question',
  team_member: 'referral_question',
  role_address: 'role_question',
};

/** A contact as stored for this user. The address is used only to build the draft target. */
export interface StoredContact {
  readonly id: string;
  readonly name: string | null;
  readonly roleTitle: string | null;
  readonly email: string | null;
  readonly bucket: RoleBucket;
}

export interface OutreachDeps {
  readonly gateway: Gateway;
  readonly now?: () => Date;
  /** Match, application, job and company facts for the user's candidate jobs (user-scoped read). */
  readonly loadProspectInputs: (userId: string) => Promise<readonly ProspectJobInput[]>;
  /** Contacts the user added for this company (any bucket; draftable for any of their jobs). */
  readonly loadUserContacts: (
    userId: string,
    companyId: string,
  ) => Promise<readonly StoredContact[]>;
  /** The company's own pages, through the outreach crawler (part 3). */
  readonly crawl: (domain: string) => Promise<OutreachCrawlResult>;
  /**
   * Records that this user's agent crawled the company (part 9d), so it is not crawled again
   * within the cooldown. Called only for a crawl that made at least one request.
   */
  readonly recordCrawl: (
    userId: string,
    companyId: string,
    counts: { readonly pagesRead: number; readonly found: number },
  ) => Promise<void>;
  /** Stores ranked candidates up to the weekly cap (`persistCandidates`); returns what was stored. */
  readonly storeDiscovered: (
    userId: string,
    prospect: Prospect,
    ranked: readonly RankedContact[],
  ) => Promise<{ readonly stored: readonly StoredContact[]; readonly capped: number }>;
  /** 2 to 6 verified facts chosen for this job (T-401 `selectFacts`). */
  readonly loadFacts: (userId: string, jobId: string) => Promise<readonly OutreachFact[]>;
  readonly loadBannedPhrases: (userId: string) => Promise<readonly string[]>;
  readonly loadSender: (userId: string) => Promise<OutreachSender>;
  /** The global suppression list, asked inside the user's transaction (`createContactSuppression`). */
  readonly isSuppressed: (userId: string, email: string) => Promise<boolean>;
  /** Public https page where anyone can opt out of every message sent through Autopilot. */
  readonly optOutUrl: string;
  /** Counts only, for the `agent.outreach.contacts_found` audit event (`createOutreachRecorder`). */
  readonly record?: (userId: string, runId: string, event: OutreachRunEvent) => Promise<void>;
}

export interface OutreachCrawlResult {
  readonly candidates: readonly ContactCandidate[];
  /** Requests the crawl made, robots.txt included; 0 when the run's budget was already spent. */
  readonly pagesRead: number;
}

export interface OutreachRunEvent {
  readonly prospects: number;
  readonly found: number;
  readonly stored: number;
  readonly capped: number;
  readonly drafted: number;
  readonly suppressed: number;
  readonly rejected: number;
}

export interface OutreachRequest {
  /** Override the default ask per bucket. */
  readonly asks?: Partial<Record<RoleBucket, Ask>>;
}

interface Target {
  readonly prospect: Prospect;
  readonly contact: StoredContact;
}

export function outreachPlan(request: OutreachRequest, deps: OutreachDeps): AgentPlan {
  const now = deps.now ?? (() => new Date());
  const tally = { found: 0, stored: 0, capped: 0, drafted: 0, suppressed: 0, rejected: 0 };
  let prospects: readonly Prospect[] = [];
  const targets: Target[] = [];

  const select: AgentStep = {
    name: 'select',
    async run(ctx) {
      prospects = eligibleProspects(await deps.loadProspectInputs(ctx.userId), now());
      return { costMicros: 0 };
    },
  };

  const source: AgentStep = {
    name: 'source',
    async run(ctx) {
      // One crawl per company per run, shared by every job there; none within the cooldown.
      const crawled = new Map<string, readonly ContactCandidate[]>();
      const candidatesFor = async (p: Prospect): Promise<readonly ContactCandidate[]> => {
        const seen = crawled.get(p.companyId);
        if (seen !== undefined) return seen;
        if (p.companyDomain === null || p.crawledRecently === true) return [];
        const res = await deps.crawl(p.companyDomain);
        crawled.set(p.companyId, res.candidates);
        if (res.pagesRead > 0) {
          await deps.recordCrawl(ctx.userId, p.companyId, {
            pagesRead: res.pagesRead,
            found: res.candidates.length,
          });
        }
        return res.candidates;
      };
      for (const p of prospects) {
        // The user's own contacts are draftable for any of their jobs and are not capped by rank.
        for (const contact of await deps.loadUserContacts(ctx.userId, p.companyId)) {
          targets.push({ prospect: p, contact });
        }
        const candidates = await candidatesFor(p);
        if (candidates.length === 0) continue;
        const ranked = rankCandidates(p.title, candidates);
        tally.found += ranked.length;
        const { stored, capped } = await deps.storeDiscovered(ctx.userId, p, ranked);
        tally.stored += stored.length;
        tally.capped += capped;
        for (const contact of stored) targets.push({ prospect: p, contact });
      }
      return { costMicros: 0 };
    },
  };

  const draft: AgentStep = {
    name: 'draft',
    async run(ctx) {
      const maxDrafts = DEFAULT_BUDGETS.outreach.maxActions;
      const banned = await deps.loadBannedPhrases(ctx.userId);
      const sender = await deps.loadSender(ctx.userId);
      const drafts: DraftSpec[] = [];
      const factsByJob = new Map<string, readonly OutreachFact[]>();
      let cost = 0;
      for (const { prospect, contact } of targets) {
        if (drafts.length >= maxDrafts) break;
        if (contact.email === null) continue;
        if (await deps.isSuppressed(ctx.userId, contact.email)) {
          tally.suppressed += 1;
          continue;
        }
        let facts = factsByJob.get(prospect.jobId);
        if (facts === undefined) {
          facts = await deps.loadFacts(ctx.userId, prospect.jobId);
          factsByJob.set(prospect.jobId, facts);
        }
        if (facts.length < 2) continue;
        const requirements = prospect.requirements;
        const result = await deps.gateway.run(
          draftOutreach,
          { userId: ctx.userId },
          {
            company: prospect.companyName,
            job: { title: prospect.title, requirements },
            recipient: { bucket: contact.bucket, roleTitle: contact.roleTitle },
            ask: request.asks?.[contact.bucket] ?? DEFAULT_ASK[contact.bucket],
            facts,
            bannedPhrases: banned,
          },
        );
        cost += result.costUsdMicros;
        const problems = checkOutreachDraft(
          result.output,
          facts,
          [prospect.companyName, prospect.title, ...requirements, ...ASK_CONTEXT],
          banned,
        );
        if (problems.length > 0) {
          tally.rejected += 1;
          continue;
        }
        const recipient = { name: contact.name, email: contact.email };
        const spec = toDraftSpec(
          assembleOutreach(result.output, recipient, sender, deps.optOutUrl),
          recipient,
          result.output.factIds,
        );
        if (spec !== null) {
          drafts.push(spec);
          tally.drafted += 1;
        }
      }
      await deps.record?.(ctx.userId, ctx.runId, { prospects: prospects.length, ...tally });
      return { costMicros: cost, drafts };
    },
  };

  return { agentType: 'outreach', steps: [select, source, draft] };
}
