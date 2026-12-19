import type { Gateway, LlmResult } from '@autopilot/llm-gateway';
import { describe, expect, it } from 'vitest';
import type { KillSwitch } from '../../kill-switch.js';
import { OPT_OUT_LINE } from '../../outreach/assemble.js';
import { GREETING_TOKEN } from '../../outreach/check.js';
import type { StoredContact } from '../../outreach/plan.js';
import { runAgent, type RunStore } from '../../runner.js';
import { longDate, openingLine, withOpening } from '../assemble.js';
import { followUpPlan, pickContact, type FollowUpDeps } from '../plan.js';
import type { FollowUpTarget } from '../select.js';

const F1 = '11111111-1111-4111-8111-111111111111';
const FACTS = [
  { id: F1, text: 'Migrated the orders database to PostgreSQL with no downtime for 40 services.' },
];
const now = new Date('2026-12-19T12:00:00Z');
const URL_ = 'https://app.example/optout';
const BODY = `Hi ${GREETING_TOKEN},\n\nI migrated an orders database to PostgreSQL with no downtime across 40 services, which is why the Backend Engineer role at Acme appeals to me.`;

const kim: StoredContact = {
  id: 'c1',
  name: 'Kim Reyes',
  roleTitle: 'Recruiter',
  email: 'kim@acme.example',
  bucket: 'recruiter',
};

