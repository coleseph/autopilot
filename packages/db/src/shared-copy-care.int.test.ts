/** T-969 part 3c at the database: what the daily sweep may shred, and which files it may delete. */
import { randomUUID } from 'node:crypto';
import { beforeAll, describe, expect, it } from 'vitest';
import { testTraceOrigin } from '@autopilot/contracts/testing';
import type { DataAccess } from './access.js';
import { shredSharedCopies, unreferencedSharedFiles } from './shared-copy-care.js';
import { DATABASE_URL, loginDataAccess } from './__tests__/db.js';
import { ids } from './__tests__/employer-world.js';
import { useDeliveryWorld } from './__tests__/in-app-world.js';

const trace = testTraceOrigin();
const request = { scope: 'shared_copies' as const, reason: 'test', trace };
const file = (copy: string, org = ids.orgA) => `shared/${org}/${copy}/${randomUUID()}`;

describe.skipIf(DATABASE_URL === undefined)('T-969 the care of shared copies', () => {
  const w = useDeliveryWorld();
  let data: DataAccess;
  beforeAll(async () => {
    data = await loginDataAccess(w.world.tdb, 'worker');
  });
  const shred = (limit = 100) =>
    data.withSystemTx(request, (tx) => shredSharedCopies(tx, limit, trace.traceId));
  const free = async (keys: string[]) => [
    ...(await data.withSystemTx(request, (tx) => unreferencedSharedFiles(tx, keys))),
  ];
  /** As if this copy had been received long ago. The guard refuses this change, so it is off here. */
  const age = async (copy: string, holdUntil: string) => {
    const c = await w.world.admin.connect();
    try {
      await c.query('BEGIN');
      await c.query('SET LOCAL session_replication_role = replica');
      await c.query(
        `UPDATE shared_applications SET received_on = '2020-01-01', hold_until = ${holdUntil} WHERE id = $1`,
        [copy],
      );
      await c.query('COMMIT');
    } finally {
      c.release();
    }
  };
  const row = async (copy: string) =>
    (
      await w.world.admin.query<Record<string, unknown>>(
        `SELECT share_state, enc_payload, payload_digest, wrapped_key, file_keys, candidate_name
           FROM shared_applications WHERE id = $1`,
        [copy],
      )
    ).rows[0];

  it('shreds a withdrawn copy after its hold, and keeps the name for the organisation', async () => {
    const copy = await w.send();
    await w.asUser((tx) => w.step(tx, 'withdraw'));
    await age(copy, 'current_date');
    expect(await shred()).toBe(0); // the last day of the hold
    await age(copy, 'current_date - 1');
    expect(await shred()).toBe(1);
    expect(await row(copy)).toEqual({
      share_state: 'shredded',
      enc_payload: null,
      payload_digest: null,
      wrapped_key: null,
      file_keys: [],
      candidate_name: 'Sam Candidate',
    });
    expect(await w.orgAudit()).toEqual(['application.withdrawn', 'application.shredded']);
    expect(await shred()).toBe(0);
  });

  it('never shreds a copy the candidate did not withdraw, however old it is', async () => {
    const copy = await w.send();
    await age(copy, 'current_date - 400');
    expect(await shred()).toBe(0);
    expect(await row(copy)).toMatchObject({ share_state: 'shared' });
  });

  it('names only the files that no copy names (condition 4)', async () => {
    const copyId = randomUUID();
    const kept = file(copyId);
    const [older, stranger] = [file(copyId), file(randomUUID())];
    await w.send({ copyId, fileKeys: [kept] });
    expect((await free([kept, older, stranger, stranger])).sort()).toEqual(
      [older, stranger].sort(),
    );
    // A withdrawn copy still names its file; a shredded one does not.
    await w.asUser((tx) => w.step(tx, 'withdraw'));
    expect(await free([kept])).toEqual([]);
    await age(copyId, 'current_date - 1');
    await shred();
    expect(await free([kept])).toEqual([kept]);
  });

  it('says nothing about a key of another shape', async () => {
    const odd = [
      `users/${w.user}/${randomUUID()}`,
      'shared/',
      `${file(randomUUID())}/x`,
      'shared/a/b/c',
    ];
    expect(await free(odd)).toEqual([]);
    expect(await free([])).toEqual([]);
  });

  it('answers only in its own system scope, and within its limits', async () => {
    const other = { ...request, scope: 'files_sweep' as const };
    const code = (p: Promise<unknown>) =>
      p.then(
        () => 'answered',
        (e: unknown) => (e as { cause?: { code?: string } }).cause?.code,
      );
    expect(
      await code(data.withSystemTx(other, (tx) => shredSharedCopies(tx, 1, trace.traceId))),
    ).toBe('42501');
    expect(
      await code(
        data.withSystemTx(other, (tx) => unreferencedSharedFiles(tx, [file(randomUUID())])),
      ),
    ).toBe('42501');
    expect(await code(shred(0))).toBe('23514');
    expect(await code(free(Array.from({ length: 1001 }, () => 'x')))).toBe('23514');
  });
});
