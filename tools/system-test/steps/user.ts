/**
 * T-810: the steps every later journey repeats for a user, on the real API (the same calls the core
 * journey makes in its steps 1 to 4): a profile, a resume import with confirmed facts, a posting on
 * a fixture board, and an accepted match drafted to review. Raw SQL is limited to what the harness
 * plays (a board row, a due time); the user's own actions all go through the API.
 */
import { startFixtureServer } from '../../../fixtures/ats/src/index.js';
import type { SystemFixtures } from '../../../fixtures/system/src/index.js';
import {
  makePdf,
  RESUME_LINES,
} from '../../../apps/workers/src/resume/sandbox/__tests__/fixtures.js';
import type pg from 'pg';
import type { Api } from '../session.js';
import { waitFor } from '../wait.js';
import { FIXTURE_BOARD, FIXTURE_VARIANT, fixtureJobId } from './extension.js';

export interface Onboarded {
  readonly profileId: string;
  readonly fileId: string;
  readonly factIds: readonly string[];
}

/** A profile for Software Engineer, the legal name, and a confirmed resume import. */
export async function onboard(api: Api, pool: pg.Pool, who: { first: string }): Promise<Onboarded> {
  const { rows } = await pool.query<{ id: string }>(
    `SELECT id FROM title_catalog WHERE lower(title) = 'software engineer' LIMIT 1`,
  );
  const titleId = rows[0]?.id;
  if (titleId === undefined) throw new Error('the curated catalog has no Software Engineer');
  const profile = await api.profiles.create({
    body: { name: 'Engineering', titles: [{ titleId }], fitThreshold: 50 },
  });
  await api.answers.put({ params: { intentKey: 'first_name' }, body: { value: who.first } });
  await api.answers.put({ params: { intentKey: 'last_name' }, body: { value: 'Example' } });
  const pdf = makePdf([RESUME_LINES]);
  const up = await api.files.createUpload({
    body: {
      purpose: 'resume',
      filename: 'resume.pdf',
      contentType: 'application/pdf',
      sizeBytes: pdf.length,
    },
  });
  const put = await fetch(up.uploadUrl, {
    method: 'PUT',
    headers: up.uploadHeaders,
    body: new Uint8Array(pdf),
  });
  if (put.status !== 200) throw new Error(`upload PUT answered ${String(put.status)}`);
  await api.files.complete({ params: { id: up.fileId } });
  await waitFor(`${who.first}: upload scanned clean`, {
    pool,
    probe: async () => {
      const f = await api.files.get({ params: { id: up.fileId } });
      return { done: f.status === 'clean', seen: `scan ${f.status}` };
    },
  });
  const imp = await api.experience.importsCreate({ body: { fileId: up.fileId } });
  await waitFor(`${who.first}: resume import ready`, {
    pool,
    timeoutMs: 120_000,
    probe: async () => {
      const i = await api.experience.importsGet({ params: { importId: imp.id } });
      return { done: i.status === 'review' || i.status === 'done', seen: `import ${i.status}` };
    },
  });
  const bank = await api.experience.get({});
  const facts = bank.items.flatMap((it) => it.facts);
  for (const f of facts)
    await api.experience.factUpdate({ params: { factId: f.id }, body: { verified: true } });
  return { profileId: profile.id, fileId: up.fileId, factIds: facts.map((f) => f.id) };
}

interface FixtureQuestion {
  readonly label: string;
  readonly required: boolean;
  readonly fields: readonly { readonly name: string; readonly type: string }[];
}

let questions: readonly FixtureQuestion[] | undefined;

/** The fixture ATS form's questions, read once (the same form the core journey fills). */
async function fixtureQuestions(): Promise<readonly FixtureQuestion[]> {
  if (questions !== undefined) return questions;
  const ats = await startFixtureServer();
  try {
    const origin = new URL(ats.applyUrl('greenhouse', FIXTURE_VARIANT)).origin;
    const res = await fetch(
      `${origin}/greenhouse/boards-api/v1/boards/${FIXTURE_BOARD}/jobs/${fixtureJobId()}?questions=true`,
    );
    questions = ((await res.json()) as { questions: FixtureQuestion[] }).questions;
    return questions;
  } finally {
    await ats.close();
  }
}

export interface PostingSpec {
  /** A Greenhouse board slug; one company per board. */
  readonly board: string;
  readonly company: string;
  readonly jobs: readonly { readonly id: string; readonly title: string }[];
}

/** Puts postings on a fixture board and makes the board due, so the next scheduler tick finds them. */
export async function postJobs(
  fixtures: SystemFixtures,
  pool: pg.Pool,
  spec: PostingSpec,
): Promise<void> {
  const qs = await fixtureQuestions();
  fixtures.boards.set(
    'greenhouse',
    spec.board,
    spec.jobs.map((j) => ({
      id: j.id,
      title: j.title,
      workplace: 'remote',
      description:
        `${spec.company} is hiring a ${j.title.toLowerCase()} to own latency and billing services. ` +
        'You will work in TypeScript and Postgres, and mentor engineers.',
      applyUrl: `https://127.0.0.1:4443/greenhouse/${spec.board}/jobs/${j.id}`,
      questions: qs,
    })),
  );
  const company = await pool.query<{ id: string }>(
    `INSERT INTO companies (name, normalized_name) VALUES ($1, lower($1)) RETURNING id`,
    [spec.company],
  );
  await pool.query(
    `INSERT INTO company_boards (company_id, ats, slug, due_at, confirmed_via) VALUES ($1, 'greenhouse', $2, now(), 'import')`,
    [company.rows[0]?.id, spec.board],
  );
}

/** Waits until the scheduler has found `count` jobs on the fixture boards. */
export async function jobsFound(pool: pg.Pool, count: number): Promise<void> {
  await waitFor(`${String(count)} jobs found`, {
    pool,
    timeoutMs: 120_000,
    probe: async () => {
      const r = await pool.query<{ n: number }>('SELECT count(*)::int AS n FROM jobs');
      const n = r.rows[0]?.n ?? 0;
      return { done: n >= count, seen: `${String(n)} jobs` };
    },
  });
}

/** Waits until `count` items are in the profile's queue, and returns them. */
export async function queued(api: Api, pool: pg.Pool, profileId: string, count: number) {
  const items = await waitFor(`queue has ${String(count)} item(s)`, {
    pool,
    timeoutMs: 150_000,
    probe: async () => {
      const q = await api.queue.list({ params: { profileId }, query: {} });
      return {
        done: q.items.length >= count,
        seen: `queue ${String(q.items.length)}, held ${JSON.stringify(q.held)}`,
        value: q,
      };
    },
  });
  if (items === undefined) throw new Error('queue probe returned nothing');
  return items;
}

/** Accepts a match and waits for the draft to reach review; returns the application id. */
export async function acceptAndDraft(api: Api, pool: pg.Pool, matchId: string): Promise<string> {
  const accepted = await api.queue.accept({ params: { matchId } });
  const applicationId = accepted.applicationId;
  await waitFor('draft ready for review', {
    pool,
    timeoutMs: 150_000,
    probe: async () => {
      const r = await pool.query<{ state: string }>(
        'SELECT state FROM applications WHERE id = $1',
        [applicationId],
      );
      const state = r.rows[0]?.state ?? 'missing';
      return { done: state === 'awaiting_review', seen: `application ${state}` };
    },
  });
  return applicationId;
}