function harness(over: Partial<FollowUpDeps> = {}, body = BODY) {
  const calls = { gateway: [] as unknown[], events: [] as unknown[] };
  const gateway: Gateway = {
    run: <O>(_route: unknown, _ctx: unknown, input: unknown) => {
      calls.gateway.push(input);
      return Promise.resolve({
        output: { subject: 'Backend Engineer at Acme', body, factIds: [F1] },
        costUsdMicros: 1_000,
      } as unknown as LlmResult<O>);
    },
  };
  const deps: FollowUpDeps = {
    gateway,
    now: () => now,
    loadInterviews: () =>
      Promise.resolve([
        {
          itemId: 'i1',
          companyId: 'co-1',
          companyName: 'Acme',
          jobTitle: 'Backend Engineer',
          scheduledAt: new Date('2026-12-18T15:00:00Z'),
          thankYouSentAt: null,
          status: 'scheduled' as const,
        },
      ]),
    loadApplications: () => Promise.resolve([]),
    loadContacts: () => Promise.resolve([kim]),
    loadFacts: () => Promise.resolve(FACTS),
    loadBannedPhrases: () => Promise.resolve(['passionate']),
    loadSender: () =>
      Promise.resolve({ displayName: 'Alex Rivera', fromEmail: 'alex@example.test', city: null }),
    isSuppressed: () => Promise.resolve(false),
    contactedRecently: () => Promise.resolve(false),
    optOutUrl: URL_,
    record: (_u, e) => {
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

async function run(deps: FollowUpDeps) {
  const s = store();
  const out = await runAgent(followUpPlan(deps), start, { store: s, killSwitch: alive });
  return { out, drafts: s.drafts as { recipientEmail: string; body: string; subject: string }[] };
}

describe('followUpPlan', () => {
  it('drafts a thank-you that cites the interview date, with identity and opt-out lines', async () => {
    const { deps, calls } = harness();
    const { out, drafts } = await run(deps);
    expect(out.status).toBe('completed');
    expect(drafts).toHaveLength(1);
    const body = drafts[0]?.body ?? '';
    expect(drafts[0]?.recipientEmail).toBe('kim@acme.example');
    expect(
      body.startsWith(
        'Hi Kim,\n\nThank you for taking the time to speak with me on December 18, 2026',
      ),
    ).toBe(true);
    expect(body).toContain('about the Backend Engineer role at Acme.');
    expect(body).toContain('Alex Rivera · alex@example.test');
    expect(body.endsWith(OPT_OUT_LINE(URL_))).toBe(true);
    expect(body).not.toContain(GREETING_TOKEN);
    expect(calls.events[0]).toMatchObject({ selected: 1, drafted: 1 });
  });

  it('drafts a check-in for a silent application', async () => {
    const { deps } = harness({
      loadInterviews: () => Promise.resolve([]),
      loadApplications: () =>
        Promise.resolve([
          {
            applicationId: 'ap1',
            companyId: 'co-1',
            companyName: 'Acme',
            jobTitle: 'Backend Engineer',
            submittedAt: new Date('2026-12-02T10:00:00Z'),
            state: 'submitted',
            followedUp: false,
          },
        ]),
    });
    const { drafts } = await run(deps);
    expect(drafts[0]?.body).toContain(
      'I applied for the Backend Engineer role at Acme on December 2, 2026',
    );
  });

  it('never sends the model a name, an address, a date or the sender', async () => {
    const { deps, calls } = harness();
    await run(deps);
    const sent = JSON.stringify(calls.gateway);
    for (const secret of [
      'Kim',
      'Reyes',
      'kim@acme.example',
      'Alex',
      'alex@example.test',
      '2026-12',
      'December',
    ]) {
      expect(sent).not.toContain(secret);
    }
    expect(calls.gateway[0]).toMatchObject({ kind: 'thank_you', company: 'Acme' });
  });

  it('skips a target with no contact that has an address, and says so', async () => {
    const { deps, calls } = harness({
      loadContacts: () => Promise.resolve([{ ...kim, email: null }]),
    });
    const { drafts } = await run(deps);
    expect(drafts).toEqual([]);
    expect(calls.gateway).toEqual([]);
    expect(calls.events[0]).toMatchObject({ noContact: 1, drafted: 0 });
  });

  it('never drafts to a suppressed recipient or one contacted in the last 30 days', async () => {
    const a = harness({ isSuppressed: () => Promise.resolve(true) });
    expect((await run(a.deps)).drafts).toEqual([]);
    expect(a.calls.gateway).toEqual([]);
    expect(a.calls.events[0]).toMatchObject({ suppressed: 1 });
    const b = harness({ contactedRecently: () => Promise.resolve(true) });
    expect((await run(b.deps)).drafts).toEqual([]);
    expect(b.calls.events[0]).toMatchObject({ cooledDown: 1 });
  });

  it('drops a draft that fails the provenance check, and one with no facts to cite', async () => {
    const bad = harness({}, BODY.replace('40', '400'));
    expect((await run(bad.deps)).drafts).toEqual([]);
    expect(bad.calls.events[0]).toMatchObject({ rejected: 1 });
    const none = harness({ loadFacts: () => Promise.resolve([]) });
    expect((await run(none.deps)).drafts).toEqual([]);
    expect(none.calls.gateway).toEqual([]);
    expect(none.calls.events[0]).toMatchObject({ noFacts: 1 });
  });

  it('a draft that smuggles an address or link in is refused', async () => {
    const { deps, calls } = harness(
      {},
      `${BODY} Write to me at evil@x.example or https://x.example`,
    );
    expect((await run(deps)).drafts).toEqual([]);
    expect(calls.events[0]).toMatchObject({ rejected: 1 });
  });

  it('can only produce drafts: every one is a pending email on an enabled channel', async () => {
    const { deps } = harness();
    const { drafts } = await run(deps);
    expect(drafts[0]).toMatchObject({ kind: 'email', channel: 'mailto' });
    expect(Object.keys(deps.gateway)).toEqual(['run']);
  });
});

describe('helpers', () => {
  const t: FollowUpTarget = {
    kind: 'thank_you',
    subjectId: 'i1',
    companyId: 'co-1',
    companyName: 'Acme',
    jobTitle: 'Backend Engineer',
    anchor: new Date('2026-01-05T15:00:00Z'),
  };
  it('formats dates in UTC and builds the opening', () => {
    expect(longDate(new Date('2026-01-05T23:59:00Z'))).toBe('January 5, 2026');
    expect(openingLine({ ...t, kind: 'check_in' })).toBe(
      'I applied for the Backend Engineer role at Acme on January 5, 2026 and wanted to follow up.',
    );
  });
  it('inserts the opening right after the greeting and refuses a body without one', () => {
    const out = withOpening(
      { subject: 's', body: `Hi ${GREETING_TOKEN},\n\nMiddle.`, factIds: [F1] },
      t,
    );
    expect(out.body).toBe(`Hi ${GREETING_TOKEN},\n\n${openingLine(t)}\n\nMiddle.`);
    expect(() => withOpening({ subject: 's', body: 'Middle.', factIds: [F1] }, t)).toThrow();
  });
  it('prefers a recruiter with an address', () => {
    const tm: StoredContact = { ...kim, id: 'c2', bucket: 'team_member', email: 'tm@acme.example' };
    const hm: StoredContact = {
      ...kim,
      id: 'c3',
      bucket: 'hiring_manager',
      email: 'hm@acme.example',
    };
    expect(pickContact([tm, hm, kim])?.id).toBe('c1');
    expect(pickContact([tm, hm])?.id).toBe('c3');
    expect(pickContact([{ ...kim, email: null }])).toBeNull();
  });
});
