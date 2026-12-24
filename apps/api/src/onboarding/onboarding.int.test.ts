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
    createOnboardingService({ answers: { selfIdComplete: () => Promise.resolve(selfIdDone) } });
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
    expect((await record(a, 'profile', 'done')).currentStep).toBe('resume');
    await record(a, 'resume', 'done');
    await record(a, 'fact_review', 'done');
    await expect(record(a, 'standard_questions', 'done')).rejects.toThrow(
      /precondition_unmet:standard_questions/,
    );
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

  it('keeps each user separate', async () => {
    expect((await get(b)).currentStep).toBe('titles');
    expect((await q('SELECT 1 FROM onboarding_steps WHERE user_id = $1', [b])).rowCount).toBe(0);
  });
});
