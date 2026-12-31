/**
 * The outreach agent's real dependencies (T-604 part 9a). Every read and write happens inside the
 * user's own transaction (RLS); the crawl and the model calls happen outside any transaction. One
 * value of `OutreachDeps` serves one run: its crawl budget (30 requests, robots.txt included) is
 * shared by every company domain the run visits, so a run can never exceed the cap however many
 * prospects it has. A crawl that read at least one page is recorded (part 9d), and a company
 * crawled for this user within `OUTREACH_CRAWL_COOLDOWN_MS` is not crawled again. No contact address, page text, fact or draft is logged or put on a span.
 */
import {
  MAX_FETCHES_PER_RUN,
  createContactSuppression,
  createOutreachCrawler,
  type ContactKey,
  type OutreachCrawlResult,
  type OutreachDeps,
  type OutreachFact,
  type OutreachRunEvent,
  type StoredContact,
} from '@autopilot/agents';
import { kindLabel, postingTermsFrom, selectFacts } from '@autopilot/core';
import {
  OUTREACH_CRAWL_COOLDOWN_MS,
  contactEmailHash,
  loadBannedPhrases,
  loadContactsByHash,
  loadProspectRows,
  loadSenderRow,
  loadTailoringInputs,
  loadUserContactsAt,
  persistCandidates,
  recordOutreachCrawl,
  type ContactInput,
  type DataAccess,
} from '@autopilot/db';
import type { Gateway } from '@autopilot/llm-gateway';
import type { Clock, Resolver, Transport } from '@autopilot/sources';

/** The plan keeps two to six facts per job; fewer than two and the job is not drafted. */
export const OUTREACH_MAX_FACTS = 6;
const FACT_TEXT_MAX = 400;

export interface OutreachRunConfig {
  readonly data: DataAccess;
  readonly gateway: Gateway;
  /** Platform contact keys, every retained version; the highest version hashes new rows. */
  readonly contactKeys: readonly ContactKey[];
  /** `Name/1.0 (+https://contact-page)`, the T-301 honest user agent. */
  readonly userAgent: string;
  /** Public opt-out page for every message sent through Autopilot. */
  readonly optOutUrl: string;
  readonly now?: () => Date;
  readonly transport?: Transport;
  readonly resolve?: Resolver;
  readonly clock?: Clock;
  readonly record?: (userId: string, runId: string, event: OutreachRunEvent) => Promise<void>;
}

export class OutreachSenderMissing extends Error {
  constructor() {
    super('outreach sender has no name or account');
    this.name = 'OutreachSenderMissing';
  }
}

function currentKey(keys: readonly ContactKey[]): ContactKey {
  const k = [...keys].sort((a, b) => b.version - a.version)[0];
  if (k === undefined) throw new Error('no contact key configured');
  return k;
}

function discoveredInputs(
  prospect: Parameters<OutreachDeps['storeDiscovered']>[1],
  ranked: Parameters<OutreachDeps['storeDiscovered']>[2],
  key: ContactKey,
): ContactInput[] {
  return ranked
    .filter((r) => r.candidate.source === 'company_page')
    .map((r) => ({
      companyId: prospect.companyId,
      jobId: prospect.jobId,
      name: r.candidate.name ?? '',
      roleTitle: r.candidate.roleTitle,
      email: r.candidate.email,
      emailHash: r.candidate.email === null ? null : contactEmailHash(key.key, r.candidate.email),
      roleBucket: r.bucket,
      source: 'company_page',
      sourceUrl: r.candidate.sourceUrl,
    }));
}

/** The few verified facts a prospect note may cite, trimmed to the length the model is shown. */
function citableFacts(
  inputs: NonNullable<Awaited<ReturnType<typeof loadTailoringInputs>>>,
): OutreachFact[] {
  const terms = postingTermsFrom(inputs.posting.requirements);
  return selectFacts(inputs.facts, inputs.roles, terms, { maxRoles: 3, maxFactsPerRole: 2 })
    .flatMap((s) => s.facts)
    .slice(0, OUTREACH_MAX_FACTS)
    .map((f): OutreachFact => ({
      id: f.id,
      text: f.text.slice(0, FACT_TEXT_MAX),
      ...kindLabel(f),
    }));
}

