import type { Gateway, LlmResult } from '@autopilot/llm-gateway';
import { describe, expect, it } from 'vitest';
import type { KillSwitch } from '../../kill-switch.js';
import { runAgent, type RunStore } from '../../runner.js';
import { OPT_OUT_LINE } from '../assemble.js';
import { GREETING_TOKEN } from '../check.js';
import { outreachPlan, type OutreachDeps, type StoredContact } from '../plan.js';
import type { ContactCandidate } from '../rank.js';
import type { ProspectJobInput } from '../select.js';

const F1 = '11111111-1111-4111-8111-111111111111';
const F2 = '22222222-2222-4222-8222-222222222222';
const FACTS = [
  { id: F1, text: 'Migrated the orders database to PostgreSQL with no downtime for 40 services.' },
  { id: F2, text: 'Ran the on-call rotation for the payments service for two years.' },
];
const now = new Date('2026-12-19T12:00:00Z');
const URL_ = 'https://app.example/optout';

const JOB: ProspectJobInput = {
  jobId: 'job-1',
  companyId: 'co-1',
  companyName: 'Acme',
  companyDomain: 'acme.example',
  title: 'Backend Engineer',
  requirements: ['PostgreSQL'],
  matchStatus: 'scored',
  fit: 95,
  materials: null,
  postedAt: new Date(now.getTime() - 86_400_000),
  isOpen: true,
  userIntent: true,
  hasUserContact: false,
};

const GOOD_BODY = `Hi ${GREETING_TOKEN},\n\nI migrated an orders database to PostgreSQL with no downtime across 40 services. Could we find 15 minutes to talk about the Backend Engineer role at Acme?`;

interface Calls {
  gateway: unknown[];
  crawled: string[];
  recorded: { companyId: string; pagesRead: number; found: number }[];
  suppressedAsked: string[];
  events: unknown[];
}

function harness(over: Partial<OutreachDeps> = {}, reply = GOOD_BODY) {
  const calls: Calls = {
    gateway: [],
    crawled: [],
    recorded: [],
    suppressedAsked: [],
    events: [],
  };
  const gateway: Gateway = {
    run: <O>(_route: unknown, _ctx: unknown, input: unknown) => {
      calls.gateway.push(input);
      return Promise.resolve({
        output: { subject: 'Backend Engineer at Acme', body: reply, factIds: [F1] },
        costUsdMicros: 1_000,
      } as unknown as LlmResult<O>);
    },
  };
  const candidates: ContactCandidate[] = [
    {
      name: 'Kim Reyes',
      roleTitle: 'Engineering Manager',
      email: 'kim@acme.example',
      source: 'company_page',
      sourceUrl: 'https://acme.example/team',
    },
    {
      name: 'Pat Ng',
      roleTitle: 'Software Engineer',
      email: null,
      source: 'company_page',
      sourceUrl: 'https://acme.example/team',
    },
    {
      name: 'Sam',
      roleTitle: 'Chef',
      email: 'sam@acme.example',
      source: 'company_page',
      sourceUrl: 'https://acme.example/team',
    },
  ];
  const deps: OutreachDeps = {
    gateway,
    now: () => now,
    loadProspectInputs: () => Promise.resolve([JOB]),
    loadUserContacts: () => Promise.resolve([]),
    crawl: (domain) => {
      calls.crawled.push(domain);
      return Promise.resolve({ candidates, pagesRead: 3 });
    },
    recordCrawl: (_u, companyId, counts) => {
      calls.recorded.push({ companyId, ...counts });
      return Promise.resolve();
    },
    storeDiscovered: (_u, _p, ranked) =>
      Promise.resolve({
        stored: ranked.map((r, i): StoredContact => ({
          id: `c${String(i)}`,
          name: r.candidate.name,
          roleTitle: r.candidate.roleTitle,
          email: r.candidate.email,
          bucket: r.bucket,
        })),
        capped: 0,
      }),
    loadFacts: () => Promise.resolve(FACTS),
    loadBannedPhrases: () => Promise.resolve(['passionate']),
    loadSender: () =>
      Promise.resolve({ displayName: 'Alex Rivera', fromEmail: 'alex@example.test', city: null }),
    isSuppressed: (_u, email) => {
      calls.suppressedAsked.push(email);
      return Promise.resolve(false);
    },
    optOutUrl: URL_,
    record: (_u, _run, e) => {
      calls.events.push(e);
      return Promise.resolve();
    },
    ...over,
  };
  return { deps, calls };
}

const store = (): RunStore & { drafts: unknown[] } => {
  const drafts: unknown[] = [];
  return {
    drafts,
    createRun: () => Promise.resolve({ runId: 'run-1', existing: false }),
    createPendingAction: (_u, _r, d) => {
      drafts.push(d);
      return Promise.resolve(`a${String(drafts.length)}`);
    },
    endRun: () => Promise.resolve(),
  };
};
const alive: KillSwitch = { isKilled: () => Promise.resolve(false) };
const start = { userId: 'u1', sessionId: 's1' };

async function run(deps: OutreachDeps) {
  const s = store();
  const out = await runAgent({ ...outreachPlanFor(deps) }, start, { store: s, killSwitch: alive });
  return { out, drafts: s.drafts as { recipientEmail: string; body: string; subject: string }[] };
}
const outreachPlanFor = (deps: OutreachDeps) => outreachPlan({}, deps);

