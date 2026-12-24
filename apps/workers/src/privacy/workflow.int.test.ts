/**
 * T-210 deletion workflow on the real DBOS engine and Postgres: the scheduler starts only due
 * requests, runs each once, and the workflow deletes the account.
 */
import { createWrappedKeyStore, type DataAccess } from '@autopilot/db';
import {
  createTestDatabase,
  DATABASE_URL,
  type TestDatabase,
  loginDataAccess,
} from '@autopilot/db/testing';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it as vitestIt } from 'vitest';
import type { DeletionDeps } from './deletion.js';
import { createMemoryDeletionLedger } from './ledger.js';
import { configureEngine, launchEngine, shutdownEngine } from '../workflows/engine.js';
import { registerAccountDeletion, scheduleDueDeletions, deletionWorkflowId } from './workflow.js';

import { originIt } from '@autopilot/observability/testing';

const it = originIt(vitestIt);
describe.skipIf(DATABASE_URL === undefined)('account deletion workflow (T-210)', () => {
  let tdb: TestDatabase;
  let data: DataAccess;
  const due = randomUUID();
  const notDue = randomUUID();
  const calls: string[] = [];
  let workflow: ReturnType<typeof registerAccountDeletion>;
  const ledger = createMemoryDeletionLedger();

  const q = (text: string, params: unknown[] = []) => tdb.pool.query(text, params);
  const request = async (userId: string, when: string) =>
    (
      (
        await q(
          `INSERT INTO deletion_requests (user_id, requested_at, scheduled_for, status)
         VALUES ($1, now(), (${when})::text, 'scheduled') RETURNING id`,
          [userId],
        )
      ).rows[0] as { id: string }
    ).id;

  beforeAll(async () => {
    tdb = await createTestDatabase();
    const url = new URL(`/${tdb.name}`, DATABASE_URL).href;
    data = await loginDataAccess(tdb, 'privacy', { max: 6 });
    for (const id of [due, notDue])
      await q('INSERT INTO users (id, workos_user_id, email) VALUES ($1,$2,$3)', [
        id,
        `wos_${id}`,
        `${id}@example.test`,
      ]);
    const store = createWrappedKeyStore(data);
    const deps: DeletionDeps = {
      data,
      keyring: { shred: (id) => store.destroy(id) },
      objects: { deleteByPrefix: () => Promise.resolve(0) },
      ledger,
      hooks: [
        {
          name: 'workos',
          run: (id) => {
            calls.push(id);
            return Promise.resolve();
          },
        },
      ],
    };
    configureEngine({ systemDatabaseUrl: url, logLevel: 'error' });
    workflow = registerAccountDeletion(deps);
    await launchEngine();
  });
  afterAll(async () => {
    await shutdownEngine();
    await data.close();
    await tdb.drop();
  });

  it('starts only due requests and deletes the account exactly once', async () => {
    const dueId = await request(due, "now() - interval '1 minute'");
    const laterId = await request(notDue, "now() + interval '1 day'");
    expect(await scheduleDueDeletions(data, workflow)).toBe(1);
    await expect(
      workflow.run({ userId: due, requestId: dueId }, { workflowId: deletionWorkflowId(dueId) }),
    ).resolves.toMatchObject({ status: 'completed' });
    expect(calls).toEqual([due]);
    // The ledger step ran after the database delete and holds ids and the completion time only.
    expect([...ledger.entries.values()]).toEqual([
      { userId: due, requestId: dueId, completedAt: expect.any(String) as string },
    ]);
    expect((await q('SELECT 1 FROM users WHERE id = $1', [due])).rowCount).toBe(0);
    expect((await q('SELECT status FROM deletion_requests WHERE id = $1', [dueId])).rows).toEqual([
      { status: 'completed' },
    ]);
    expect((await q('SELECT status FROM deletion_requests WHERE id = $1', [laterId])).rows).toEqual(
      [{ status: 'scheduled' }],
    );
    expect((await q('SELECT 1 FROM users WHERE id = $1', [notDue])).rowCount).toBe(1);
    // A second tick finds nothing due.
    expect(await scheduleDueDeletions(data, workflow)).toBe(0);
  });
});
