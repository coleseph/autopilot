/** T-411 read side on real Postgres: ownership under RLS and what the snapshot view carries. */
import { createDataAccess, createSnapshot, recordArtifact, type DataAccess } from '@autopilot/db';
import { createTestDatabase, DATABASE_URL, type TestDatabase } from '@autopilot/db/testing';
import { UserKey } from '@autopilot/crypto';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApplicationsService } from './service';

describe.skipIf(DATABASE_URL === undefined)('T-411 applications service', () => {
  let tdb: TestDatabase;
  let data: DataAccess;
  const a = randomUUID();
  const b = randomUUID();
  let app = '';
  const svc = createApplicationsService();

  beforeAll(async () => {
    tdb = await createTestDatabase();
    data = createDataAccess({
      connectionString: new URL(`/${tdb.name}`, DATABASE_URL).href,
      max: 4,
    });
    for (const [id, n] of [
      [a, 'a'],
      [b, 'b'],
    ] as const) {
      await tdb.pool.query('INSERT INTO users (id, workos_user_id, email) VALUES ($1,$2,$3)', [
        id,
        `w_${n}${id.slice(0, 4)}`,
        `${n}@example.test`,
      ]);
    }
    app = (
      await tdb.pool.query<{ id: string }>(
        "INSERT INTO applications (user_id, state, lane, ats) VALUES ($1,'queued','one_tap','greenhouse') RETURNING id",
        [a],
      )
    ).rows[0]?.id as string;
  });
  afterAll(async () => {
    await tdb.drop();
  });

  it('only the owner owns the application', async () => {
    expect(await data.withUserTx(a, (tx) => svc.ownsApplication(tx, a, app))).toBe(true);
    expect(await data.withUserTx(b, (tx) => svc.ownsApplication(tx, b, app))).toBe(false);
  });

  it('shows no snapshot before submit, then the snapshot and drafts without answers', async () => {
    expect(await data.withUserTx(a, (tx) => svc.snapshot(tx, a, app))).toMatchObject({
      snapshot: null,
      artifacts: [],
    });
    const key = new UserKey(a, 1, new Uint8Array(32).fill(3));
    await data.withUserTx(a, async (tx) => {
      const resume = await recordArtifact(tx, {
        userId: a,
        applicationId: app,
        kind: 'resume',
        contentSha256: 'e'.repeat(64),
        factIds: [],
      });
      await createSnapshot(tx, {
        userId: a,
        applicationId: app,
        resumeArtifactId: resume,
        coverArtifactId: null,
        formSchemaId: null,
        submittedAt: new Date(),
        key,
        answers: [
          {
            fieldSignature: 'f',
            intentKey: 'veteran_status',
            value: 'SECRET-CHOICE',
            answerRef: null,
            factIds: [],
            sensitive: true,
          },
        ],
      });
    });
    const view = await data.withUserTx(a, (tx) => svc.snapshot(tx, a, app));
    expect(view.snapshot?.resumeArtifactId).toBe(view.artifacts[0]?.id);
    expect(view.artifacts[0]?.contentSha256).toBe('e'.repeat(64));
    expect(JSON.stringify(view)).not.toContain('SECRET-CHOICE');
    expect(await data.withUserTx(b, (tx) => svc.snapshot(tx, b, app))).toMatchObject({
      snapshot: null,
      artifacts: [],
    });
  });
});
