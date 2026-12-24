/**
 * T-705 part 2 against real Postgres 16: each edit in the design's trigger table (section 4) stamps
 * `profiles.match_requested_at` in its own user transaction, an unchanged save does not, finishing
 * onboarding's targets step enqueues one first run per profile, and `users.last_active_at` is
 * written at most once per UTC day. Skipped when DATABASE_URL is unset.
 */
import { originIt } from '@autopilot/observability/testing';
import { randomUUID } from 'node:crypto';
import { touchLastActive, type DataAccess } from '@autopilot/db';
import {
  createTestDatabase,
  DATABASE_URL,
  type TestDatabase,
  loginDataAccess,
} from '@autopilot/db/testing';
import { afterAll, beforeAll, beforeEach, describe, expect, it as vitestIt } from 'vitest';
import { createExperienceService } from './experience/service';
import { createOnboardingService } from './onboarding/service';
import { createPreferencesService } from './preferences/service';
import { createProfilesService } from './profiles/service';

import { testTraceOrigin } from '@autopilot/contracts/testing';
const it = originIt(vitestIt);

const A = randomUUID();
const B = randomUUID();

describe.skipIf(DATABASE_URL === undefined)('T-705 match refresh triggers (real Postgres)', () => {
  let tdb: TestDatabase;
  let data: DataAccess;
  const profiles = createProfilesService();
  const preferences = createPreferencesService();
  const onboarding = createOnboardingService({
    answers: { selfIdComplete: () => Promise.resolve(true) },
    aiConsent: {
      status: () => Promise.resolve({ ask: false, answer: 'declined', version: 1, allowed: false }),
    },
  });
  let experience: ReturnType<typeof createExperienceService>;
  let main = '';
  let second = '';
  let title1 = '';
  let title2 = '';
  const ctx = { userId: A, traceId: testTraceOrigin().traceId };

  const q = <T extends Record<string, unknown>>(text: string, args: unknown[] = []) =>
    tdb.pool.query<T>(text, args);
  const requested = async (id: string) =>
    (
      await q<{ t: Date | null }>('SELECT match_requested_at AS t FROM profiles WHERE id = $1', [
        id,
      ])
    ).rows[0]?.t ?? null;
  const clear = () => q('UPDATE profiles SET match_requested_at = NULL');

  beforeAll(async () => {
    tdb = await createTestDatabase();
    const url = new URL(DATABASE_URL ?? '');
    url.pathname = `/${tdb.name}`;
    data = await loginDataAccess(tdb, 'app');
    experience = createExperienceService({
      db: { withUserTx: (u, fn) => data.withUserTx(u, fn), ping: () => Promise.resolve() },
    });
    for (const [id, n] of [
      [A, 'a'],
      [B, 'b'],
    ] as const)
      await q('INSERT INTO users (id, workos_user_id, email) VALUES ($1, $2, $3)', [
        id,
        `w_${n}${id.slice(0, 6)}`,
        `${n}@x.test`,
      ]);
    const fam = (
      await q<{ id: string }>(
        "INSERT INTO title_families (name, track) VALUES ('T-705', 'tech') RETURNING id",
      )
    ).rows[0]?.id;
    for (const [n, set] of [
      ['Backend Engineer', (v: string) => (title1 = v)],
      ['Platform Engineer', (v: string) => (title2 = v)],
    ] as const)
      set(
        (
          await q<{ id: string }>(
            'INSERT INTO title_catalog (title, normalized, family_id) VALUES ($1, lower($1), $2) RETURNING id',
            [n, fam],
          )
        ).rows[0]?.id ?? '',
      );
    main = (
      await data.withUserTx(A, (tx) =>
        profiles.create(tx, ctx, { name: 'Main', titles: [{ titleId: title1 }] }),
      )
    ).id;
    second = (await data.withUserTx(A, (tx) => profiles.create(tx, ctx, { name: 'Second' }))).id;
  });
  afterAll(async () => {
    await data.close();
    await tdb.drop();
  });
  beforeEach(clear);

  it('a created or duplicated profile is requested', async () => {
    await clear();
    const created = await data.withUserTx(A, (tx) => profiles.create(tx, ctx, { name: 'New' }));
    expect(await requested(created.id)).not.toBeNull();
    const copy = await data.withUserTx(A, (tx) => profiles.duplicate(tx, ctx, main));
    expect(await requested(copy.id)).not.toBeNull();
    expect(await requested(main)).toBeNull();
    await data.withUserTx(A, (tx) => profiles.archive(tx, ctx, created.id));
    await data.withUserTx(A, (tx) => profiles.archive(tx, ctx, copy.id));
  });

  it('changed titles are requested on that profile only; the same titles are not', async () => {
    await data.withUserTx(A, (tx) => profiles.putTitles(tx, ctx, main, [{ titleId: title1 }]));
    expect(await requested(main)).toBeNull();
    await data.withUserTx(A, (tx) =>
      profiles.putTitles(tx, ctx, main, [{ titleId: title1 }, { titleId: title2 }]),
    );
    expect(await requested(main)).not.toBeNull();
    expect(await requested(second)).toBeNull();
  });

  it('changed preferences are requested; an unchanged save is not', async () => {
    const prefs = { compFloor: 150_000, compTarget: 190_000, workModes: ['remote' as const] };
    await data.withUserTx(A, (tx) => preferences.put(tx, A, main, prefs));
    expect(await requested(main)).not.toBeNull();
    await clear();
    await data.withUserTx(A, (tx) => preferences.put(tx, A, main, prefs));
    expect(await requested(main)).toBeNull();
    await data.withUserTx(A, (tx) => preferences.put(tx, A, main, { ...prefs, compFloor: 1 }));
    expect(await requested(main)).not.toBeNull();
    expect(await requested(second)).toBeNull();
  });

  it('experience edits request every active profile of the user', async () => {
    const item = await data.withUserTx(A, (tx) =>
      experience.createItem(tx, A, { title: 'Engineer', employer: 'Acme' }),
    );
    expect(await requested(main)).not.toBeNull();
    expect(await requested(second)).not.toBeNull();
    for (const step of [
      () =>
        data.withUserTx(A, (tx) =>
          experience.createFact(tx, A, { itemId: item.id, text: 'Built a queue' }),
        ),
      () => data.withUserTx(A, (tx) => experience.updateItem(tx, A, item.id, { employer: 'Beta' })),
    ]) {
      await clear();
      await step();
      expect(await requested(main)).not.toBeNull();
    }
    const fact =
      (await q<{ id: string }>('SELECT id FROM experience_facts WHERE user_id = $1 LIMIT 1', [A]))
        .rows[0]?.id ?? '';
    await clear();
    await data.withUserTx(A, (tx) => experience.updateFact(tx, A, fact, { verified: true }));
    expect(await requested(second)).not.toBeNull();
    await clear();
    await data.withUserTx(A, (tx) => experience.deleteFact(tx, A, fact));
    expect(await requested(main)).not.toBeNull();
    await clear();
    await data.withUserTx(A, (tx) => experience.deleteItem(tx, A, item.id));
    expect(await requested(second)).not.toBeNull();
  });

  it("another user's edits never stamp this user's profiles", async () => {
    await data.withUserTx(B, (tx) =>
      profiles.create(tx, { userId: B, traceId: testTraceOrigin().traceId }, { name: 'B' }),
    );
    await data.withUserTx(B, (tx) => experience.createItem(tx, B, { title: 'Other' }));
    expect(await requested(main)).toBeNull();
    expect(await requested(second)).toBeNull();
  });

  it('finishing the targets step enqueues one first run per active profile, once', async () => {
    for (const step of [
      'titles',
      'profile',
      'resume',
      'fact_review',
      'standard_questions',
      'title_pack',
    ])
      await q("INSERT INTO onboarding_steps (user_id, step, outcome) VALUES ($1, $2, 'done')", [
        A,
        step,
      ]);
    await data.withUserTx(A, (tx) => onboarding.record(tx, A, 'targets', 'done'));
    await data.withUserTx(A, (tx) => onboarding.record(tx, A, 'targets', 'done'));
    const rows = await q<{ k: string }>(
      "SELECT idempotency_key AS k FROM outbox WHERE topic = 'workflow.match_profile' AND user_id = $1 ORDER BY 1",
      [A],
    );
    expect(rows.rows.map((r) => r.k)).toEqual(
      [main, second].map((p) => `match_profile:${p}:onboarding`).sort(),
    );
    const stamped = await q<{ n: number }>(
      'SELECT count(*)::int AS n FROM profiles WHERE user_id = $1 AND archived_at IS NULL AND match_enqueued_at IS NOT NULL',
      [A],
    );
    expect(stamped.rows[0]?.n).toBe(2);
  });

  it('last_active_at is written at most once per UTC day across 100 requests', async () => {
    let writes = 0;
    for (let i = 0; i < 100; i++)
      if (await data.withUserTx(A, (tx) => touchLastActive(tx, A))) writes++;
    expect(writes).toBe(1);
    await q("UPDATE users SET last_active_at = now() - interval '1 day' WHERE id = $1", [A]);
    expect(await data.withUserTx(A, (tx) => touchLastActive(tx, A))).toBe(true);
    // Under another user's transaction the row is invisible (users_self): no write.
    await q('UPDATE users SET last_active_at = NULL WHERE id = $1', [A]);
    expect(await data.withUserTx(B, (tx) => touchLastActive(tx, A))).toBe(false);
  });
});
