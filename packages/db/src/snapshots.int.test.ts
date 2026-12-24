/** T-411 on real Postgres: immutable snapshots, one per application, required before `submitted`. */
import { testTraceOrigin } from '@autopilot/contracts/testing';
import { randomUUID } from 'node:crypto';
import { UserKey } from '@autopilot/crypto';
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { applyTransition } from './applications.js';
import { type Database } from './client.js';
import {
  answersDigest,
  InvalidSnapshotReferenceError,
  createSnapshot,
  listArtifacts,
  readSnapshotAnswers,
  readSnapshotMeta,
  recordArtifact,
  SnapshotRequiredError,
  type SnapshotAnswer,
} from './snapshots.js';
import { withUserTx } from './tx.js';
import {
  createTestDatabase,
  DATABASE_URL,
  type TestDatabase,
  loginDatabase,
} from './__tests__/db.js';

const answers: SnapshotAnswer[] = [
  {
    fieldSignature: 'b',
    intentKey: 'work_authorization_us',
    value: 'yes',
    answerRef: null,
    factIds: [],
    sensitive: false,
  },
  {
    fieldSignature: 'a',
    intentKey: 'veteran_status',
    value: 'decline',
    answerRef: null,
    factIds: [],
    sensitive: true,
  },
];
const SHA = 'a'.repeat(64);

