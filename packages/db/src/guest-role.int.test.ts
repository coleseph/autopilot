/**
 * T-863 AC 1 on real Postgres, as the deployed logins: a visitor without an account reads and writes
 * one row, their own; the guest role holds nothing else; and nobody else can read the table. The grants
 * and policies are pinned, so a second door to the table shows up here (W3's build condition 4).
 */
import { randomUUID } from 'node:crypto';
import { GuestKey, newGuestKeyBytes, type Ciphertext } from '@autopilot/crypto';
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { testTraceOrigin } from '@autopilot/contracts/testing';
import {
  createTestDatabase,
  DATABASE_URL,
  loginDataAccess,
  type TestDatabase,
} from './__tests__/db.js';
import type { DataAccessHandle } from './access.js';
import {
  deleteGuestStart,
  dropGuests,
  expireGuestStart,
  insertGuestStart,
  listGuestsToDrop,
  loadGuestStart,
  takeGuestStart,
  touchGuestStart,
  updateGuestStart,
} from './guest-starts.js';
import { afterCommit, currentDbScope, currentUserTx } from './tx.js';

const seal = (id: string, text = 'nurse'): Ciphertext =>
  new GuestKey(id, newGuestKeyBytes()).encrypt(
    { userId: id, table: 'guest_starts', column: 'enc_state', rowId: id },
    text.padEnd(20),
  );
const pgCode = (err: unknown): string | undefined => {
  for (let e = err; e !== null && typeof e === 'object'; e = (e as { cause?: unknown }).cause)
    if (typeof (e as { code?: unknown }).code === 'string') return (e as { code: string }).code;
  return undefined;
};
const codeOf = (p: Promise<unknown>) =>
  p.then(
    () => 'no error',
    (e: unknown) => pgCode(e) ?? String(e),
  );
const DENIED = '42501';