describe('outreachPlan', () => {
  it('drafts one note for the contact that has an address and skips the one without', async () => {
    const { deps, calls } = harness();
    const { out, drafts } = await run(deps);
    expect(out.status).toBe('completed');
    expect(drafts).toHaveLength(1);
    expect(drafts[0]?.recipientEmail).toBe('kim@acme.example');
    expect(calls.crawled).toEqual(['acme.example']);
    expect(calls.events[0]).toMatchObject({ prospects: 1, found: 2, stored: 2, drafted: 1 });
  });

  it('every draft carries the identity line and the opt-out line, and a filled greeting', async () => {
    const { deps } = harness();
    const { drafts } = await run(deps);
    const body = drafts[0]?.body ?? '';
    expect(body.startsWith('Hi Kim,')).toBe(true);
    expect(body).toContain('Alex Rivera · alex@example.test');
    expect(body.endsWith(OPT_OUT_LINE(URL_))).toBe(true);
    expect(body).not.toContain(GREETING_TOKEN);
  });

  it('never sends the model a name, an address or the sender', async () => {
    const { deps, calls } = harness();
    await run(deps);
    const sent = JSON.stringify(calls.gateway);
    for (const secret of ['Kim', 'Reyes', 'kim@acme.example', 'Alex', 'alex@example.test']) {
      expect(sent).not.toContain(secret);
    }
    expect((calls.gateway[0] as { recipient: unknown }).recipient).toEqual({
      bucket: 'hiring_manager',
      roleTitle: 'Engineering Manager',
    });
  });

  it('does not draft to a suppressed recipient, and asks about the draft target', async () => {
    const { deps, calls } = harness({ isSuppressed: () => Promise.resolve(true) });
    const { drafts } = await run(deps);
    expect(drafts).toEqual([]);
    expect(calls.gateway).toEqual([]);
    expect(calls.events[0]).toMatchObject({ suppressed: 1, drafted: 0 });
  });

  it('drops a draft that fails the provenance check, and counts it', async () => {
    const { deps, calls } = harness({}, GOOD_BODY.replace('40', '400'));
    const { drafts } = await run(deps);
    expect(drafts).toEqual([]);
    expect(calls.events[0]).toMatchObject({ rejected: 1, drafted: 0 });
  });

  it('drafts to the user’s own contact without crawling when the company has no domain', async () => {
    const own: StoredContact = {
      id: 'u-c',
      name: 'Jo Banks',
      roleTitle: 'Founder',
      email: 'jo@acme.example',
      bucket: 'team_member',
    };
    const { deps, calls } = harness({
      loadProspectInputs: () =>
        Promise.resolve([{ ...JOB, companyDomain: null, hasUserContact: true }]),
      loadUserContacts: () => Promise.resolve([own]),
    });
    const { drafts } = await run(deps);
    expect(calls.crawled).toEqual([]);
    expect(drafts).toHaveLength(1);
    expect(drafts[0]?.recipientEmail).toBe('jo@acme.example');
  });

  it('does not crawl a company crawled within the cooldown (9d)', async () => {
    const { deps, calls } = harness({
      loadProspectInputs: () => Promise.resolve([{ ...JOB, crawledRecently: true }]),
    });
    const { drafts } = await run(deps);
    expect(calls.crawled).toEqual([]);
    expect(calls.recorded).toEqual([]);
    expect(drafts).toEqual([]);
  });

  it('crawls a company once per run for all its jobs and records that crawl (9d)', async () => {
    const { deps, calls } = harness({
      loadProspectInputs: () =>
        Promise.resolve([JOB, { ...JOB, jobId: 'job-2', title: 'Platform Engineer' }]),
    });
    await run(deps);
    expect(calls.crawled).toEqual(['acme.example']);
    expect(calls.recorded).toEqual([{ companyId: 'co-1', pagesRead: 3, found: 3 }]);
  });

  it('records a crawl that found nothing, but not one that read no page (9d)', async () => {
    const empty = harness({ crawl: () => Promise.resolve({ candidates: [], pagesRead: 2 }) });
    await run(empty.deps);
    expect(empty.calls.recorded).toEqual([{ companyId: 'co-1', pagesRead: 2, found: 0 }]);
    const spent = harness({ crawl: () => Promise.resolve({ candidates: [], pagesRead: 0 }) });
    await run(spent.deps);
    expect(spent.calls.recorded).toEqual([]);
  });

  it('stops at five drafts and skips a job with fewer than two facts', async () => {
    const many: StoredContact[] = Array.from({ length: 8 }, (_, i) => ({
      id: `m${String(i)}`,
      name: `Person${'x'.repeat(i)}`,
      roleTitle: 'Engineering Manager',
      email: `p${String(i)}@acme.example`,
      bucket: 'hiring_manager',
    }));
    const { deps, calls } = harness({ loadUserContacts: () => Promise.resolve(many) });
    expect((await run(deps)).drafts).toHaveLength(5);
    expect(calls.gateway).toHaveLength(5);
    const thin = harness({ loadFacts: () => Promise.resolve(FACTS.slice(0, 1)) });
    expect((await run(thin.deps)).drafts).toEqual([]);
    expect(thin.calls.gateway).toEqual([]);
  });

  it('uses no prospects when nothing is strong enough', async () => {
    const { deps, calls } = harness({
      loadProspectInputs: () => Promise.resolve([{ ...JOB, fit: 40 }]),
    });
    const { drafts } = await run(deps);
    expect(drafts).toEqual([]);
    expect(calls.crawled).toEqual([]);
  });

  it('uses the ask the user chose for a bucket', async () => {
    const { deps, calls } = harness();
    const s = store();
    await runAgent(outreachPlan({ asks: { hiring_manager: 'role_question' } }, deps), start, {
      store: s,
      killSwitch: alive,
    });
    expect((calls.gateway[0] as { ask: string }).ask).toBe('role_question');
  });
});
