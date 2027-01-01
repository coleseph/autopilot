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
    await record(a, 'titles', 'done');
    await expect(record(a, 'profile', 'done')).rejects.toThrow(/precondition_unmet:profile/);
    await q(`INSERT INTO profiles (user_id, name, is_default) VALUES ($1,'main', true)`, [a]);
    // The consent step waits for an answer (T-924); it is never recorded through the stepper.
    expect((await record(a, 'profile', 'done')).currentStep).toBe('ai_consent');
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
      'ai_consent',
      'resume',
      'fact_review',
      'standard_questions',
    ]);
  });

  it('allows declining the inbox and the extension, and completes once every step has an outcome', async () => {
    await record(a, 'title_pack', 'skipped');
    await q(
      `INSERT INTO profile_preferences (user_id, profile_id) SELECT $1, id FROM profiles WHERE user_id = $1`,
      [a],
    );
    await record(a, 'targets', 'done');
    await record(a, 'autonomy', 'done');
    await record(a, 'send_approval', 'done');
    await record(a, 'inbox', 'skipped');
    expect((await get(a)).complete).toBe(false);
    await record(a, 'extension', 'skipped');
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
});
