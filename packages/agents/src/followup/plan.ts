/**
 * Follow-up agent plan (T-603). Two steps on the T-607 runner:
 *   select - thank-yous for interviews that just happened and one check-in per silent
 *            application (deterministic, `select.ts`);
 *   draft  - one note per target, to a contact the user already has at that company.
 * The plan can only produce drafts: nothing here sends, and every draft waits in
 * pending_approval for the user's own approval (one message per recipient per 30 days is then
 * enforced again at approval). The model sees the company, the job title and the user's facts;
 * never the recipient's name or address, and never a date. A target with no contact that has an
 * address is skipped and counted, so the screen can ask the user to add one.
 */
import { draftFollowUp, type Gateway } from '@autopilot/llm-gateway';
import type { DraftSpec } from '../drafts.js';
import { toDraftSpec, type OutreachSender } from '../outreach/assemble.js';
import { checkOutreachDraft, type OutreachFact } from '../outreach/check.js';
import type { StoredContact } from '../outreach/plan.js';
import type { AgentPlan, AgentStep } from '../runner.js';
import { DEFAULT_BUDGETS } from '../types.js';
import { assembleFollowUp } from './assemble.js';
import {
  selectFollowUps,
  type FollowUpTarget,
  type InterviewInput,
  type SilentApplicationInput,
} from './select.js';

const BUCKET_ORDER = ['recruiter', 'hiring_manager', 'team_member', 'role_address'] as const;

export interface FollowUpDeps {
  readonly gateway: Gateway;
  readonly now?: () => Date;
  readonly loadInterviews: (userId: string) => Promise<readonly InterviewInput[]>;
  readonly loadApplications: (userId: string) => Promise<readonly SilentApplicationInput[]>;
  /** Contacts the user added for this company (user-scoped read). */
  readonly loadContacts: (userId: string, companyId: string) => Promise<readonly StoredContact[]>;
  /** One to four verified facts for the job (T-401 `selectFacts`). */
  readonly loadFacts: (userId: string, target: FollowUpTarget) => Promise<readonly OutreachFact[]>;
  readonly loadBannedPhrases: (userId: string) => Promise<readonly string[]>;
  readonly loadSender: (userId: string) => Promise<OutreachSender>;
  /** The global suppression list, asked inside the user's transaction. */
  readonly isSuppressed: (userId: string, email: string) => Promise<boolean>;
  /** Approved or executed message to this address inside the cooldown window (AB-02). */
  readonly contactedRecently: (userId: string, email: string) => Promise<boolean>;
  readonly optOutUrl: string;
  /** Counts only, for the `agent.follow_up.run` audit event. */
  readonly record?: (userId: string, event: FollowUpRunEvent) => Promise<void>;
}

export interface FollowUpRunEvent {
  readonly selected: number;
  readonly drafted: number;
  readonly noContact: number;
  readonly noFacts: number;
  readonly suppressed: number;
  readonly cooledDown: number;
  readonly rejected: number;
}

/** The best contact with an address: recruiters first, then the order above, then the first. */
export function pickContact(contacts: readonly StoredContact[]): StoredContact | null {
  const withEmail = contacts.filter((c) => c.email !== null);
  for (const bucket of BUCKET_ORDER) {
    const hit = withEmail.find((c) => c.bucket === bucket);
    if (hit !== undefined) return hit;
  }
  return withEmail[0] ?? null;
}

type Screen =
  | {
      readonly ok: true;
      readonly contact: StoredContact & { readonly email: string };
      readonly facts: readonly OutreachFact[];
    }
  | { readonly ok: false; readonly skip: 'noContact' | 'suppressed' | 'cooledDown' | 'noFacts' };

/** Whether a target can be written to at all, checked in the order the screen counts the misses. */
async function screenTarget(
  deps: FollowUpDeps,
  userId: string,
  target: FollowUpTarget,
): Promise<Screen> {
  const contact = pickContact(await deps.loadContacts(userId, target.companyId));
  if (contact?.email == null) return { ok: false, skip: 'noContact' };
  const email = contact.email;
  if (await deps.isSuppressed(userId, email)) return { ok: false, skip: 'suppressed' };
  if (await deps.contactedRecently(userId, email)) return { ok: false, skip: 'cooledDown' };
  const facts = await deps.loadFacts(userId, target);
  if (facts.length < 1) return { ok: false, skip: 'noFacts' };
  return { ok: true, contact: { ...contact, email }, facts };
}

/** Asks the model for one note and keeps it only if it passes the outreach checks. */
async function draftOne(
  deps: FollowUpDeps,
  userId: string,
  target: FollowUpTarget,
  { contact, facts }: Extract<Screen, { ok: true }>,
  banned: readonly string[],
  sender: OutreachSender,
): Promise<{ cost: number; spec: DraftSpec | 'rejected' | null }> {
  const result = await deps.gateway.run(
    draftFollowUp,
    { userId },
    {
      company: target.companyName,
      job: { title: target.jobTitle },
      kind: target.kind,
      facts: facts.slice(0, 4),
      bannedPhrases: banned,
    },
  );
  const cost = result.costUsdMicros;
  const problems = checkOutreachDraft(
    result.output,
    facts,
    [target.companyName, target.jobTitle],
    banned,
  );
  if (problems.length > 0) return { cost, spec: 'rejected' };
  const recipient = { name: contact.name, email: contact.email };
  const spec = toDraftSpec(
    assembleFollowUp(result.output, target, recipient, sender, deps.optOutUrl),
    recipient,
    result.output.factIds,
  );
  return { cost, spec };
}

export function followUpPlan(deps: FollowUpDeps): AgentPlan {
  const now = deps.now ?? (() => new Date());
  const tally = { drafted: 0, noContact: 0, noFacts: 0, suppressed: 0, cooledDown: 0, rejected: 0 };
  let targets: readonly FollowUpTarget[] = [];

  const select: AgentStep = {
    name: 'select',
    async run(ctx) {
      targets = selectFollowUps(
        await deps.loadInterviews(ctx.userId),
        await deps.loadApplications(ctx.userId),
        now(),
      );
      return { costMicros: 0 };
    },
  };

  const draft: AgentStep = {
    name: 'draft',
    async run(ctx) {
      const banned = await deps.loadBannedPhrases(ctx.userId);
      const sender = await deps.loadSender(ctx.userId);
      const drafts: DraftSpec[] = [];
      let cost = 0;
      for (const target of targets) {
        if (drafts.length >= DEFAULT_BUDGETS.follow_up.maxActions) break;
        const screen = await screenTarget(deps, ctx.userId, target);
        if (!screen.ok) {
          tally[screen.skip] += 1;
          continue;
        }
        const out = await draftOne(deps, ctx.userId, target, screen, banned, sender);
        cost += out.cost;
        if (out.spec === 'rejected') tally.rejected += 1;
        else if (out.spec !== null) {
          drafts.push(out.spec);
          tally.drafted += 1;
        }
      }
      await deps.record?.(ctx.userId, { selected: targets.length, ...tally });
      return { costMicros: cost, drafts };
    },
  };

  return { agentType: 'follow_up', steps: [select, draft] };
}
