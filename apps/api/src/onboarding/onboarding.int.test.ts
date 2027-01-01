/** T-208 onboarding progress on real Postgres: ordering, preconditions, resume and isolation. */
import { originIt } from '@autopilot/observability/testing';
import { type DataAccess } from '@autopilot/db';
import {
  createTestDatabase,
  DATABASE_URL,
  type TestDatabase,
  loginDataAccess,
} from '@autopilot/db/testing';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it as vitestIt } from 'vitest';
import { AI_CONSENT_VERSION } from '@autopilot/contracts';
import { createAiConsentService } from '../ai-consent/service';
import { createOnboardingService } from './service';

const it = originIt(vitestIt);

describe.skipIf(DATABASE_URL === undefined)('onboarding service (T-208)', () => {
  let tdb: TestDatabase;
  let data: DataAccess;
  let selfIdDone = false;
  const a = randomUUID();
  const b = randomUUID();
  const q = (text: string, params: unknown[] = []) => tdb.pool.query(text, params);
  // A fresh service per call stands in for "leave and come back": nothing is held in memory.
  const svc = () =>
    createOnboardingService({
      answers: { selfIdComplete: () => Promise.resolve(selfIdDone) },
      aiConsent: createAiConsentService(),
    });
  const answerConsent = (u: string, answer: 'granted' | 'declined') =>
    data.withUserTx(u, (tx) =>
      createAiConsentService().record(tx, u, {
        answer,
        version: AI_CONSENT_VERSION,
        client: 'web',
      }),
    );
  /** A fact the person wrote themselves (T-741): it may be used and needs no review. */
  const confirmedFact = (u: string, text = 'Led the move to a new billing system') =>
    q(`INSERT INTO experience_facts (user_id, text, origin) VALUES ($1, $2, 'user')`, [u, text]);
  const newUser = async () => {
    const id = randomUUID();
    await q('INSERT INTO users (id, workos_user_id, email) VALUES ($1,$2,$3)', [
      id,
      `wos_${id}`,
      `${id}@example.test`,
    ]);
    return id;
  };
  const get = (u: string) => data.withUserTx(u, (tx) => svc().get(tx, u));
  const record = (
    u: string,
    step: Parameters<ReturnType<typeof svc>['record']>[2],
    o: 'done' | 'skipped',
  ) => data.withUserTx(u, (tx) => svc().record(tx, u, step, o));

  beforeAll(async () => {
    tdb = await createTestDatabase();
    data = await loginDataAccess(tdb, 'app', { max: 4 });
    for (const id of [a, b])
      await q('INSERT INTO users (id, workos_user_id, email) VALUES ($1,$2,$3)', [
        id,
        `wos_${id}`,
        `${id}@example.test`,
      ]);
  });
  afterAll(async () => {
    await data.close();
    await tdb.drop();
  });

  it('starts at the first step and refuses to jump ahead or skip a required step', async () => {
    expect((await get(a)).currentStep).toBe('titles');
    await expect(record(a, 'profile', 'done')).rejects.toMatchObject({ code: 'conflict' });
    await expect(record(a, 'titles', 'skipped')).rejects.toMatchObject({ code: 'conflict' });
  });

  it('checks server-side preconditions before recording done', async () => {
    await expect(record(a, 'titles', 'done')).rejects.toThrow(/precondition_unmet:titles/);
    await q(`INSERT INTO profiles (user_id, name, is_default) VALUES ($1,'main', true)`, [a]);
    await q(
      `INSERT INTO profile_titles (user_id, profile_id, title_id)
       SELECT $1, p.id, (SELECT id FROM title_catalog ORDER BY id LIMIT 1) FROM profiles p WHERE p.user_id = $1`,
      [a],
    );
    await record(a, 'titles', 'done');
    // A profile that was archived again is no profile: the step waits for an active one.
    await q(`UPDATE profiles SET archived_at = now() WHERE user_id = $1`, [a]);
    await expect(record(a, 'profile', 'done')).rejects.toThrow(/precondition_unmet:profile/);
    await q(`UPDATE profiles SET archived_at = NULL WHERE user_id = $1`, [a]);
    expect((await record(a, 'profile', 'done')).currentStep).toBe('targets');
    await expect(record(a, 'targets', 'done')).rejects.toThrow(/precondition_unmet:targets/);
    await q(
      `INSERT INTO profile_preferences (user_id, profile_id, work_modes) SELECT $1, id, '{remote}' FROM profiles WHERE user_id = $1`,
      [a],
    );
    // The consent step waits for an answer (T-924); it is never recorded through the stepper.
    expect((await record(a, 'targets', 'done')).currentStep).toBe('ai_consent');
    await expect(record(a, 'resume', 'done')).rejects.toMatchObject({ code: 'conflict' });
    await expect(record(a, 'ai_consent', 'done')).rejects.toThrow(/answered_elsewhere/);
    // Not now is an answer too, and it moves the step on.
    expect(await answerConsent(a, 'declined')).toMatchObject({ answer: 'declined' });
    expect((await get(a)).currentStep).toBe('resume');
    expect(
      (
        await q('SELECT 1 FROM onboarding_steps WHERE user_id = $1 AND step = $2', [
          a,
          'ai_consent',
        ])
      ).rowCount,
    ).toBe(0);
    await confirmedFact(a);
    await record(a, 'resume', 'done');
    await record(a, 'fact_review', 'done');
    await expect(record(a, 'standard_questions', 'done')).rejects.toThrow(
      /precondition_unmet:standard_questions/,
    );
    await expect(record(a, 'standard_questions', 'done')).rejects.toMatchObject({
      details: [{ path: 'step', code: 'precondition_unmet' }],
    });
    selfIdDone = true;
    expect((await record(a, 'standard_questions', 'done')).currentStep).toBe('title_pack');
  });

  it('leaving and returning resumes at the same step (AC 2)', async () => {
    const before = await get(a);
    const after = await get(a); // a new service instance, a new transaction
    expect(after).toEqual(before);
    expect(after.currentStep).toBe('title_pack');
    expect(after.steps.filter((s) => s.status === 'done').map((s) => s.id)).toEqual([
      'titles',
      'profile',
      'targets',
      'ai_consent',
      'resume',
      'fact_review',
      'standard_questions',
    ]);
  });

  it('allows declining the inbox and the extension, and completes once every step has an outcome', async () => {
    await record(a, 'title_pack', 'skipped');
    await q(`UPDATE profiles SET autonomy = 'one_tap' WHERE user_id = $1`, [a]);
    await record(a, 'autonomy', 'done');
    await record(a, 'send_approval', 'done');
    await record(a, 'inbox', 'skipped');
    expect((await get(a)).complete).toBe(false);
    await record(a, 'extension', 'skipped');
    await q(`UPDATE profiles SET last_matched_at = now() WHERE user_id = $1`, [a]);
    const last = await record(a, 'first_results', 'done');
    expect(last).toMatchObject({ complete: true, currentStep: null });
  });

  it('redoing an earlier step is allowed and keeps the later outcomes', async () => {
    const view = await record(a, 'titles', 'done');
    expect(view.complete).toBe(true);
  });

  it('does not push an account that is already past the consent step back to it (D6)', async () => {
    const c = randomUUID();
    await q('INSERT INTO users (id, workos_user_id, email) VALUES ($1,$2,$3)', [
      c,
      `wos_${c}`,
      `${c}@example.test`,
    ]);
    await q('INSERT INTO onboarding_steps (user_id, step, outcome) VALUES ($1,$2,$3)', [
      c,
      'titles',
      'done',
    ]);
    await q('INSERT INTO onboarding_steps (user_id, step, outcome) VALUES ($1,$2,$3)', [
      c,
      'resume',
      'done',
    ]);
    const view = await get(c);
    expect(view.steps.find((s) => s.id === 'ai_consent')?.status).toBe('done');
    expect(view.currentStep).toBe('profile');
  });

  it('T-869 AC 1: steps that sign-up ticked do not answer the AI question for the person', async () => {
    const c = randomUUID();
    await q('INSERT INTO users (id, workos_user_id, email) VALUES ($1,$2,$3)', [
      c,
      `wos_${c}`,
      `${c}@example.test`,
    ]);
    for (const step of ['titles', 'profile', 'targets'])
      await q('INSERT INTO onboarding_steps (user_id, step, outcome) VALUES ($1,$2,$3)', [
        c,
        step,
        'done',
      ]);
    const view = await get(c);
    expect(view.currentStep).toBe('ai_consent');
    expect(view.steps.find((x) => x.id === 'send_approval')?.status).not.toBe('done');
    await expect(record(c, 'resume', 'done')).rejects.toMatchObject({ code: 'conflict' });
    await answerConsent(c, 'granted');
    expect((await get(c)).currentStep).toBe('resume');
  });

  it('finishes the sending step with either choice and never pushes a past account back to it (T-955)', async () => {
    const d = randomUUID();
    await q('INSERT INTO users (id, workos_user_id, email) VALUES ($1,$2,$3)', [
      d,
      `wos_${d}`,
      `${d}@example.test`,
    ]);
    for (const step of ['titles', 'profile', 'resume', 'inbox'])
      await q('INSERT INTO onboarding_steps (user_id, step, outcome) VALUES ($1,$2,$3)', [
        d,
        step,
        'done',
      ]);
    const view = await get(d);
    expect(view.steps.find((s) => s.id === 'send_approval')?.status).toBe('done');
    expect(view.currentStep).toBe('fact_review');
    // Choosing to review everything has no approval behind it: the step is simply recorded.
    const f = randomUUID();
    await q('INSERT INTO users (id, workos_user_id, email) VALUES ($1,$2,$3)', [
      f,
      `wos_${f}`,
      `${f}@example.test`,
    ]);
    for (const step of [
      'titles',
      'profile',
      'resume',
      'fact_review',
      'standard_questions',
      'title_pack',
      'targets',
    ])
      await q('INSERT INTO onboarding_steps (user_id, step, outcome) VALUES ($1,$2,$3)', [
        f,
        step,
        'done',
      ]);
    await q('INSERT INTO onboarding_steps (user_id, step, outcome) VALUES ($1,$2,$3)', [
      f,
      'autonomy',
      'done',
    ]);
    expect((await get(f)).currentStep).toBe('send_approval');
    await expect(record(f, 'send_approval', 'skipped')).rejects.toMatchObject({
      message: 'not_skippable',
    });
    expect((await record(f, 'send_approval', 'done')).currentStep).toBe('inbox');
  });

  it('keeps each user separate', async () => {
    expect((await get(b)).currentStep).toBe('titles');
    expect((await q('SELECT 1 FROM onboarding_steps WHERE user_id = $1', [b])).rowCount).toBe(0);
  });

  it("T-853 AC 2: no step is ticked on the person's word when the server can check it", async () => {
    const u = await newUser();
    for (const step of ['titles', 'profile', 'targets', 'fact_review'])
      await q('INSERT INTO onboarding_steps (user_id, step, outcome) VALUES ($1,$2,$3)', [
        u,
        step,
        'done',
      ]);
    await answerConsent(u, 'granted');
    expect((await get(u)).currentStep).toBe('resume');
    // No import and no fact: the resume is not there.
    await expect(record(u, 'resume', 'done')).rejects.toThrow(/precondition_unmet:resume/);
    // An import that was read to the end is a resume; its facts still wait for the review.
    await q(`INSERT INTO resume_imports (user_id, status) VALUES ($1, 'review')`, [u]);
    await record(u, 'resume', 'done');
    await expect(record(u, 'fact_review', 'done')).rejects.toThrow(
      /precondition_unmet:fact_review/,
    );
    await confirmedFact(u);
    await q(
      `INSERT INTO experience_facts (user_id, text, origin, source_import_id, span_start, span_end)
       SELECT $1, 'Ran the support desk', 'resume', id, 0, 5 FROM resume_imports WHERE user_id = $1`,
      [u],
    );
    // A resume fact nobody has confirmed or set aside still waits.
    await expect(record(u, 'fact_review', 'done')).rejects.toThrow(
      /precondition_unmet:fact_review/,
    );
    await q(
      `UPDATE experience_facts SET never_use = true WHERE user_id = $1 AND origin = 'resume'`,
      [u],
    );
    await record(u, 'fact_review', 'done');
    // Later steps wait for their own data, too.
    selfIdDone = true;
    await record(u, 'standard_questions', 'done');
    await expect(record(u, 'title_pack', 'done')).rejects.toThrow(/precondition_unmet:title_pack/);
    await record(u, 'title_pack', 'skipped');
    await expect(record(u, 'autonomy', 'done')).rejects.toThrow(/precondition_unmet:autonomy/);
    await q(`INSERT INTO user_settings (user_id, default_autonomy) VALUES ($1, 'manual')`, [u]);
    await record(u, 'autonomy', 'done');
    await record(u, 'send_approval', 'done');
    await expect(record(u, 'inbox', 'done')).rejects.toThrow(/precondition_unmet:inbox/);
    await record(u, 'inbox', 'skipped');
    await expect(record(u, 'extension', 'done')).rejects.toThrow(/precondition_unmet:extension/);
    await record(u, 'extension', 'skipped');
    // The first jobs are there once the first match run has finished.
    await expect(record(u, 'first_results', 'done')).rejects.toThrow(
      /precondition_unmet:first_results/,
    );
    // Once the run has finished they are ticked by the server, with no press.
    await q(
      `INSERT INTO profiles (user_id, name, is_default, last_matched_at) VALUES ($1,'main', true, now())`,
      [u],
    );
    const done = await get(u);
    expect(done.steps.find((s) => s.id === 'first_results')?.status).toBe('done');
    expect(done.complete).toBe(true);
  });

  it('T-853 D2: an account past the old place step is not pushed back, and an AI answer alone passes nothing', async () => {
    selfIdDone = false;
    const old = await newUser();
    for (const step of ['titles', 'profile', 'resume', 'fact_review'])
      await q('INSERT INTO onboarding_steps (user_id, step, outcome) VALUES ($1,$2,$3)', [
        old,
        step,
        'done',
      ]);
    const view = await get(old);
    expect(view.steps.find((s) => s.id === 'targets')?.status).toBe('done');
    expect(view.currentStep).toBe('standard_questions');
    const fresh = await newUser();
    await answerConsent(fresh, 'granted');
    const v = await get(fresh);
    expect(v.currentStep).toBe('titles');
    expect(v.steps.find((s) => s.id === 'targets')?.status).toBe('upcoming');
    expect(v.steps.find((s) => s.id === 'ai_consent')?.status).toBe('done');
  });

  it('T-853 AC 2: the resume and the fact review are ticked by the server once their data is there', async () => {
    selfIdDone = false;
    const u = await newUser();
    for (const step of ['titles', 'profile', 'targets'])
      await q('INSERT INTO onboarding_steps (user_id, step, outcome) VALUES ($1,$2,$3)', [
        u,
        step,
        'done',
      ]);
    // Data alone passes no legal step: the AI question is still asked first.
    await confirmedFact(u);
    const before = await get(u);
    expect(before.currentStep).toBe('ai_consent');
    await answerConsent(u, 'declined');
    const after = await get(u);
    expect(after.steps.find((s) => s.id === 'resume')?.status).toBe('done');
    expect(after.steps.find((s) => s.id === 'fact_review')?.status).toBe('done');
    expect(after.currentStep).toBe('standard_questions');
    // An unconfirmed resume fact opens the review again, with no row written for either step.
    await q(`INSERT INTO resume_imports (user_id, status) VALUES ($1, 'review')`, [u]);
    await q(
      `INSERT INTO experience_facts (user_id, text, origin, source_import_id, span_start, span_end)
       SELECT $1, 'Ran the support desk', 'resume', id, 0, 5 FROM resume_imports WHERE user_id = $1`,
      [u],
    );
    expect((await get(u)).currentStep).toBe('fact_review');
    expect(
      (await q('SELECT step FROM onboarding_steps WHERE user_id = $1 ORDER BY step', [u])).rows,
    ).toEqual([{ step: 'profile' }, { step: 'targets' }, { step: 'titles' }]);
  });

  it('T-853 D4: later steps are due once an application is prepared or about to go, and tick themselves when done', async () => {
    selfIdDone = false;
    const u = await newUser();
    for (const step of ['titles', 'profile', 'targets', 'resume', 'fact_review'])
      await q('INSERT INTO onboarding_steps (user_id, step, outcome) VALUES ($1,$2,$3)', [
        u,
        step,
        'done',
      ]);
    await answerConsent(u, 'granted');
    expect((await get(u)).due).toEqual([]);
    const app = await tdb.pool.query<{ id: string }>(
      "INSERT INTO applications (user_id, state, lane, ats) VALUES ($1, 'queued', 'one_tap', 'lever') RETURNING id",
      [u],
    );
    const id = app.rows[0]?.id ?? '';
    // Only the state machine moves an application; the test stands in for it (T-107).
    let from = 'queued';
    const move = async (to: string) => {
      await tdb.pool.query(
        `BEGIN; SELECT set_config('app.state_transition', '${id}', true);
         UPDATE applications SET state = '${to}' WHERE id = '${id}';
         INSERT INTO application_events (user_id, application_id, from_state, to_state, event, actor)
         VALUES ('${u}', '${id}', '${from}', '${to}', 'x', 'system'); COMMIT;`,
      );
      from = to;
    };
    expect((await get(u)).due).toEqual([]);
    await move('awaiting_review');
    expect((await get(u)).due).toEqual(['standard_questions', 'title_pack', 'autonomy']);
    await move('approved');
    expect((await get(u)).due).toEqual([
      'standard_questions',
      'title_pack',
      'autonomy',
      'send_approval',
      'inbox',
    ]);
    // Every self-ID answer and a chosen pace: ticked by the server, gone from the list, no row.
    selfIdDone = true;
    await q(
      `INSERT INTO profiles (user_id, name, is_default, autonomy) VALUES ($1,'main', true, 'one_tap')`,
      [u],
    );
    const v = await get(u);
    expect(v.due).toEqual(['title_pack', 'send_approval', 'inbox']);
    expect(v.steps.find((s) => s.id === 'standard_questions')?.status).toBe('done');
    expect(
      (
        await q(
          "SELECT 1 FROM onboarding_steps WHERE user_id = $1 AND step IN ('standard_questions', 'autonomy')",
          [u],
        )
      ).rowCount,
    ).toBe(0);
    // Sending stays a choice: nothing ticks it.
    expect(v.steps.find((s) => s.id === 'send_approval')?.status).not.toBe('done');
  });
});
