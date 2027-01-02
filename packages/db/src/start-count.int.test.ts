/**
 * T-865 part 2 on real Postgres: the count query sorts roles into classes, the role that runs it reads
 * `start_roles` and nothing else, and a slow or writing statement is stopped (D4, D7).
 */
import { randomUUID } from 'node:crypto';
import { describe, expect, it, beforeAll, afterAll } from 'vitest';
import {
  createTestDatabase,
  DATABASE_URL,
  loginDataAccess,
  type TestDatabase,
} from './__tests__/db.js';
import type { DataAccessHandle } from './access.js';
import { countStartClasses } from './start-count.js';

const T1 = randomUUID();
const T2 = randomUUID();
const NEAR = randomUUID();
const FAR = randomUUID();
const DENIED = '42501';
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

describe.skipIf(DATABASE_URL === undefined)('T-865 the count role and its query', () => {
  let tdb: TestDatabase;
  let api: DataAccessHandle;
  const q = async (text: string, params: unknown[] = []) =>
    (await tdb.pool.query(text, params)).rows as Record<string, unknown>[];

  const role = (o: Record<string, unknown>) =>
    q(
      `INSERT INTO start_roles (role_id, title_id, level, work_type, refuses_sponsor, needs_us_person,
         needs_clearance, pay_top_usd, mode, remote_us, in_us, place_ids, states, first_listed_at, hidden)
       VALUES ($1, $2, $3, NULL, $4, false, false, $5, $6, $7, true, $8::uuid[], $9::text[], now(), $10)`,
      [
        randomUUID(),
        o.title ?? T1,
        o.level ?? null,
        o.refuses ?? false,
        o.pay ?? null,
        o.mode ?? 'remote',
        o.mode === undefined || o.mode === 'remote',
        o.places ?? [],
        o.states ?? [],
        o.hidden ?? false,
      ],
    );

  beforeAll(async () => {
    tdb = await createTestDatabase();
    api = await loginDataAccess(tdb, 'app');
    // The foreign key to job_search is part 1's business; these rows stand alone.
    await q('ALTER TABLE start_roles DROP CONSTRAINT start_roles_role_id_job_search_role_id_fk');
  });
  afterAll(async () => {
    await api.close();
    await tdb.drop();
  });

  it('T-865 AC 1: counts classes by title, ring, state, pay and flags, and never a hidden role', async () => {
    await role({ level: 'mid', pay: 160_000 });
    await role({ level: 'mid', pay: 160_000 });
    await role({ level: 'mid', pay: 140_000 });
    await role({ level: 'senior', refuses: true });
    await role({ hidden: true });
    await role({ title: T2 });
    await role({ mode: 'onsite', places: [NEAR], states: ['US-TX'] });
    await role({ mode: 'onsite', places: [FAR] });
    const classes = await api.withStartCountTx((tx) =>
      countStartClasses(tx, {
        titles: [T1],
        places: [
          { id: NEAR, inside: true },
          { id: FAR, inside: false },
        ],
        states: ['US-TX'],
        wish: 150_000,
        lowered: 135_000,
      }),
    );
    const n = (f: (c: (typeof classes)[number]) => boolean) =>
      classes.filter(f).reduce((a, c) => a + c.n, 0);
    expect(n(() => true)).toBe(6);
    expect(n((c) => c.titleId === T2)).toBe(0);
    expect(n((c) => c.pay === 'wish' && c.level === 'mid')).toBe(2);
    expect(n((c) => c.pay === 'lowered')).toBe(1);
    expect(n((c) => c.ring === 'inner' && c.inState)).toBe(1);
    expect(n((c) => c.ring === 'outer')).toBe(1);
    expect(n((c) => c.refusesSponsor)).toBe(1);
  });

  it('T-865 AC 2: the role reads start_roles and the card view and nothing else, and cannot write', async () => {
    const as = (sql: string) => codeOf(api.withStartCountTx((tx) => tx.execute(sql as never)));
    expect(await as('SELECT count(*) FROM start_roles')).toBe('no error');
    for (const table of ['guest_starts', 'users', 'jobs', 'job_search', 'applications'])
      expect(await as(`SELECT 1 FROM ${table} LIMIT 1`), table).toBe(DENIED);
    // A read-only transaction: an insert is refused before the grant is asked.
    expect(await as('DELETE FROM start_roles')).not.toBe('no error');
    const grants = await q(
      `SELECT table_name, privilege_type FROM information_schema.role_table_grants
        WHERE grantee = 'autopilot_start_count' ORDER BY 1, 2`,
    );
    expect(grants).toEqual([
      { table_name: 'start_role_cards', privilege_type: 'SELECT' },
      { table_name: 'start_roles', privilege_type: 'SELECT' },
    ]);
    const routines = await q(
      `SELECT routine_name FROM information_schema.role_routine_grants WHERE grantee = 'autopilot_start_count'`,
    );
    expect(routines).toEqual([]);
  });

  it('T-865 AC 3: a statement that runs past two seconds is cancelled', async () => {
    expect(await codeOf(api.withStartCountTx((tx) => tx.execute('SELECT pg_sleep(3)')))).toBe(
      '57014',
    );
  });
});