describe.skipIf(DATABASE_URL === undefined)('T-863 visitors in the database', () => {
  let tdb: TestDatabase;
  let api: DataAccessHandle;
  let worker: DataAccessHandle;
  const q = async <T extends Record<string, unknown>>(text: string, params: unknown[] = []) =>
    (await tdb.pool.query<T>(text, params)).rows;
  const add = async (id = randomUUID()) => {
    await api.withGuestTx(id, (tx) =>
      insertGuestStart(tx, { id, encState: seal(id), noticeVersion: 1 }),
    );
    return id;
  };
  const idle = (id: string, age: string) =>
    q(`UPDATE guest_starts SET last_seen_at = now() - $2::interval WHERE id = $1`, [id, age]);
  const inScope = <T>(
    scope: 'guest_sweep' | 'guest_restore',
    fn: Parameters<typeof worker.withSystemTx<T>>[1],
  ) => worker.withSystemTx({ scope, reason: 'test', trace: testTraceOrigin() }, fn);

  beforeAll(async () => {
    tdb = await createTestDatabase();
    api = await loginDataAccess(tdb, 'app', { max: 3 });
    worker = await loginDataAccess(tdb, 'privacy', { max: 3 });
  });
  afterAll(async () => {
    await api.close();
    await worker.close();
    await tdb.drop();
  });
  beforeEach(() => q('TRUNCATE guest_starts'));

  it('T-863 AC 1: a visitor reads, changes and deletes their own row and no other', async () => {
    const [mine, theirs] = [await add(), await add()];
    await api.withGuestTx(mine, async (tx) => {
      const row = await loadGuestStart(tx, mine);
      expect(row).toMatchObject({ noticeVersion: 1, fileId: null });
      expect(await updateGuestStart(tx, mine, row?.version ?? '', { noticeVersion: 2 })).toBe(true);
      expect(await loadGuestStart(tx, theirs)).toBeNull();
      expect(await touchGuestStart(tx, theirs)).toBe(false);
      expect(await expireGuestStart(tx, theirs)).toBeNull();
      expect(await deleteGuestStart(tx, theirs)).toBe(false);
      const all = await tx.execute<{ id: string }>(sql`SELECT id FROM guest_starts`);
      expect(all.rows).toEqual([{ id: mine }]);
    });
    const third = randomUUID();
    expect(
      await codeOf(
        api.withGuestTx(mine, (tx) =>
          insertGuestStart(tx, { id: third, encState: seal(third), noticeVersion: 1 }),
        ),
      ),
    ).toBe(DENIED);
    expect(await api.withGuestTx(mine, (tx) => deleteGuestStart(tx, mine))).toBe(true);
    expect(await q('SELECT id FROM guest_starts')).toEqual([{ id: theirs }]);
  });

  it('T-869 AC 4: a claim is a visitor first and a user after, never both, and puts the row back on an error', async () => {
    const [mine, theirs, user] = [await add(), await add(), randomUUID()];
    const ids = { guestId: mine, userId: user };
    const none = sql`SELECT id FROM guest_starts`;
    const users = sql`SELECT id FROM users`;
    const take = (tx: Parameters<typeof takeGuestStart>[0]) => takeGuestStart(tx, mine);
    expect(await codeOf(api.withClaimTx(ids, (tx) => tx.execute(users), take))).toBe(DENIED);
    expect(await codeOf(api.withClaimTx(ids, take, (tx) => tx.execute(none)))).toBe(DENIED);
    expect(await q('SELECT id FROM guest_starts')).toHaveLength(2);

    // The scope that code reads changes with the role.
    let committed = false;
    const taking = (tx: Parameters<typeof take>[0]) => {
      expect(currentDbScope()).toEqual({ kind: 'guest' });
      expect(currentUserTx(user)).toBeUndefined();
      return take(tx);
    };
    const settings = await api.withClaimTx(ids, taking, (tx) => {
      expect(currentDbScope()).toEqual({ kind: 'user', userId: user });
      expect(currentUserTx(user)).toBe(tx);
      expect(currentUserTx(randomUUID())).toBeUndefined();
      afterCommit(() => {
        committed = true;
      });
      return tx.execute(
        sql`SELECT current_user AS role, current_setting('app.guest_id') AS guest, current_setting('app.user_id') AS person`,
      );
    });
    expect(committed).toBe(true);
    expect(currentDbScope()).toBeUndefined();
    expect(settings?.rows).toEqual([{ role: 'autopilot_app', guest: '', person: user }]);
    expect(await q('SELECT id FROM guest_starts')).toEqual([{ id: theirs }]);
    // Nothing to take: the user's half never runs.
    const never = () => Promise.reject(new Error('ran'));
    expect(await api.withClaimTx(ids, take, never)).toBeNull();
    // The workers cannot become a visitor.
    expect(await codeOf(worker.withClaimTx({ ...ids, guestId: theirs }, take, never))).toBe(DENIED);
  });

  it('T-863 AC 1: the user roles and the worker cannot read what a visitor said', async () => {
    const id = await add();
    await idle(id, '3 days');
    const user = randomUUID();
    const read = sql`SELECT enc_state FROM guest_starts`;
    const none = sql`SELECT id FROM guest_starts`;
    expect(await codeOf(api.withUserTx(user, (tx) => tx.execute(none)))).toBe(DENIED);
    expect(await codeOf(api.withGlobalReadTx((tx) => tx.execute(none)))).toBe(DENIED);
    for (const scope of ['guest_sweep', 'guest_restore'] as const)
      expect(await codeOf(inScope(scope, (tx) => tx.execute(read)))).toBe(DENIED);
    // The worker's own user transactions see that the table is there, and nothing in it.
    const seen = await worker.withUserTx(user, (tx) => tx.execute(none));
    expect(seen.rows).toEqual([]);
    const gone = await worker.withUserTx(user, (tx) => tx.execute(sql`DELETE FROM guest_starts`));
    expect(gone.rowCount).toBe(0);
  });

  it('T-863 AC 1: the guest role holds this table and nothing else', async () => {
    const grants = await q<{ t: string; verb: string; col: string }>(
      `SELECT c.relname AS t, v.verb, a.attname AS col
         FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace AND n.nspname = 'public'
         JOIN pg_attribute a ON a.attrelid = c.oid AND a.attnum > 0 AND NOT a.attisdropped
         CROSS JOIN (VALUES ('SELECT'), ('INSERT'), ('UPDATE')) AS v(verb)
        WHERE c.relkind IN ('r', 'v', 'm', 'p')
          AND has_column_privilege('autopilot_guest', c.oid, a.attname, v.verb)
          AND NOT EXISTS (SELECT 1 FROM pg_depend d WHERE d.objid = c.oid AND d.deptype = 'e')`,
    );
    expect(new Set(grants.map((g) => g.t))).toEqual(new Set(['guest_starts']));
    expect(
      grants
        .filter((g) => g.verb === 'UPDATE')
        .map((g) => g.col)
        .sort(),
    ).toEqual(['enc_state', 'file_id', 'last_seen_at', 'notice_version', 'resume_notice_version']);
    const definers = await q(
      `SELECT p.proname FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
        WHERE n.nspname = 'public' AND p.prosecdef AND p.prokind = 'f'
          AND has_function_privilege('autopilot_guest', p.oid, 'EXECUTE')
          AND NOT EXISTS (SELECT 1 FROM pg_depend d WHERE d.objid = p.oid AND d.deptype = 'e')`,
    );
    expect(definers).toEqual([]);
    const sequences = await q(
      `SELECT s.relname
         FROM (SELECT oid, relname FROM pg_class
                WHERE relkind = 'S' AND relnamespace = 'public'::regnamespace OFFSET 0) s
        WHERE has_sequence_privilege('autopilot_guest', s.oid, 'USAGE')`,
    );
    expect(sequences).toEqual([]);
  });

  it('T-863 AC 1: no other role and no policy opens the table', async () => {
    const holders = await q<{ grantee: string; verb: string; col: string }>(
      `SELECT grantee::text, privilege_type AS verb, string_agg(column_name, ',' ORDER BY column_name) AS col
         FROM information_schema.column_privileges
        WHERE table_schema = 'public' AND table_name = 'guest_starts'
          AND grantee NOT IN ('autopilot_guest', (SELECT tableowner FROM pg_tables WHERE tablename = 'guest_starts'))
        GROUP BY 1, 2`,
    );
    expect(holders).toEqual([
      { grantee: 'autopilot_worker', verb: 'SELECT', col: 'file_id,id,last_seen_at' },
    ]);
    // DELETE and TRUNCATE have no column form, and row security does not cover TRUNCATE.
    const whole = await q<{ grantee: string; verb: string }>(
      `SELECT grantee::text, privilege_type::text AS verb FROM information_schema.role_table_grants
        WHERE table_schema = 'public' AND table_name = 'guest_starts'
          AND privilege_type IN ('DELETE', 'TRUNCATE', 'TRIGGER', 'REFERENCES')
          AND grantee <> (SELECT tableowner FROM pg_tables WHERE tablename = 'guest_starts')
        ORDER BY 1, 2`,
    );
    expect(whole).toEqual([
      { grantee: 'autopilot_guest', verb: 'DELETE' },
      { grantee: 'autopilot_worker', verb: 'DELETE' },
    ]);
    const policies = await q(
      `SELECT policyname, roles::text[] AS roles, cmd FROM pg_policies
        WHERE tablename = 'guest_starts' ORDER BY policyname`,
    );
    expect(policies).toEqual([
      { policyname: 'guest_starts_guest', roles: ['autopilot_guest'], cmd: 'ALL' },
      { policyname: 'guest_starts_restore_delete', roles: ['autopilot_worker'], cmd: 'DELETE' },
      { policyname: 'guest_starts_restore_select', roles: ['autopilot_worker'], cmd: 'SELECT' },
      { policyname: 'guest_starts_sweep_delete', roles: ['autopilot_worker'], cmd: 'DELETE' },
      { policyname: 'guest_starts_sweep_select', roles: ['autopilot_worker'], cmd: 'SELECT' },
    ]);
    const readers = await q(
      `SELECT proname FROM pg_proc WHERE pronamespace = 'public'::regnamespace
          AND prosrc LIKE '%guest_starts%'`,
    );
    expect(readers).toEqual([]);
  });

  it('T-863 AC 4: the sweep sees a visitor only after 24 idle hours, and acting starts them again', async () => {
    const [idleNow, active, late] = [await add(), await add(), await add()];
    await idle(idleNow, '24 hours 6 minutes');
    await idle(active, '23 hours 59 minutes');
    await idle(late, '24 hours 6 minutes');
    expect(await api.withGuestTx(active, (tx) => touchGuestStart(tx, active))).toBe(true);
    // Within five minutes the row is not written again.
    expect(await api.withGuestTx(active, (tx) => touchGuestStart(tx, active))).toBe(false);
    const listed = await inScope('guest_sweep', (tx) => listGuestsToDrop(tx, 10));
    expect(listed.map((g) => g.id).sort()).toEqual([idleNow, late].sort());
    // One of them comes back between the listing and the delete.
    await api.withGuestTx(late, (tx) => touchGuestStart(tx, late));
    expect(await inScope('guest_sweep', (tx) => dropGuests(tx, [idleNow, active, late]))).toBe(1);
    const left = await q<{ id: string }>('SELECT id FROM guest_starts');
    expect(left.map((r) => r.id).sort()).toEqual([active, late].sort());
  });

  it('T-863 AC 5: a copy of the database holds neither the key nor a readable word', async () => {
    const id = randomUUID();
    const bytes = newGuestKeyBytes();
    const ref = { userId: id, table: 'guest_starts', column: 'enc_state', rowId: id };
    const encState = new GuestKey(id, bytes).encrypt(ref, 'visa sponsorship please');
    await api.withGuestTx(id, (tx) => insertGuestStart(tx, { id, encState, noticeVersion: 1 }));
    const [row] = await q<{ line: string }>(
      'SELECT row_to_json(g)::text AS line FROM guest_starts g',
    );
    expect(row?.line).toContain(id);
    for (const form of ['hex', 'base64', 'base64url'] as const)
      for (const secret of [bytes, Buffer.from('visa sponsorship please')])
        expect(row?.line).not.toContain(Buffer.from(secret).toString(form));
    expect(row?.line).not.toContain('sponsorship');
  });

  it('a change made from an old reading is refused, and a second first fact finds the row there', async () => {
    const id = await add();
    const row = await api.withGuestTx(id, (tx) => loadGuestStart(tx, id));
    const change = (text: string) =>
      api.withGuestTx(id, (tx) =>
        updateGuestStart(tx, id, row?.version ?? '', { encState: seal(id, text) }),
      );
    // Two tabs, both from the same reading.
    expect((await Promise.all([change('one'), change('two')])).sort()).toEqual([false, true]);
    expect(
      await api.withGuestTx(id, (tx) =>
        insertGuestStart(tx, { id, encState: seal(id), noticeVersion: 1 }),
      ),
    ).toBe(false);
  });
});