/** A crawl that spends from one budget of fetches across every domain of the run. */
function budgetedCrawl(cfg: OutreachRunConfig): (domain: string) => Promise<OutreachCrawlResult> {
  let fetchesUsed = 0;
  const crawl = async (domain: string): Promise<OutreachCrawlResult> => {
    const left = MAX_FETCHES_PER_RUN - fetchesUsed;
    if (left <= 0) return { candidates: [], pagesRead: 0 };
    // One crawler per domain, allowed only that domain, with what is left of the run's budget.
    const crawler = createOutreachCrawler({
      userAgent: cfg.userAgent,
      domains: [domain],
      maxFetches: left,
      ...(cfg.transport === undefined ? {} : { transport: cfg.transport }),
      ...(cfg.resolve === undefined ? {} : { resolve: cfg.resolve }),
      ...(cfg.clock === undefined ? {} : { clock: cfg.clock }),
    });
    try {
      const result = await crawler.crawl(domain);
      return { candidates: result.candidates, pagesRead: crawler.fetchCount() };
    } finally {
      fetchesUsed += crawler.fetchCount();
    }
  };
  return crawl;
}

/** Builds the dependencies for ONE outreach run. Call again for the next run. */
export function createOutreachRunDeps(cfg: OutreachRunConfig): OutreachDeps {
  const key = currentKey(cfg.contactKeys);
  const suppressed = createContactSuppression(cfg.contactKeys);
  const now = cfg.now ?? (() => new Date());
  const crawl = budgetedCrawl(cfg);

  return {
    gateway: cfg.gateway,
    now,
    optOutUrl: cfg.optOutUrl,
    ...(cfg.record === undefined ? {} : { record: cfg.record }),

    loadProspectInputs: async (userId) => {
      const crawledSince = new Date(now().getTime() - OUTREACH_CRAWL_COOLDOWN_MS);
      const rows = await cfg.data.withUserTx(userId, (tx) =>
        loadProspectRows(tx, userId, { crawledSince }),
      );
      // Materials quality is not stored per job yet; null uses the neutral factor (doc 04 §10).
      return rows.map((r) => ({ ...r, materials: null }));
    },

    loadUserContacts: (userId, companyId): Promise<readonly StoredContact[]> =>
      cfg.data.withUserTx(userId, (tx) => loadUserContactsAt(tx, userId, companyId)),

    crawl,

    recordCrawl: (userId, companyId, counts) =>
      cfg.data.withUserTx(userId, (tx) =>
        recordOutreachCrawl(tx, userId, { companyId, crawledAt: now(), ...counts }),
      ),

    storeDiscovered: async (userId, prospect, ranked) => {
      const inputs = discoveredInputs(prospect, ranked, key);
      if (inputs.length === 0) return { stored: [], capped: 0 };
      return cfg.data.withUserTx(userId, async (tx) => {
        const { capped } = await persistCandidates(tx, userId, inputs);
        const hashes = inputs.flatMap((c) => (c.emailHash === null ? [] : [c.emailHash]));
        const stored = await loadContactsByHash(tx, userId, hashes);
        return { stored, capped };
      });
    },

    loadFacts: async (userId, jobId) => {
      const inputs = await cfg.data.withUserTx(userId, (tx) =>
        loadTailoringInputs(tx, userId, jobId),
      );
      if (inputs === null) return [];
      return citableFacts(inputs);
    },

    loadBannedPhrases: (userId) =>
      cfg.data.withUserTx(userId, (tx) => loadBannedPhrases(tx, userId)),

    loadSender: async (userId) => {
      const row = await cfg.data.withUserTx(userId, (tx) => loadSenderRow(tx, userId));
      const name = row?.displayName?.trim() ?? '';
      if (row === null || name === '') throw new OutreachSenderMissing();
      // City is shown only when the user opts in; there is no such setting yet.
      return { displayName: name, fromEmail: row.email, city: null };
    },

    isSuppressed: (userId, email) => cfg.data.withUserTx(userId, (tx) => suppressed(tx, email)),
  };
}
