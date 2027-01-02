/** Draft step on real Postgres with scripted tailor and cover steps: what is stored, and when nothing is. */
import { originIt } from '@autopilot/observability/testing';
import { loadApplicationDraft, type DataAccess } from '@autopilot/db';
import {
  createTestDatabase,
  DATABASE_URL,
  TEST_TERMS_FLAGS,
  type TestDatabase,
  loginDataAccess,
} from '@autopilot/db/testing';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it as vitestIt } from 'vitest';
import type { CoverOutcome } from '../cover/cover.js';
import type { TailorOutcome } from '../tailor/tailor.js';
import { draftApplication, fieldLabelsOf, type DraftDeps } from './draft.js';

const it = originIt(vitestIt);

const F1 = '0190f000-0000-7000-8000-000000000001';

const DOC = {
  summary: null,
  sections: [
    {
      roleId: 'r1',
      header: {
        title: 'Engineer',
        employer: 'Acme',
        startDate: null,
        endDate: null,
        isCurrent: true,
      },
      bullets: [{ text: 'Moved orders to PostgreSQL.', factIds: [F1] }],
    },
  ],
  skills: ['PostgreSQL'],
};

const okTailor = (): Promise<TailorOutcome> =>
  Promise.resolve({
    kind: 'ok',
    doc: DOC,
    report: { issues: [] } as never,
    factIds: [F1],
    dropped: 0,
    fallbackRoles: 0,
    promptVersion: 'tailor-1',
    costUsdMicros: 1,
  });

const okCover = (): Promise<CoverOutcome> =>
  Promise.resolve({
    kind: 'ok',
    letter: {} as never,
    text: 'Dear team, I moved orders to PostgreSQL.',
    factIds: [F1],
    requiresApproval: true,
    issues: [],
    attempts: 1,
    promptVersion: 'cover-1',
    costUsdMicros: 1,
  });

