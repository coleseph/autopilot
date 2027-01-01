/**
 * T-704 `application.draft` on real Postgres with DBOS in-process and scripted tailor and cover
 * steps (design section 6): every lane's end state, the Auto cover gate, needs-you and the user's
 * fix starting a new run, a withdraw before or during the draft, a replayed run writing nothing
 * twice, and no draft, fact or posting text in any DBOS table (AC 4).
 */
import { testTraceOrigin } from '@autopilot/contracts/testing';
import { randomUUID } from 'node:crypto';
import { SEND_APPROVAL_VERSION } from '@autopilot/contracts';
import {
  applyTransition,
  gateAutoLaneOnCover,
  loadApplicationDraft,
  recordFormSchema,
  resolveNeedsYouItem,
  writeGrant,
  type DataAccess,
} from '@autopilot/db';
import {
  confirmTermsForTest,
  createTestDatabase,
  DATABASE_URL,
  TEST_TERMS_FLAGS,
  type TestDatabase,
  loginDataAccess,
} from '@autopilot/db/testing';
import { afterAll, beforeAll, describe, expect, it as vitestIt } from 'vitest';
import type { CoverOutcome } from '../cover/cover.js';
import type { TailorOutcome } from '../tailor/tailor.js';
import { registerPrepareAnswers } from '../answers/workflow.js';
import { configureEngine, launchEngine, shutdownEngine } from '../workflows/engine.js';
import type { DraftDeps } from './draft.js';
import { raiseDeadDraft } from './dead.js';
import { draftStartEventId, registerDraftWorkflow, type DraftWorkflowResult } from './workflow.js';

import { originIt } from '@autopilot/observability/testing';

const it = originIt(vitestIt);
const BULLET = 'Moved the order service to PostgreSQL 16 without downtime.';
const LETTER = 'Dear team, I moved the order service to PostgreSQL 16 without downtime.';