describe.skipIf(DATABASE_URL === undefined)('T-411 snapshots', () => {
  let tdb: TestDatabase;
  let db: Database;
  const user = randomUUID();
  const other = randomUUID();
  const key = new UserKey(user, 1, new Uint8Array(32).fill(7));
  const actor = `user:${user}` as const;
  const trace = testTraceOrigin();

  const newApp = async (u = user): Promise<string> =>
    (
      await tdb.pool.query<{ id: string }>(
        "INSERT INTO applications (user_id, state, lane, ats) VALUES ($1, 'queued', 'one_tap', 'greenhouse') RETURNING id",
        [u],
      )
    ).rows[0]?.id as string;
  const code = (e: unknown) =>
    (e as { cause?: { code?: string }; code?: string }).cause?.code ??
    (e as { code?: string }).code;
  const walkToSubmitting = async (id: string) => {
    for (const event of [
      'start_draft',
      'draft_ready',
      'route_to_lane',
      'approve',
      'start_submit',
    ] as const) {
      await withUserTx(db, user, (tx) =>
        applyTransition(tx, { applicationId: id, event, actor, trace }),
      );
    }
  };

  beforeAll(async () => {
    tdb = await createTestDatabase();
    db = await loginDatabase(tdb, 'app');
    for (const [id, n] of [
      [user, 'a'],
      [other, 'b'],
    ] as const) {
      await tdb.pool.query('INSERT INTO users (id, workos_user_id, email) VALUES ($1,$2,$3)', [
        id,
        `w_${n}${id.slice(0, 4)}`,
        `${n}@example.test`,
      ]);
    }
  });
  afterAll(async () => {
    await tdb.drop();
  });

  it('digest ignores order and leaves sensitive values out', () => {
    const swapped = [...answers].reverse();
    expect(answersDigest(key, swapped)).toBe(answersDigest(key, answers));
    const changedSensitive = answers.map((a) => (a.sensitive ? { ...a, value: 'other' } : a));
    expect(answersDigest(key, changedSensitive)).toBe(answersDigest(key, answers));
    const changedPlain = answers.map((a) => (a.sensitive ? a : { ...a, value: 'no' }));
    expect(answersDigest(key, changedPlain)).not.toBe(answersDigest(key, answers));
  });

  it('digest is keyed and treats self-ID intents as sensitive even when the caller does not', () => {
    const other = new UserKey(user, 1, new Uint8Array(32).fill(9));
    expect(answersDigest(other, answers)).not.toBe(answersDigest(key, answers));
    expect(answersDigest(key, answers)).toMatch(/^[0-9a-f]{64}$/);
    const eeo = (value: string): SnapshotAnswer[] => [
      {
        fieldSignature: 'g',
        intentKey: 'eeo_gender',
        value,
        answerRef: null,
        factIds: [],
        sensitive: false,
      },
    ];
    expect(answersDigest(key, eeo('x'))).toBe(answersDigest(key, eeo('y')));
  });

  it('records artifacts once per hash and keeps their history', async () => {
    const stranger = (
      await tdb.pool.query<{ id: string }>(
        "INSERT INTO files (user_id, purpose, object_key, sha256, scan_status) VALUES ($1, 'resume', $2, 'x', 'clean') RETURNING id",
        [other, `k/${randomUUID()}`],
      )
    ).rows[0]?.id as string;
    const app = await newApp();
    const f = randomUUID();
    const input = {
      userId: user,
      applicationId: app,
      kind: 'resume' as const,
      contentSha256: SHA,
      factIds: [f],
    };
    const [a, b] = await withUserTx(db, user, async (tx) => [
      await recordArtifact(tx, input),
      await recordArtifact(tx, input),
    ]);
    expect(a).toBe(b);
    await withUserTx(db, user, (tx) =>
      recordArtifact(tx, { ...input, contentSha256: 'b'.repeat(64) }),
    );
    const list = await withUserTx(db, user, (tx) => listArtifacts(tx, app));
    expect(list.map((x) => x.contentSha256)).toEqual([SHA, 'b'.repeat(64)]);
    expect(list[0]?.factIds).toEqual([f]);
    const mine = await newApp();
    await expect(
      withUserTx(db, user, (tx) =>
        recordArtifact(tx, { ...input, applicationId: mine, fileId: stranger }),
      ),
    ).rejects.toBeInstanceOf(InvalidSnapshotReferenceError);
    await expect(
      withUserTx(db, user, (tx) =>
        tx.execute(sql`UPDATE artifacts SET content_sha256 = ${'c'.repeat(64)} WHERE id = ${a}`),
      ).catch(code),
    ).resolves.toBe('42501');
    await expect(
      withUserTx(db, user, (tx) => recordArtifact(tx, { ...input, contentSha256: 'nope' })),
    ).rejects.toThrow('64 hex');
  });

  it('creates one immutable, encrypted snapshot and reads it back', async () => {
    const app = await newApp();
    const resume = await withUserTx(db, user, (tx) =>
      recordArtifact(tx, {
        userId: user,
        applicationId: app,
        kind: 'resume',
        contentSha256: SHA,
        factIds: [],
      }),
    );
    const base = {
      userId: user,
      applicationId: app,
      resumeArtifactId: resume,
      coverArtifactId: null,
      formSchemaId: null,
      submittedAt: new Date(),
      key,
    };
    const first = await withUserTx(db, user, (tx) => createSnapshot(tx, { ...base, answers }));
    expect(first.created).toBe(true);
    expect(first.answersDigest).toBe(answersDigest(key, answers));
    const again = await withUserTx(db, user, (tx) => createSnapshot(tx, { ...base, answers: [] }));
    expect(again.created).toBe(false);
    expect(again.id).toBe(first.id);

    const raw = (
      await tdb.pool.query<{ enc: Buffer }>(
        'SELECT enc_answers AS enc FROM application_snapshots WHERE id=$1',
        [first.id],
      )
    ).rows[0]?.enc;
    expect(raw?.toString('utf8')).not.toContain('decline');
    expect(await withUserTx(db, user, (tx) => readSnapshotAnswers(tx, user, app, key))).toEqual(
      answers,
    );

    for (const q of [
      "UPDATE application_snapshots SET answers_digest = 'x'",
      'DELETE FROM application_snapshots',
    ]) {
      await expect(
        withUserTx(db, user, (tx) => tx.execute(sql.raw(`${q} WHERE id = '${first.id}'`))).catch(
          code,
        ),
      ).resolves.toBeDefined();
      expect(
        (
          await tdb.pool.query(
            'SELECT 1 FROM application_snapshots WHERE id=$1 AND answers_digest <> $2',
            [first.id, 'x'],
          )
        ).rowCount,
      ).toBe(1);
    }
  });

  it('refuses another user and another row’s ciphertext', async () => {
    const app = await newApp();
    const otherApp = await newApp(other);
    await expect(
      withUserTx(db, user, (tx) =>
        createSnapshot(tx, {
          userId: user,
          applicationId: otherApp,
          resumeArtifactId: null,
          coverArtifactId: null,
          formSchemaId: null,
          answers,
          submittedAt: new Date(),
          key,
        }),
      ),
    ).rejects.toBeInstanceOf(InvalidSnapshotReferenceError);
    await withUserTx(db, user, (tx) =>
      createSnapshot(tx, {
        userId: user,
        applicationId: app,
        resumeArtifactId: null,
        coverArtifactId: null,
        formSchemaId: null,
        answers,
        submittedAt: new Date(),
        key,
      }),
    );
    expect(
      await withUserTx(db, other, (tx) =>
        readSnapshotAnswers(tx, other, app, new UserKey(other, 1, new Uint8Array(32).fill(7))),
      ),
    ).toBeNull();
  });

  it('rejects an artifact from another application', async () => {
    const a1 = await newApp();
    const a2 = await newApp();
    const art = await withUserTx(db, user, (tx) =>
      recordArtifact(tx, {
        userId: user,
        applicationId: a1,
        kind: 'resume',
        contentSha256: 'd'.repeat(64),
        factIds: [],
      }),
    );
    await expect(
      withUserTx(db, user, (tx) =>
        createSnapshot(tx, {
          userId: user,
          applicationId: a2,
          resumeArtifactId: art,
          coverArtifactId: null,
          formSchemaId: null,
          answers,
          submittedAt: new Date(),
          key,
        }),
      ),
    ).rejects.toBeInstanceOf(InvalidSnapshotReferenceError);
  });

  it('will not mark an application submitted without a snapshot (AC 2)', async () => {
    const app = await newApp();
    await walkToSubmitting(app);
    await expect(
      withUserTx(db, user, (tx) =>
        applyTransition(tx, { applicationId: app, event: 'submit_succeeded', actor, trace }),
      ),
    ).rejects.toBeInstanceOf(SnapshotRequiredError);
    expect(
      (await tdb.pool.query<{ state: string }>('SELECT state FROM applications WHERE id=$1', [app]))
        .rows[0]?.state,
    ).toBe('submitting');

    // The database refuses it too, whoever writes the state.
    const err = await tdb.pool
      .query(
        `BEGIN; SELECT set_config('app.state_transition', '${app}', true); UPDATE applications SET state='submitted' WHERE id='${app}'; INSERT INTO application_events (user_id, application_id, from_state, to_state, event, actor) VALUES ('${user}','${app}','submitting','submitted','x','system'); COMMIT;`,
      )
      .catch((e: unknown) => e);
    await tdb.pool.query('ROLLBACK').catch(() => undefined);
    expect((err as { code?: string }).code).toBe('23000');

    await withUserTx(db, user, async (tx) => {
      await createSnapshot(tx, {
        userId: user,
        applicationId: app,
        resumeArtifactId: null,
        coverArtifactId: null,
        formSchemaId: null,
        answers,
        submittedAt: new Date(),
        key,
      });
      await applyTransition(tx, { applicationId: app, event: 'submit_succeeded', actor, trace });
    });
    expect(
      (await tdb.pool.query<{ state: string }>('SELECT state FROM applications WHERE id=$1', [app]))
        .rows[0]?.state,
    ).toBe('submitted');
  });

  it('after an undone observed submit, the re-submit records its own snapshot and keeps the first as history (CO-12)', async () => {
    const app = await newApp();
    const step = (event: Parameters<typeof applyTransition>[1]['event'], extra: object = {}) =>
      withUserTx(db, user, (tx) =>
        applyTransition(tx, { applicationId: app, event, actor, trace, ...extra }),
      );
    const snap = (a: SnapshotAnswer[]) =>
      withUserTx(db, user, (tx) =>
        createSnapshot(tx, {
          userId: user,
          applicationId: app,
          resumeArtifactId: null,
          coverArtifactId: null,
          formSchemaId: null,
          answers: a,
          submittedAt: new Date(),
          key,
        }),
      );
    for (const e of ['start_draft', 'draft_ready', 'route_to_lane'] as const) await step(e);
    const first = await snap(answers);
    await step('mark_submitted_manually', { reason: 'extension_observed' });
    expect(first).toMatchObject({ attempt: 1, created: true });
    expect((await snap([])).created).toBe(false); // a retried step in the same attempt is a no-op

    await step('undo_observed_submit');
    // The undone attempt no longer counts: the database refuses a submit that reuses it.
    await expect(
      withUserTx(db, user, (tx) =>
        applyTransition(tx, {
          applicationId: app,
          event: 'mark_submitted_manually',
          actor,
          trace,
          reason: 'extension_observed',
        }),
      ),
    ).rejects.toBeInstanceOf(SnapshotRequiredError);

    // The database refuses it too, whoever writes the state.
    const err = await tdb.pool
      .query(
        `BEGIN; SELECT set_config('app.state_transition', '${app}', true); UPDATE applications SET state='submitted' WHERE id='${app}'; INSERT INTO application_events (user_id, application_id, from_state, to_state, event, actor) VALUES ('${user}','${app}','awaiting_review','submitted','x','system'); COMMIT;`,
      )
      .catch((e: unknown) => e);
    await tdb.pool.query('ROLLBACK').catch(() => undefined);
    expect((err as { code?: string }).code).toBe('23000');

    const second = await snap([answers[0] as SnapshotAnswer]);
    expect(second).toMatchObject({ attempt: 2, created: true });
    expect(second.id).not.toBe(first.id);
    await step('mark_submitted_manually', { reason: 'extension_observed' });

    // Readers see what was actually sent the second time; the first is kept, unchanged.
    expect((await withUserTx(db, user, (tx) => readSnapshotMeta(tx, app)))?.id).toBe(second.id);
    expect(await withUserTx(db, user, (tx) => readSnapshotAnswers(tx, user, app, key))).toEqual([
      answers[0],
    ]);
    const rows = await tdb.pool.query<{ id: string; attempt: number }>(
      'SELECT id, attempt FROM application_snapshots WHERE application_id = $1 ORDER BY attempt',
      [app],
    );
    expect(rows.rows).toEqual([
      { id: first.id, attempt: 1 },
      { id: second.id, attempt: 2 },
    ]);
  });
});