describe.skipIf(DATABASE_URL === undefined)('draftApplication (T-412)', () => {
  let tdb: TestDatabase;
  let data: DataAccess;
  const user = randomUUID();
  let app = '';
  let noProfileApp = '';
  let noJobApp = '';
  let noPlaceApp = '';
  let noFormApp = '';
  const one = async (text: string, values: unknown[] = []): Promise<string> =>
    (await tdb.pool.query<{ id: string }>(text, values)).rows[0]?.id ?? '';
  const deps = (over: Partial<DraftDeps> = {}): DraftDeps => ({
    data,
    gateway: {} as never,
    matcher: { match: () => Promise.resolve({ kind: 'unknown' }) },
    routeOpen: () => Promise.resolve(false),
    tailor: okTailor,
    cover: okCover,
    ...over,
  });
  /** Moves a row to `state` the way applyTransition does (the guard trigger needs the event too). */
  const force = (id: string, from: string, state: string) =>
    tdb.pool.query(
      `BEGIN; SELECT set_config('app.state_transition', '${id}', true);
       UPDATE applications SET state = '${state}' WHERE id = '${id}';
       INSERT INTO application_events (user_id, application_id, from_state, to_state, event, actor)
       VALUES ('${user}', '${id}', '${from}', '${state}', 'start_draft', 'system'); COMMIT;`,
    );
  const req = (applicationId: string) => ({ userId: user, applicationId, signoffName: 'Sam' });

  beforeAll(async () => {
    tdb = await createTestDatabase();
    data = await loginDataAccess(tdb, 'worker', { max: 4 });
    await tdb.pool.query('INSERT INTO users (id, workos_user_id, email) VALUES ($1,$2,$3)', [
      user,
      'w_draft',
      'draft@example.test',
    ]);
    const profile = await one(
      "INSERT INTO profiles (user_id, name) VALUES ($1, 'Main') RETURNING id",
      [user],
    );
    const nameField = {
      key: 'full_name',
      signature: 'sig1',
      label: 'Full name',
      family: 'text',
      answerType: 'text',
      options: [],
      required: true,
      section: 'standard',
      sensitivity: 'S1',
    };
    const letterField = {
      ...nameField,
      key: 'cover_letter',
      signature: 'sig2',
      label: 'Cover Letter',
      family: 'file',
      answerType: 'file',
      required: false,
    };
    const formOf = (sig: string, fields: unknown[]) =>
      one(
        "INSERT INTO form_schemas (ats, signature, schema, source, version) VALUES ('greenhouse', $1, $2::jsonb, 'api', 1) RETURNING id",
        [sig, JSON.stringify({ version: 1, ats: 'greenhouse', source: 'api', fields })],
      );
    const jobOf = (hash: string, form: string | null) =>
      one(
        "INSERT INTO jobs (title, terms_flags, content_hash, form_schema_id) VALUES ('Backend Engineer', $1::jsonb, $2, $3) RETURNING id",
        [JSON.stringify(TEST_TERMS_FLAGS), hash, form],
      );
    const job = await jobOf('d1', await formOf('draft', [nameField, letterField]));
    const noPlaceJob = await jobOf('d2', await formOf('draft-none', [nameField]));
    const noFormJob = await jobOf('d3', null);
    const insert = (jobId: string | null, profileId: string | null) =>
      one(
        "INSERT INTO applications (user_id, job_id, profile_id, state, lane, ats) VALUES ($1,$2,$3,'queued','one_tap','greenhouse') RETURNING id",
        [user, jobId, profileId],
      );
    app = await insert(job, profile);
    noProfileApp = await insert(job, null);
    noJobApp = await insert(null, profile);
    noPlaceApp = await insert(noPlaceJob, profile);
    noFormApp = await insert(noFormJob, profile);
    for (const id of [app, noProfileApp, noJobApp, noPlaceApp, noFormApp])
      await force(id, 'queued', 'drafting');
  });
  afterAll(async () => {
    await data.close();
    await tdb.drop();
  });

  it('stores the validated resume and the cover letter, and says the letter needs approval', async () => {
    const out = await draftApplication(deps(), req(app));
    expect(out).toEqual({
      kind: 'ok',
      cover: 'drafted',
      coverRequiresApproval: true,
      promptVersion: 'tailor-1',
    });
    const d = await data.withUserTx(user, (tx) => loadApplicationDraft(tx, app));
    expect(d?.resume).toEqual(DOC);
    expect(d?.coverLetter).toEqual({
      text: 'Dear team, I moved orders to PostgreSQL.',
      factIds: [F1],
    });
    // The labels come from the job's stored form, so review names the employer's own questions.
    expect(d?.fieldLabels).toEqual({ sig1: 'Full name', sig2: 'Cover Letter' });
  });

  it('T-982 AC 2: a form with no place for a letter gets none and makes no cover call', async () => {
    let calls = 0;
    const counting = (): Promise<CoverOutcome> => {
      calls += 1;
      return okCover();
    };
    const out = await draftApplication(deps({ cover: counting }), req(noPlaceApp));
    expect(out).toMatchObject({ kind: 'ok', cover: 'none', coverRequiresApproval: false });
    expect(calls).toBe(0);
    const d = await data.withUserTx(user, (tx) => loadApplicationDraft(tx, noPlaceApp));
    expect(d?.coverLetter).toBeNull();
    expect(d?.resume).toEqual(DOC);
  });

  it('T-982 AC 3: with no saved form a letter is written as today', async () => {
    let calls = 0;
    const counting = (): Promise<CoverOutcome> => {
      calls += 1;
      return okCover();
    };
    const out = await draftApplication(deps({ cover: counting }), req(noFormApp));
    expect(out).toMatchObject({ kind: 'ok', cover: 'drafted' });
    expect(calls).toBe(1);
  });

  it('has no labels when the job has no readable form', () => {
    expect(fieldLabelsOf(null)).toEqual({});
    expect(fieldLabelsOf({ version: 9 })).toEqual({});
  });

  it('a second run replaces the first draft', async () => {
    await draftApplication(
      deps({ cover: () => Promise.resolve({ kind: 'needs_you', reason: 'model_failed' }) }),
      req(app),
    );
    const d = await data.withUserTx(user, (tx) => loadApplicationDraft(tx, app));
    expect(d?.coverLetter).toBeNull();
  });

  it('keeps the resume when the cover letter cannot be written', async () => {
    const out = await draftApplication(
      deps({ cover: () => Promise.resolve({ kind: 'needs_you', reason: 'compose_failed' }) }),
      req(noProfileApp),
    );
    expect(out).toMatchObject({ kind: 'ok', cover: 'none' });
  });

  it('stores nothing when tailoring needs the user', async () => {
    const fresh = await one(
      "INSERT INTO applications (user_id, job_id, state, lane, ats) SELECT $1, job_id, 'queued', 'one_tap', 'greenhouse' FROM applications WHERE id = $2 RETURNING id",
      [user, app],
    );
    await force(fresh, 'queued', 'drafting');
    const out = await draftApplication(
      deps({ tailor: () => Promise.resolve({ kind: 'needs_you', reason: 'no_citable_facts' }) }),
      req(fresh),
    );
    expect(out).toEqual({ kind: 'needs_you', reason: 'no_citable_facts' });
    expect(await data.withUserTx(user, (tx) => loadApplicationDraft(tx, fresh))).toBeNull();
  });

  it('saves nothing once the application has left drafting', async () => {
    const moved = await one(
      "INSERT INTO applications (user_id, job_id, state, lane, ats) SELECT $1, job_id, 'queued', 'one_tap', 'greenhouse' FROM applications WHERE id = $2 RETURNING id",
      [user, app],
    );
    await force(moved, 'queued', 'withdrawn');
    expect(await draftApplication(deps(), req(moved))).toEqual({ kind: 'moved' });
    expect(await data.withUserTx(user, (tx) => loadApplicationDraft(tx, moved))).toBeNull();
  });

  it('reports an application with no job or one that is not the user’s', async () => {
    expect(await draftApplication(deps(), req(noJobApp))).toEqual({
      kind: 'needs_you',
      reason: 'no_job',
    });
    expect(await draftApplication(deps(), req(randomUUID()))).toEqual({
      kind: 'needs_you',
      reason: 'application_not_found',
    });
    const other = randomUUID();
    await tdb.pool.query('INSERT INTO users (id, workos_user_id, email) VALUES ($1,$2,$3)', [
      other,
      'w_other',
      'o@example.test',
    ]);
    expect(
      await draftApplication(deps(), { userId: other, applicationId: app, signoffName: null }),
    ).toEqual({ kind: 'needs_you', reason: 'application_not_found' });
  });
});