describe.skipIf(DATABASE_URL === undefined)('application.draft workflow (T-704)', () => {
  let tdb: TestDatabase;
  let data: DataAccess;
  let workflow: ReturnType<typeof registerDraftWorkflow>;
  let prepare: ReturnType<typeof registerPrepareAnswers>;
  const user = randomUUID();
  let fact = '';
  let job = '';
  let approvedProfile = '';
  let newProfile = '';

  /** What the scripted steps do next; each test sets it. */
  let script: {
    tailor: (applicationId: string) => Promise<TailorOutcome>;
    cover: () => Promise<CoverOutcome>;
  };
  const tailorCalls: string[] = [];

  const okTailor = (): Promise<TailorOutcome> =>
    Promise.resolve({
      kind: 'ok',
      doc: {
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
            bullets: [{ text: BULLET, factIds: [fact] }],
          },
        ],
        skills: ['PostgreSQL'],
      },
      report: { issues: [] } as never,
      factIds: [fact],
      dropped: 0,
      fallbackRoles: 0,
      promptVersion: 'tailor-1',
      costUsdMicros: 1,
    });
  const okCover = (): Promise<CoverOutcome> =>
    Promise.resolve({
      kind: 'ok',
      letter: {} as never,
      text: LETTER,
      factIds: [fact],
      requiresApproval: false,
      issues: [],
      attempts: 1,
      promptVersion: 'cover-1',
      costUsdMicros: 1,
    });

  const q = async <T extends object>(text: string, values: unknown[] = []) =>
    (await tdb.pool.query<T & Record<string, unknown>>(text, values)).rows;
  /** The lane now follows the person's choice on the profile (T-956), not the stored lane. */
  const newApp = async (lane: string, profileId: string | null) => {
    await q('UPDATE profiles SET autonomy = $2 WHERE id = $1', [profileId, lane]);
    return (
      await q<{ id: string }>(
        "INSERT INTO applications (user_id, job_id, profile_id, state, lane, ats) VALUES ($1, $2, $3, 'queued', $4, 'greenhouse') RETURNING id",
        [user, job, profileId, lane],
      )
    )[0]?.id as string;
  };
  const head = async (id: string) =>
    (
      await q<{ state: string; lane: string }>(
        'SELECT state, lane FROM applications WHERE id = $1',
        [id],
      )
    )[0];
  const events = async (id: string) =>
    (
      await q<{ event: string; actor: string; reason: string | null }>(
        'SELECT event, actor, reason FROM application_events WHERE application_id = $1 ORDER BY created_at, id',
        [id],
      )
    ).map((e) => e.event);
  const topics = async (id: string) =>
    (
      await q<{ topic: string }>(
        "SELECT topic FROM outbox WHERE payload->>'applicationId' = $1 ORDER BY created_at, id",
        [id],
      )
    ).map((r) => r.topic);
  const draftOf = (id: string) => data.withUserTx(user, (tx) => loadApplicationDraft(tx, id));
  const run = (applicationId: string, workflowId = `draft-${randomUUID()}`) =>
    workflow.run({ applicationId, userId: user }, { workflowId }) as Promise<DraftWorkflowResult>;
  /** Placed by the lane policy v2 (T-956 part 4) into `lane`, ending in `state`. */
  const placed = (lane: string, state: string): DraftWorkflowResult =>
    ({ kind: 'placed', placement: { kind: 'routed', lane, state } }) as DraftWorkflowResult;

  beforeAll(async () => {
    tdb = await createTestDatabase();
    const url = new URL(`/${tdb.name}`, DATABASE_URL).href;
    await tdb.pool.query('INSERT INTO users (id, workos_user_id, email) VALUES ($1, $2, $3)', [
      user,
      `w_${user}`,
      'd@x.test',
    ]);
    // T-998: an automatic send waits until the person has said who they work for now.
    await tdb.pool.query("INSERT INTO employer_answers (user_id, kind) VALUES ($1, 'none')", [
      user,
    ]);
    fact = (
      await q<{ id: string }>(
        'INSERT INTO experience_facts (user_id, text) VALUES ($1, $2) RETURNING id',
        [user, BULLET],
      )
    )[0]?.id as string;
    // T-956 part 4: the draft step places by the lane policy v2, so the job has a hiring system
    // whose terms are confirmed and a form we can read (one field, answered from the account).
    await confirmTermsForTest(tdb, 'greenhouse');
    await q(
      "INSERT INTO question_intents (key, version, label, risk_class, sensitivity, answer_type, inheritance_rule) VALUES ('email', 1, 'email', 'standard', 'S2', 'email', 'account_only')",
    );
    const company = (
      await q<{ id: string }>(
        "INSERT INTO companies (name, normalized_name) VALUES ('Acme', 'acme') RETURNING id",
      )
    )[0]?.id;
    const board = (
      await q<{ id: string }>(
        "INSERT INTO company_boards (company_id, ats, slug, confirmed_via) VALUES ($1, 'greenhouse', 'acme', 'import') RETURNING id",
        [company],
      )
    )[0]?.id;
    job = (
      await q<{ id: string }>(
        "INSERT INTO jobs (title, company_id, board_id, external_id, canonical_url, terms_flags, content_hash, description_text) VALUES ('Backend Engineer', $2, $3, '123', 'https://boards.greenhouse.io/acme/jobs/123', $1::jsonb, 'h1', 'We need PostgreSQL migrations at scale.') RETURNING id",
        [JSON.stringify(TEST_TERMS_FLAGS), company, board],
      )
    )[0]?.id as string;
    approvedProfile = (
      await q<{ id: string }>(
        "INSERT INTO profiles (user_id, name, cover_template_approved_at) VALUES ($1, 'Main', now()) RETURNING id",
        [user],
      )
    )[0]?.id as string;
    newProfile = (
      await q<{ id: string }>(
        "INSERT INTO profiles (user_id, name) VALUES ($1, 'New') RETURNING id",
        [user],
      )
    )[0]?.id as string;

    data = await loginDataAccess(tdb, 'worker', { max: 4 });
    await data.withSystemTx(
      { scope: 'application_runner', userId: user, reason: 'test', trace: testTraceOrigin() },
      (tx) =>
        recordFormSchema(tx, {
          jobId: job,
          ats: 'greenhouse',
          signature: 'form:draft',
          source: 'api',
          schema: {
            version: 1,
            ats: 'greenhouse',
            source: 'api',
            fields: [
              {
                key: 'email',
                signature: 'p:email',
                label: 'Email',
                family: 'text',
                answerType: 'email',
                options: [],
                required: true,
                section: 'standard',
                sensitivity: 'S1',
                knownIntent: 'email',
              },
            ],
          },
        }),
    );
    // The person's one-time approval to send (T-955), given through the app.
    const web = await loginDataAccess(tdb, 'app');
    await web.withUserTx(user, (tx) =>
      writeGrant(tx, user, {
        approvalId: randomUUID(),
        textVersion: SEND_APPROVAL_VERSION,
        scope: {
          profileIds: [approvedProfile, newProfile],
          dailyLimit: 20,
          minFit: 0,
          excludedCompanyIds: [],
          answerGroups: ['contact'],
        },
        client: 'web',
        at: new Date(),
      }),
    );
    await web.close();
    const deps: DraftDeps = {
      data,
      gateway: {} as never,
      matcher: { match: () => Promise.resolve({ kind: 'unknown' }) },
      tailor: (_d, r) => {
        tailorCalls.push(r.jobId);
        return script.tailor(r.jobId);
      },
      cover: () => script.cover(),
      // T-982: this fixture form has no cover letter field; its letter is scripted, so the form takes one.
      coverSlot: () => ({ kind: 'cover_letter', signature: 'p:cover', as: 'file' }),
      // The pilot switch (T-959) is not under test here: the send route counts as open.
      routeOpen: () => Promise.resolve(true),
    };
    configureEngine({ systemDatabaseUrl: url, logLevel: 'error' });
    workflow = registerDraftWorkflow(deps);
    prepare = registerPrepareAnswers(deps);
    await launchEngine();
  }, 60_000);
  afterAll(async () => {
    await shutdownEngine();
    await data.close();
    await tdb.drop();
  });

  it('One-tap: queued to awaiting_review with the validated draft, its answers prepared first (AC 1)', async () => {
    script = { tailor: okTailor, cover: okCover };
    const id = await newApp('one_tap', approvedProfile);
    expect(await run(id)).toEqual(placed('one_tap', 'awaiting_review'));
    expect(await head(id)).toEqual({ state: 'awaiting_review', lane: 'one_tap' });
    expect(await events(id)).toEqual(['start_draft', 'draft_ready', 'route_to_lane']);
    const d = await draftOf(id);
    expect(d?.coverLetter).toEqual({ text: LETTER, factIds: [fact] });
    const cited = await q<{ ids: string[] }>(
      'SELECT cited_fact_ids AS ids FROM application_drafts WHERE application_id = $1',
      [id],
    );
    expect(cited[0]?.ids).toEqual([fact]);
    // T-956 part 4: the answers are prepared inside this run, before the placement reads them,
    // so routing into review starts no second preparation.
    expect(await topics(id)).not.toContain('workflow.prepare_answers');
    expect(
      await q('SELECT status FROM application_answers WHERE application_id = $1', [id]),
    ).toEqual([{ status: 'ready' }]);
  });

  it('T-956 part 4: the preparation run places an application that is still drafted, once', async () => {
    // What the person's answer and the later day queue: `workflow.prepare_answers` for a drafted
    // application. The run prepares the answers and then places it.
    const id = await newApp('one_tap', approvedProfile);
    await data.withUserTx(user, async (tx) => {
      for (const event of ['start_draft', 'draft_ready'] as const)
        await applyTransition(tx, {
          applicationId: id,
          event,
          actor: 'system',
          trace: testTraceOrigin(),
        });
    });
    await q(
      "INSERT INTO application_drafts (user_id, application_id, resume, cited_fact_ids) VALUES ($1, $2, '{}'::jsonb, ARRAY[$3]::uuid[])",
      [user, id, fact],
    );
    const again = () =>
      prepare.run({ applicationId: id, userId: user }, { workflowId: `prep-${randomUUID()}` });
    expect(await again()).toMatchObject({ status: 'prepared' });
    expect(await head(id)).toEqual({ state: 'awaiting_review', lane: 'one_tap' });
    // A second run (the person pressing "prepare again" in review) prepares and moves nothing.
    await again();
    expect(await events(id)).toEqual(['start_draft', 'draft_ready', 'route_to_lane']);
  });

  it('Manual ends in manual_prep; Auto with an approved template hands off to auto_ready', async () => {
    script = { tailor: okTailor, cover: okCover };
    const manual = await newApp('manual', approvedProfile);
    expect(await run(manual)).toEqual(placed('manual', 'manual_prep'));
    const auto = await newApp('auto', approvedProfile);
    expect(await run(auto)).toEqual(placed('auto', 'auto_ready'));
    // Hand-off only: the state machine wrote workflow.submit; this workflow submits nothing.
    expect(await topics(auto)).toContain('workflow.submit');
  });

  it('T-956 (W2 on #905): a preparation that fails for good still places the application, into review and never for sending', async () => {
    script = { tailor: okTailor, cover: okCover };
    await tdb.pool.query(
      `CREATE FUNCTION test_no_answers() RETURNS trigger LANGUAGE plpgsql AS
       $$ BEGIN RAISE EXCEPTION 'answers cannot be written'; END $$`,
    );
    await tdb.pool.query(
      'CREATE TRIGGER test_no_answers BEFORE INSERT ON application_answers FOR EACH ROW EXECUTE FUNCTION test_no_answers()',
    );
    try {
      // The draft run: an Auto profile with everything in place would be sent (see above).
      const auto = await newApp('auto', approvedProfile);
      expect(await run(auto)).toEqual(placed('one_tap', 'awaiting_review'));
      // The preparation run, for a drafted application (the person's answer, the later day).
      const later = await newApp('auto', approvedProfile);
      await data.withUserTx(user, async (tx) => {
        for (const event of ['start_draft', 'draft_ready'] as const)
          await applyTransition(tx, {
            applicationId: later,
            event,
            actor: 'system',
            trace: testTraceOrigin(),
          });
      });
      await q(
        "INSERT INTO application_drafts (user_id, application_id, resume, cited_fact_ids) VALUES ($1, $2, '{}'::jsonb, ARRAY[$3]::uuid[])",
        [user, later, fact],
      );
      expect(
        await prepare.run(
          { applicationId: later, userId: user },
          { workflowId: `prep-${randomUUID()}` },
        ),
      ).toEqual({ status: 'skipped', reason: 'failed' });
      for (const id of [auto, later]) {
        expect(await head(id)).toEqual({ state: 'awaiting_review', lane: 'one_tap' });
        expect(
          await q('SELECT placement_reasons AS r FROM applications WHERE id = $1', [id]),
        ).toEqual([{ r: ['policy_input_invalid'] }]);
        expect(await topics(id)).not.toContain('workflow.submit');
      }
    } finally {
      await tdb.pool.query('DROP TRIGGER test_no_answers ON application_answers');
      await tdb.pool.query('DROP FUNCTION test_no_answers()');
    }
  }, 120_000);

  it('Auto with an unapproved first cover letter goes to the user as One-tap (condition 3)', async () => {
    script = { tailor: okTailor, cover: okCover };
    const id = await newApp('auto', newProfile);
    expect(await run(id)).toEqual(placed('one_tap', 'awaiting_review'));
    expect(await head(id)).toEqual({ state: 'awaiting_review', lane: 'one_tap' });
    expect(await topics(id)).not.toContain('workflow.submit');
    const audit = await q<{ reason: string; actor: string }>(
      "SELECT reason, actor FROM audit_events WHERE target_id = $1 AND action = 'application.lane_demoted'",
      [id],
    );
    expect(audit).toEqual([{ reason: 'cover_template_unapproved', actor: 'system:draft' }]);
  });

  it('the lane gate is idempotent: a replay writes no second audit row (note 2)', async () => {
    script = { tailor: okTailor, cover: okCover };
    const id = await newApp('auto', newProfile);
    await run(id);
    const again = await data.withUserTx(user, (tx) =>
      gateAutoLaneOnCover(tx, { userId: user, applicationId: id, trace: testTraceOrigin() }),
    );
    expect(again).toBe('moved'); // already routed: only a `drafted` row is touched
    const audit = await q<{ n: number }>(
      "SELECT count(*)::int AS n FROM audit_events WHERE target_id = $1 AND action = 'application.lane_demoted'",
      [id],
    );
    expect(audit[0]?.n).toBe(1);
  });

  it('Auto with no letter keeps its lane even on a new profile', async () => {
    script = {
      tailor: okTailor,
      cover: () => Promise.resolve({ kind: 'needs_you', reason: 'compose_failed' }),
    };
    const id = await newApp('auto', newProfile);
    expect(await run(id)).toEqual(placed('auto', 'auto_ready'));
  });

  it('over budget: needs_you with a reason, no draft; the user’s fix starts a new run (AC 3)', async () => {
    script = {
      tailor: () => Promise.resolve({ kind: 'needs_you', reason: 'over_budget' }),
      cover: okCover,
    };
    const id = await newApp('one_tap', approvedProfile);
    expect(await run(id)).toEqual({ kind: 'needs_you', reason: 'over_budget' });
    expect(await head(id)).toMatchObject({ state: 'needs_you' });
    expect(await draftOf(id)).toBeNull();
    const ev = await q<{ reason: string }>(
      "SELECT reason FROM application_events WHERE application_id = $1 AND event = 'raise_needs_you'",
      [id],
    );
    expect(ev).toEqual([{ reason: 'draft_failed' }]);
    const items = await q<{ id: string; reason: string; workflow_id: string | null }>(
      'SELECT id, reason, workflow_id FROM needs_you_items WHERE application_id = $1',
      [id],
    );
    expect(items).toMatchObject([{ reason: 'over_budget', workflow_id: null }]);

    // The user resolves the item: back to drafting, and the state machine asks for a new run.
    await data.withUserTx(user, (tx) =>
      resolveNeedsYouItem(tx, {
        itemId: items[0]?.id as string,
        actor: `user:${user}`,
        trace: testTraceOrigin(),
        resolution: { action: 'done' },
      }),
    );
    expect(await head(id)).toMatchObject({ state: 'drafting' });
    // (The row was inserted already queued, so this is the only workflow.draft for it.)
    expect((await topics(id)).filter((t) => t === 'workflow.draft')).toHaveLength(1);
    script = { tailor: okTailor, cover: okCover };
    expect(await run(id)).toEqual(placed('one_tap', 'awaiting_review'));
    expect(await draftOf(id)).not.toBeNull();
  });

  it('needs_you and its item commit together: no moment shows the state without the item (T-810)', async () => {
    // A deferred check runs at each commit: an application left in needs_you with no open item
    // fails that transaction. Writing the item in a later step would trip it.
    await q(`CREATE FUNCTION test_needs_you_has_item() RETURNS trigger LANGUAGE plpgsql
      SECURITY DEFINER AS $$ BEGIN
        IF NEW.state = 'needs_you' AND NOT EXISTS (SELECT 1 FROM needs_you_items i
             WHERE i.application_id = NEW.id AND i.resolved_at IS NULL) THEN
          RAISE EXCEPTION 'application % is needs_you with no open item', NEW.id;
        END IF;
        RETURN NULL;
      END $$`);
    await q(`CREATE CONSTRAINT TRIGGER test_needs_you_has_item AFTER UPDATE OF state ON applications
      DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION test_needs_you_has_item()`);
    try {
      script = {
        tailor: () => Promise.resolve({ kind: 'needs_you', reason: 'over_budget' }),
        cover: okCover,
      };
      const id = await newApp('one_tap', approvedProfile);
      expect(await run(id)).toEqual({ kind: 'needs_you', reason: 'over_budget' });
      expect(await head(id)).toMatchObject({ state: 'needs_you' });
    } finally {
      await q('DROP TRIGGER test_needs_you_has_item ON applications');
      await q('DROP FUNCTION test_needs_you_has_item()');
    }
  });

  it('a requeued dead row racing the user’s retry: exactly one draft runs (T-810 condition 1)', async () => {
    script = { tailor: okTailor, cover: okCover };
    await q("UPDATE profiles SET autonomy = 'one_tap' WHERE id = $1", [approvedProfile]);
    const id = (
      await q<{ id: string }>(
        "INSERT INTO applications (user_id, job_id, profile_id, state, lane, ats) VALUES ($1, $2, $3, 'matched', 'one_tap', 'greenhouse') RETURNING id",
        [user, job, approvedProfile],
      )
    )[0]?.id as string;
    await data.withUserTx(user, (tx) =>
      applyTransition(tx, {
        applicationId: id,
        event: 'queue',
        actor: `user:${user}`,
        trace: testTraceOrigin(),
      }),
    );
    const keys = async () =>
      (
        await q<{ key: string; payload: { applicationId: string; userId: string } }>(
          "SELECT idempotency_key AS key, payload FROM outbox WHERE topic = 'workflow.draft' AND payload->>'applicationId' = $1 ORDER BY created_at, id",
          [id],
        )
      ).map((r) => r.key);
    const [deadKey] = await keys();
    // Its delivery died: the dead hook raised needs-you; the user pressed done, back to queued.
    await raiseDeadDraft(data, {
      id: randomUUID(),
      userId: user,
      topic: 'workflow.draft',
      payload: { applicationId: id, userId: user },
      idempotencyKey: deadKey as string,
      attempts: 8,
      leaseId: randomUUID(),
    });
    const items = await q<{ id: string }>(
      'SELECT id FROM needs_you_items WHERE application_id = $1 AND resolved_at IS NULL',
      [id],
    );
    await data.withUserTx(user, (tx) =>
      resolveNeedsYouItem(tx, {
        itemId: items[0]?.id as string,
        actor: `user:${user}`,
        trace: testTraceOrigin(),
        resolution: { action: 'done' },
      }),
    );
    expect(await head(id)).toMatchObject({ state: 'queued' });
    const [, retryKey] = await keys();
    // Ops requeues the old dead row while the retry's row is delivered: both runs start at once.
    const start = (key: string) => {
      const startEventId = draftStartEventId(key) as string;
      return workflow.run(
        { applicationId: id, userId: user, startEventId },
        { workflowId: key },
      ) as Promise<DraftWorkflowResult>;
    };
    const before = tailorCalls.length;
    const [stale, current] = await Promise.all([
      start(deadKey as string),
      start(retryKey as string),
    ]);
    expect(stale).toEqual({ kind: 'ended', at: 'current_run', state: 'superseded' });
    expect(current).toMatchObject({ kind: 'placed', placement: { state: 'awaiting_review' } });
    expect(tailorCalls.length - before).toBe(1);
    expect((await events(id)).filter((e) => e === 'start_draft')).toHaveLength(1);
  });

  it('a withdrawn application ends the run quietly, with no write (condition 1)', async () => {
    script = { tailor: okTailor, cover: okCover };
    const id = await newApp('one_tap', approvedProfile);
    await tdb.pool.query(
      `BEGIN; SELECT set_config('app.state_transition', '${id}', true);
       UPDATE applications SET state = 'withdrawn' WHERE id = '${id}';
       INSERT INTO application_events (user_id, application_id, from_state, to_state, event, actor)
       VALUES ('${user}', '${id}', 'queued', 'withdrawn', 'withdraw', 'user:${user}'); COMMIT;`,
    );
    const before = tailorCalls.length;
    expect(await run(id)).toEqual({ kind: 'ended', at: 'start_draft', state: 'withdrawn' });
    expect(tailorCalls.length).toBe(before);
    expect(await events(id)).toEqual(['withdraw']);
  });

  it('a withdraw that lands while the draft is written stops the save', async () => {
    const id = await newApp('one_tap', approvedProfile);
    script = {
      tailor: async () => {
        await tdb.pool.query(
          `BEGIN; SELECT set_config('app.state_transition', '${id}', true);
           UPDATE applications SET state = 'withdrawn' WHERE id = '${id}';
           INSERT INTO application_events (user_id, application_id, from_state, to_state, event, actor)
           VALUES ('${user}', '${id}', 'drafting', 'withdrawn', 'withdraw', 'user:${user}'); COMMIT;`,
        );
        return okTailor();
      },
      cover: okCover,
    };
    expect(await run(id)).toEqual({ kind: 'ended', at: 'draft', state: 'moved' });
    expect(await draftOf(id)).toBeNull();
    expect(await events(id)).toEqual(['start_draft', 'withdraw']);
  });

  it('a withdraw before a failed draft raises no item: the run ends quietly', async () => {
    const id = await newApp('one_tap', approvedProfile);
    script = {
      tailor: async () => {
        await tdb.pool.query(
          `BEGIN; SELECT set_config('app.state_transition', '${id}', true);
           UPDATE applications SET state = 'withdrawn' WHERE id = '${id}';
           INSERT INTO application_events (user_id, application_id, from_state, to_state, event, actor)
           VALUES ('${user}', '${id}', 'drafting', 'withdrawn', 'withdraw', 'user:${user}'); COMMIT;`,
        );
        return { kind: 'needs_you', reason: 'over_budget' };
      },
      cover: okCover,
    };
    expect(await run(id)).toEqual({ kind: 'ended', at: 'raise_needs_you', state: 'withdrawn' });
    expect(await events(id)).toEqual(['start_draft', 'withdraw']);
    expect(
      await q('SELECT id FROM needs_you_items WHERE application_id = $1', [id]),
      'no item for a withdrawn application',
    ).toEqual([]);
  });

  it('a replayed run with the same id writes nothing twice (AC 2)', async () => {
    script = { tailor: okTailor, cover: okCover };
    const id = await newApp('one_tap', approvedProfile);
    const wid = `draft-${randomUUID()}`;
    const first = await run(id, wid);
    const calls = tailorCalls.length;
    expect(await run(id, wid)).toEqual(first);
    expect(tailorCalls.length).toBe(calls);
    expect(await events(id)).toEqual(['start_draft', 'draft_ready', 'route_to_lane']);
    const rows = await q<{ n: number }>(
      'SELECT count(*)::int AS n FROM application_drafts WHERE application_id = $1',
      [id],
    );
    expect(rows[0]?.n).toBe(1);
  });

  it('no draft, fact or posting text in any DBOS table (AC 4)', async () => {
    const tables = await q<{ t: string }>(
      "SELECT table_name AS t FROM information_schema.tables WHERE table_schema = 'dbos'",
    );
    expect(tables.length).toBeGreaterThan(0);
    for (const { t } of tables) {
      const rows = await q<{ row: string }>(
        `SELECT row_to_json(x)::text AS row FROM dbos."${t}" x`,
      );
      for (const { row } of rows) {
        for (const needle of ['PostgreSQL 16', 'Dear team', 'migrations at scale'])
          expect(row, `dbos.${t}`).not.toContain(needle);
      }
    }
  });
});
