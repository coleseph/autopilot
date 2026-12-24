/**
 * T-601 golden packs (design §11 test 1, AC 1 and AC 2). Three seekers, each with a scripted model
 * reply: a backend engineer with metrics, a designer with no metrics, and a fact-poor career
 * changer whose reply invents a number and a person-naming brief. The assembled pack (questions,
 * map, gaps, asks, surviving stories and brief claims) is compared with a checked-in golden file,
 * with random ids replaced by stable labels. Every saved story cites facts; every kept claim cites
 * a source. Update a golden on purpose with `vitest -u` and review the diff.
 */
import { allowAllConsent } from '@autopilot/llm-gateway/testing';
import { randomUUID } from 'node:crypto';
import { listStories, type DataAccess } from '@autopilot/db';
import {
  createTestDatabase,
  DATABASE_URL,
  seedApplication,
  TEST_TERMS_FLAGS,
  type TestDatabase,
  loginDataAccess,
} from '@autopilot/db/testing';
import {
  createGateway,
  createMemoryLedger,
  type ModelTransport,
  type TransportResponse,
} from '@autopilot/llm-gateway';
import { afterAll, beforeAll, describe, expect, it as vitestIt } from 'vitest';
import { buildPrepPack } from './prep.js';

import { originIt } from '@autopilot/observability/testing';

const it = originIt(vitestIt);
const NOW = new Date('2026-12-19T12:00:00Z');
const USAGE = { inputTokens: 100, outputTokens: 50, cacheReadTokens: 0, cacheWriteTokens: 0 };

interface Seeker {
  readonly name: string;
  readonly family: string | null;
  readonly jobTitle: string;
  readonly posting: string;
  readonly requirements: readonly string[];
  readonly role: { readonly title: string; readonly employer: string; readonly start: string };
  readonly facts: readonly string[];
  /** Skills on the user's profile (requirement coverage for gaps). */
  readonly skills: readonly string[];
  /** The scripted stories, citing facts by index. */
  readonly stories: (f: readonly string[], itemId: string) => unknown;
  readonly claims: readonly { text: string; sourceIds: string[]; topic: string }[];
}

const sentence = (text: string, factIds: string[]) => ({ text, factIds });

const SEEKERS: readonly Seeker[] = [
  {
    name: 'backend',
    family: 'Software Engineering',
    jobTitle: 'Senior Backend Engineer',
    posting:
      'Initech builds payroll software for 3,000 small businesses. The platform team runs Go services on Postgres and Kafka. You will own reliability for the payments path.',
    requirements: ['Go', 'Kafka', 'Terraform'],
    skills: ['Go', 'Kafka', 'Redis'],
    role: { title: 'Backend Engineer', employer: 'Northwind Labs', start: '2018-04-01' },
    facts: [
      'Reduced p95 checkout latency by 40% by moving hot reads to a Redis cache',
      'Led the migration of 12 services from a monolith to Go and Kafka consumers',
      'Ran the on-call rotation for the payments team and cut pages by half',
    ],
    stories: (f, itemId) => ({
      stories: [
        {
          itemId,
          title: 'Checkout latency',
          competencies: ['technical_depth', 'ownership'],
          situation: [],
          task: [],
          action: [
            sentence('Reduced p95 checkout latency by moving hot reads to a Redis cache.', [
              f[0] ?? '',
            ]),
          ],
          result: [sentence('p95 checkout latency fell by 40%.', [f[0] ?? ''])],
        },
        {
          itemId,
          title: 'Monolith to Go services',
          competencies: ['leadership', 'technical_depth'],
          situation: [],
          task: [],
          action: [
            sentence('Led the migration of 12 services to Go and Kafka consumers.', [f[1] ?? '']),
          ],
          result: [],
        },
        {
          itemId,
          title: 'Payments on-call',
          competencies: ['ownership', 'prioritization'],
          situation: [],
          task: [sentence('Ran the on-call rotation for the payments team.', [f[2] ?? ''])],
          action: [sentence('Cut pages for the payments team by half.', [f[2] ?? ''])],
          result: [],
        },
      ],
      declined: null,
    }),
    claims: [
      {
        text: 'Initech builds payroll software for 3,000 small businesses.',
        sourceIds: ['s1'],
        topic: 'product',
      },
      {
        text: 'The platform team runs Go services on Postgres and Kafka.',
        sourceIds: ['s1'],
        topic: 'stack',
      },
      {
        text: 'The role owns reliability for the payments path.',
        sourceIds: ['s1'],
        topic: 'team',
      },
    ],
  },
  {
    name: 'designer',
    family: 'Design and User Research',
    jobTitle: 'Product Designer',
    posting:
      'Initech is hiring a product designer to shape onboarding. You will run research with customers and work closely with engineering.',
    requirements: ['Figma', 'user research'],
    skills: ['Figma'],
    role: { title: 'Product Designer', employer: 'Contoso', start: '2020-01-01' },
    facts: [
      'Redesigned the onboarding flow with research from customer interviews',
      'Built a shared Figma component library with the front-end team',
    ],
    stories: (f, itemId) => ({
      stories: [
        {
          itemId,
          title: 'Onboarding redesign',
          competencies: ['customer_focus'],
          situation: [],
          task: [],
          action: [
            sentence('Redesigned the onboarding flow using research from customer interviews.', [
              f[0] ?? '',
            ]),
          ],
          result: [],
        },
        {
          itemId,
          title: 'Component library',
          competencies: ['collaboration'],
          situation: [],
          task: [],
          action: [
            sentence('Built a shared Figma component library with the front-end team.', [
              f[1] ?? '',
            ]),
          ],
          result: [],
        },
      ],
      declined: null,
    }),
    claims: [
      {
        text: 'Initech is hiring a product designer to shape onboarding.',
        sourceIds: ['s1'],
        topic: 'hiring',
      },
      { text: 'The designer will run research with customers.', sourceIds: ['s1'], topic: 'team' },
    ],
  },
  {
    name: 'career-changer',
    family: null,
    jobTitle: 'Operations Associate',
    posting: 'Initech needs an operations associate to keep vendor records accurate.',
    requirements: ['Excel'],
    skills: [],
    role: { title: 'Teacher', employer: 'Lincoln High School', start: '2016-08-01' },
    facts: ['Planned the yearly schedule for the science department'],
    stories: (f, itemId) => ({
      stories: [
        {
          itemId,
          title: 'Department schedule',
          competencies: ['prioritization'],
          situation: [],
          task: [],
          action: [
            sentence('Planned the yearly schedule for the science department.', [f[0] ?? '']),
          ],
          // Invented: no fact says 30%. The sentence is dropped, the story stays.
          result: [sentence('Cut scheduling conflicts by 30%.', [f[0] ?? ''])],
        },
        {
          itemId,
          // Invented: the whole story rests on a claim no fact supports.
          title: 'Budget owner',
          competencies: ['ownership'],
          situation: [],
          task: [],
          action: [sentence('Managed a $2M budget for the district.', [f[0] ?? ''])],
          result: [],
        },
      ],
      declined: null,
    }),
    claims: [
      { text: 'Jane Doe, the COO, leads operations.', sourceIds: ['s1'], topic: 'team' },
      { text: 'Initech needs an operations associate.', sourceIds: ['s1'], topic: 'hiring' },
    ],
  },
];

