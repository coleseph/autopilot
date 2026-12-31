/**
 * T-844 against a real database and a scripted model: someone with no job and two projects gets a
 * resume draft and practice stories, every line cites a fact, and a line that calls a project a job
 * is removed on the way.
 */
import { listStories, type DataAccess } from '@autopilot/db';
import {
  createTestDatabase,
  DATABASE_URL,
  loginDataAccess,
  TEST_TERMS_FLAGS,
  type TestDatabase,
} from '@autopilot/db/testing';
import { createGateway, createMemoryLedger, type TransportRequest } from '@autopilot/llm-gateway';
import { allowAllConsent } from '@autopilot/llm-gateway/testing';
import { originIt } from '@autopilot/observability/testing';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it as vitestIt } from 'vitest';
import { buildPrepPack } from '../coach/prep.js';
import { tailorResumeForJob } from './tailor.js';

const it = originIt(vitestIt);
const USAGE = { inputTokens: 100, outputTokens: 50, cacheReadTokens: 0, cacheWriteTokens: 0 };

describe.skipIf(DATABASE_URL === undefined)('T-844: no jobs, two projects', () => {
  let tdb: TestDatabase;
  let data: DataAccess;
  const user = randomUUID();
  let jobId = '';
  let application = '';
  /** One project from a resume import, one typed by hand: they are stored differently. */
  let imported = '';
  let typed = '';
  let bus = '';
  let recipes = '';
  let interview = '';

  const one = async (text: string, values: unknown[] = []) =>
    (await tdb.pool.query<{ id: string }>(text, values)).rows[0]?.id ?? '';
  const gateway = (reply: (req: TransportRequest) => unknown, seen: TransportRequest[] = []) =>
    createGateway({
      consent: allowAllConsent(),
      ledger: createMemoryLedger(),
      transport: {
        kind: 'replay',
        send(req) {
          seen.push(req);
          return Promise.resolve({
            text: JSON.stringify(reply(req)),
            stopReason: 'end_turn',
            refusalCategory: null,
            usage: USAGE,
          });
        },
      },
    });

  beforeAll(async () => {
    tdb = await createTestDatabase();
    data = await loginDataAccess(tdb, 'worker', { max: 4 });
    await tdb.pool.query(
      "INSERT INTO users (id, workos_user_id, email, display_name) VALUES ($1, 'w_g', 'g@example.test', 'Sam Rivera')",
      [user],
    );
    bus = await one(
      "INSERT INTO experience_facts (user_id, text, tools, user_verified_at) VALUES ($1, 'Built a React page that shows the next campus bus', ARRAY['React'], now()) RETURNING id",
      [user],
    );
    imported = await one(
      "INSERT INTO projects (user_id, name, fact_ids) VALUES ($1, 'Campus Bus Tracker', $2::uuid[]) RETURNING id",
      [user, [bus]],
    );
    typed = await one(
      "INSERT INTO experience_items (user_id, title, kind) VALUES ($1, 'Recipe Finder', 'project') RETURNING id",
      [user],
    );
    recipes = await one(
      "INSERT INTO experience_facts (user_id, experience_item_id, text, tools, user_verified_at) VALUES ($1, $2, 'Stored 900 recipes in a SQL database', ARRAY['SQL'], now()) RETURNING id",
      [user, typed],
    );
    const company = await one("INSERT INTO companies (name) VALUES ('Globex') RETURNING id");
    jobId = await one(
      "INSERT INTO jobs (title, company_id, terms_flags, content_hash, description_text) VALUES ('Junior Engineer', $1, $2::jsonb, 'h-grad', 'Globex builds maps.') RETURNING id",
      [company, JSON.stringify(TEST_TERMS_FLAGS)],
    );
    application = await one(
      "INSERT INTO applications (user_id, state, lane, ats, job_id) VALUES ($1, 'queued', 'one_tap', 'greenhouse', $2) RETURNING id",
      [user, jobId],
    );
    const event = await one(
      "INSERT INTO email_events (user_id, gmail_message_id, category) VALUES ($1, 'm1', 'interview_scheduling') RETURNING id",
      [user],
    );
    interview = await one(
      "INSERT INTO interview_items (user_id, email_event_id, application_id, sender_verified, status) VALUES ($1, $2, $3, false, 'to_schedule') RETURNING id",
      [user, event, application],
    );
  });
  afterAll(async () => {
    await data.close();
    await tdb.drop();
  });

  it('T-844 AC 1: gets a resume draft with fact ids, and nothing in it is a job', async () => {
    const seen: TransportRequest[] = [];
    const out = await tailorResumeForJob(
      {
        data,
        gateway: gateway(
          () => ({
            summary: { text: 'Engineer who built a React page', factIds: [bus] },
            sections: [
              {
                roleId: imported,
                bullets: [
                  { text: 'Built a React page that shows the next campus bus', factIds: [bus] },
                  { text: 'Worked as an intern on a React page', factIds: [bus] },
                ],
              },
              {
                roleId: typed,
                bullets: [{ text: 'Stored 900 recipes in a SQL database', factIds: [recipes] }],
              },
            ],
            skills: ['SQL'],
          }),
          seen,
        ),
      },
      { userId: user, jobId },
    );
    expect(out.kind).toBe('ok');
    if (out.kind !== 'ok') return;
    expect(seen[0]?.user).toContain('"kind":"project"');
    expect(out.report.ok).toBe(true);
    expect(out.dropped).toBe(2);
    expect(out.doc.summary).toBeNull();
    expect(out.doc.sections.map((s) => s.header.kind)).toEqual(['project', 'project']);
    expect(new Set(out.factIds)).toEqual(new Set([bus, recipes]));
    expect(out.doc.sections.flatMap((s) => s.bullets).every((b) => b.factIds.length > 0)).toBe(
      true,
    );
  });

  it('T-844 AC 1: gets at least two practice stories with fact ids', async () => {
    const story = (itemId: string, title: string, text: string, factId: string) => ({
      itemId,
      title,
      competencies: ['ownership'],
      situation: [{ text: 'I worked at a company as a developer.', factIds: [factId] }],
      task: [],
      action: [{ text, factIds: [factId] }],
      result: [],
    });
    const out = await buildPrepPack(
      {
        data,
        now: () => new Date('2026-12-30T12:00:00Z'),
        gateway: gateway((req) =>
          req.route === 'companyBrief'
            ? { claims: [] }
            : {
                stories: [
                  story(
                    imported,
                    'Campus bus page',
                    'I built a React page that shows the next campus bus.',
                    bus,
                  ),
                  story(
                    typed,
                    'Recipe database',
                    'I stored 900 recipes in a SQL database.',
                    recipes,
                  ),
                ],
                declined: null,
              },
        ),
      },
      { userId: user, applicationId: application, interviewItemId: interview, stage: 'unknown' },
    );
    expect(out).toMatchObject({ storiesOutcome: 'ok', stories: 2 });
    const stories = await data.withUserTx(user, (tx) => listStories(tx, user));
    expect(stories.map((s) => s.factIds).sort()).toEqual([[bus], [recipes]].sort());
    // The planted "I worked at a company as a developer" is gone from both.
    expect(stories.map((s) => s.situation)).toEqual([null, null]);
  });
});