function scripted(s: Seeker, facts: readonly string[], itemId: string): ModelTransport {
  return {
    kind: 'replay',
    send(req) {
      const out = req.route === 'companyBrief' ? { claims: s.claims } : s.stories(facts, itemId);
      return Promise.resolve({
        text: JSON.stringify(out),
        stopReason: 'end_turn',
        refusalCategory: null,
        usage: USAGE,
      } satisfies TransportResponse);
    },
  };
}

describe.skipIf(DATABASE_URL === undefined)('T-601 golden prep packs', () => {
  let tdb: TestDatabase;
  let data: DataAccess;
  const one = async (text: string, args: unknown[] = []) =>
    (await tdb.pool.query<{ id: string }>(text, args)).rows[0]?.id ?? '';

  beforeAll(async () => {
    tdb = await createTestDatabase();
    data = await loginDataAccess(tdb, 'worker', { max: 4 });
  });
  afterAll(async () => {
    await data.close();
    await tdb.drop();
  });

  async function seed(s: Seeker) {
    const user = randomUUID();
    await tdb.pool.query('INSERT INTO users (id, workos_user_id, email) VALUES ($1, $2, $3)', [
      user,
      `w_${s.name}`,
      `${s.name}@x.test`,
    ]);
    let titleId: string | null = null;
    if (s.family !== null) {
      const fam =
        (await one('SELECT id FROM title_families WHERE name = $1', [s.family])) ||
        (await one("INSERT INTO title_families (name, track) VALUES ($1, 'tech') RETURNING id", [
          s.family,
        ]));
      titleId = await one(
        'INSERT INTO title_catalog (title, normalized, family_id) VALUES ($1, $2, $3) RETURNING id',
        [s.jobTitle, `${s.jobTitle.toLowerCase()} ${s.name}`, fam],
      );
    }
    const company =
      (await one("SELECT id FROM companies WHERE normalized_name = 'initech'")) ||
      (await one(
        "INSERT INTO companies (name, normalized_name, domain) VALUES ('Initech', 'initech', 'initech.example') RETURNING id",
      ));
    const job = await one(
      `INSERT INTO jobs (title, title_id, company_id, terms_flags, content_hash, description_text,
                         first_seen_at, last_seen_at)
       VALUES ($1, $2, $3, $4::jsonb, $5, $6, $7, $7) RETURNING id`,
      [
        s.jobTitle,
        titleId,
        company,
        JSON.stringify(TEST_TERMS_FLAGS),
        `h-${s.name}`,
        s.posting,
        NOW,
      ],
    );
    const reqIds = new Map<string, string>();
    // Distinct importance in posting order: ids minted in one millisecond do not sort by insert order.
    for (const [i, r] of s.requirements.entries())
      reqIds.set(
        await one(
          "INSERT INTO job_requirements (job_id, kind, text, route, required, importance) VALUES ($1, 'skill', $2, 'test', true, $3) RETURNING id",
          [job, r, 0.8 - i * 0.05],
        ),
        r,
      );
    const role = await one(
      'INSERT INTO experience_items (user_id, title, employer, start_date, is_current) VALUES ($1, $2, $3, $4, true) RETURNING id',
      [user, s.role.title, s.role.employer, s.role.start],
    );
    for (const skill of s.skills)
      await tdb.pool.query('INSERT INTO skills (user_id, name) VALUES ($1, $2)', [user, skill]);
    const facts: string[] = [];
    for (const text of s.facts)
      facts.push(
        await one(
          'INSERT INTO experience_facts (user_id, experience_item_id, text, user_verified_at) VALUES ($1, $2, $3, now()) RETURNING id',
          [user, role, text],
        ),
      );
    const application = await seedApplication(tdb.pool, { userId: user, state: 'queued' });
    await tdb.pool.query('UPDATE applications SET job_id = $1 WHERE id = $2', [job, application]);
    const event = await one(
      "INSERT INTO email_events (user_id, gmail_message_id, category) VALUES ($1, 'm', 'interview_scheduling') RETURNING id",
      [user],
    );
    const item = await one(
      "INSERT INTO interview_items (user_id, email_event_id, application_id, sender_verified, status) VALUES ($1, $2, $3, false, 'to_schedule') RETURNING id",
      [user, event, application],
    );
    return { user, role, facts, application, item, reqIds };
  }

  it.each(SEEKERS.map((s) => [s.name, s] as const))('%s', async (name, s) => {
    const w = await seed(s);
    const out = await buildPrepPack(
      {
        data,
        gateway: createGateway({
          consent: allowAllConsent(),
          transport: scripted(s, w.facts, w.role),
          ledger: createMemoryLedger(),
        }),
        now: () => NOW,
      },
      { userId: w.user, applicationId: w.application, interviewItemId: w.item, stage: 'unknown' },
    );
    expect(out.status).not.toBe('skipped');

    const stories = await data.withUserTx(w.user, (tx) => listStories(tx, w.user));
    // AC 1: every saved story cites the user's facts.
    for (const st of stories) {
      expect(st.factIds.length).toBeGreaterThan(0);
      for (const f of st.factIds) expect(w.facts).toContain(f);
    }
    const packRow = (
      await tdb.pool.query<{
        status: string;
        questions: {
          questions: { key: string; text: string; kind: string; storyIds: string[] }[];
          asks: { key: string }[];
          gaps: Record<string, string>[];
          stories: { outcome: string; dropped: number };
        };
        brief_status: string;
        brief: { claims: { text: string; sourceIds: string[]; topic: string }[] };
      }>(
        'SELECT status, questions, brief_status, brief FROM prep_packs WHERE application_id = $1',
        [w.application],
      )
    ).rows[0];
    // AC 2: every kept claim cites a source that was sent.
    for (const c of packRow?.brief.claims ?? []) {
      expect(c.sourceIds.length).toBeGreaterThan(0);
      for (const id of c.sourceIds) expect(['s1', 's2', 's3', 's4', 's5', 's6']).toContain(id);
    }

    const titleOf = new Map(stories.map((st) => [st.id, st.title]));
    const factLabel = new Map(w.facts.map((f, i) => [f, `fact${String(i)}`]));
    const label = (v: string): string =>
      titleOf.get(v) ?? factLabel.get(v) ?? (w.reqIds.has(v) ? `req:${w.reqIds.get(v) ?? ''}` : v);
    const golden = {
      status: packRow?.status,
      storiesOutcome: packRow?.questions.stories,
      questions: packRow?.questions.questions.map((q) => ({
        key: q.key.startsWith('req:') ? label(q.key.slice(4)) : q.key,
        kind: q.kind,
        text: q.text,
        stories: q.storyIds.map(label),
      })),
      asks: packRow?.questions.asks.map((a) => a.key),
      gaps: packRow?.questions.gaps.map((g) =>
        Object.fromEntries(
          Object.entries(g).map(([k, v]) => [
            k,
            k === 'questionKey' && v.startsWith('req:') ? label(v.slice(4)) : label(v),
          ]),
        ),
      ),
      stories: stories.map((st) => ({
        title: st.title,
        competencies: st.competencies,
        situation: st.situation,
        task: st.task,
        action: st.action,
        result: st.result,
        facts: st.factIds.map(label),
      })),
      brief: { status: packRow?.brief_status, claims: packRow?.brief.claims },
    };
    await expect(`${JSON.stringify(golden, null, 2)}\n`).toMatchFileSnapshot(
      `./__golden__/${name}.json`,
    );
  });
});
