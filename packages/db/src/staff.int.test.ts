/**
 * T-512 part 2b: staff keys, one-time enrolment and the staff audit trail (docs/design/T-512.md
 * section 5). Real Postgres. Every call goes through the support role's staff_* functions.
 */
import { createHash } from 'node:crypto';
import { STAFF_AUDIT_ACTIONS } from '@autopilot/contracts';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createDatabase } from './client.js';
import { withStaffTx, type StaffTx } from './support.js';
import { asRole, createTestDatabase, DATABASE_URL, type TestDatabase } from './__tests__/db.js';

const DENIED = '42501';
/** SQLSTATE of a rejected call (drizzle wraps the driver error as `cause`), or null when it succeeded. */
async function sqlState(fn: () => Promise<unknown>): Promise<string | null> {
  try {
    await fn();
    return null;
  } catch (err) {
    const e = err as { code?: string; cause?: { code?: string } };
    return e.cause?.code ?? e.code ?? 'unknown';
  }
}
const sha = (s: string) => createHash('sha256').update(s).digest('hex');
const AAGUID = '00000000-0000-4000-8000-000000000001';

describe.skipIf(DATABASE_URL === undefined)('T-512 staff identity (database)', () => {
  let tdb: TestDatabase;
  let db: ReturnType<typeof createDatabase>;
  let admin = '';
  let admin2 = '';
  let agent = '';

  const staff = <T>(fn: (tx: StaffTx) => Promise<T>) => withStaffTx(db, { traceId: 'trace-t' }, fn);
  const audit = async () =>
    (
      await tdb.pool.query<{ action: string; detail: string | null; staff_user_id: string | null }>(
        'SELECT action, detail, staff_user_id FROM staff_audit_events ORDER BY created_at, id',
      )
    ).rows;

  beforeAll(async () => {
    tdb = await createTestDatabase();
    db = createDatabase(tdb.pool);
    const ins = async (sub: string, email: string, role: string) =>
      (
        await tdb.pool.query<{ id: string }>(
          'INSERT INTO staff_users (auth_subject, email, role) VALUES ($1,$2,$3) RETURNING id',
          [sub, email, role],
        )
      ).rows[0]?.id ?? '';
    admin = await ins('sub-admin', 'admin@corp.test', 'admin');
    admin2 = await ins('sub-admin2', 'admin2@corp.test', 'admin');
    agent = await ins('sub-agent', 'agent@corp.test', 'support');
    // Admin actions need an active key (bootstrapped admins register one first); seed one for each admin.
    for (const [who, cred] of [
      [admin, 'seed-cred-1'],
      [admin2, 'seed-cred-2'],
    ] as const) {
      await tdb.pool.query(
        "INSERT INTO staff_security_keys (staff_user_id, credential_id, public_key, aaguid, transports) VALUES ($1,$2,'pk',$3,ARRAY['usb'])",
        [who, cred, AAGUID],
      );
    }
  });
  afterAll(async () => {
    await tdb.drop();
  });

  it('holds no staff row after migrations and gives the support role no table access', async () => {
    const fresh = await createTestDatabase();
    try {
      const n = await fresh.pool.query('SELECT count(*)::int AS n FROM staff_users');
      expect((n.rows[0] as { n: number }).n).toBe(0);
    } finally {
      await fresh.drop();
    }
    for (const t of [
      'staff_users',
      'staff_security_keys',
      'staff_enrolments',
      'staff_audit_events',
    ]) {
      const code = await sqlState(() =>
        asRole(tdb.pool, 'autopilot_support', null, (c) => c.query(`SELECT * FROM ${t}`)),
      );
      expect(code).toBe(DENIED);
    }
    for (const t of [
      'staff_users',
      'staff_security_keys',
      'staff_enrolments',
      'staff_audit_events',
    ]) {
      for (const role of ['autopilot_app', 'autopilot_worker', 'autopilot_analytics'] as const) {
        const code = await sqlState(() =>
          asRole(tdb.pool, role, null, (c) => c.query(`SELECT * FROM ${t}`)),
        );
        expect(code, `${role} on ${t}`).toBe(DENIED);
      }
    }
  });

  it('finds an active staff member by SSO subject and nobody else', async () => {
    expect(await staff((t) => t.lookup('sub-agent'))).toMatchObject({
      staffId: agent,
      role: 'support',
      keyCount: 0,
    });
    expect(await staff((t) => t.lookup('nobody'))).toBeNull();
  });

  it('enrols a key with a one-time code issued by another admin', async () => {
    const code = 'enrol-code-1';
    await staff((t) => t.issueEnrolment(admin, agent, sha(code), 60));
    await staff((t) =>
      t.registerKey({
        staffId: agent,
        codeHash: sha(code),
        credentialId: 'cred-1',
        publicKey: 'pk-1',
        aaguid: AAGUID,
        transports: ['usb', 'nfc'],
      }),
    );
    expect(await staff((t) => t.lookup('sub-agent'))).toMatchObject({ keyCount: 1 });
    expect(await staff((t) => t.keys(agent))).toEqual([
      {
        credentialId: 'cred-1',
        publicKey: 'pk-1',
        aaguid: AAGUID,
        signCount: 0,
        transports: ['usb', 'nfc'],
      },
    ]);
    // The code works once.
    const again = await sqlState(() =>
      staff((t) =>
        t.registerKey({
          staffId: agent,
          codeHash: sha(code),
          credentialId: 'cred-2',
          publicKey: 'pk-2',
          aaguid: AAGUID,
          transports: [],
        }),
      ),
    );
    expect(again).toBe(DENIED);
    const actions = (await audit()).map((a) => a.action);
    expect(actions).toEqual(expect.arrayContaining(['staff.enrol.issue', 'staff.key.enroll']));
  });

  it('refuses a code for another member, an expired code and a self-issued code', async () => {
    await staff((t) => t.issueEnrolment(admin, admin2, sha('for-admin2'), 60));
    const wrongPerson = await sqlState(() =>
      staff((t) =>
        t.registerKey({
          staffId: agent,
          codeHash: sha('for-admin2'),
          credentialId: 'c3',
          publicKey: 'p',
          aaguid: AAGUID,
          transports: [],
        }),
      ),
    );
    expect(wrongPerson).toBe(DENIED);
    await staff((t) => t.issueEnrolment(admin, agent, sha('old'), 5));
    await tdb.pool.query(
      "UPDATE staff_enrolments SET expires_at = now() - interval '1 minute' WHERE code_hash = $1",
      [sha('old')],
    );
    const expired = await sqlState(() =>
      staff((t) =>
        t.registerKey({
          staffId: agent,
          codeHash: sha('old'),
          credentialId: 'c4',
          publicKey: 'p',
          aaguid: AAGUID,
          transports: [],
        }),
      ),
    );
    expect(expired).toBe(DENIED);
    expect(
      await sqlState(() => staff((t) => t.issueEnrolment(admin, admin, sha('self'), 60))),
    ).toBe(DENIED);
    expect(
      await sqlState(() => staff((t) => t.issueEnrolment(agent, admin2, sha('nonadmin'), 60))),
    ).toBe(DENIED);
  });

  it('stores only the code hash and rejects a malformed hash or ttl', async () => {
    const rows = await tdb.pool.query<{ code_hash: string }>(
      'SELECT code_hash FROM staff_enrolments',
    );
    for (const r of rows.rows) expect(r.code_hash).toMatch(/^[0-9a-f]{64}$/);
    expect(
      await sqlState(() => staff((t) => t.issueEnrolment(admin, agent, 'plain-code', 60))),
    ).toBe('22023');
    expect(
      await sqlState(() => staff((t) => t.issueEnrolment(admin, agent, sha('x'), 100000))),
    ).toBe('22023');
  });

  it('advances the signature counter and retires a key whose counter goes back', async () => {
    expect(await staff((t) => t.advanceCounter('cred-1', 5))).toBe(true);
    expect(await staff((t) => t.advanceCounter('cred-1', 6))).toBe(true);
    expect(await staff((t) => t.advanceCounter('cred-1', 6))).toBe(false);
    expect(await staff((t) => t.keys(agent))).toEqual([]);
    expect(await sqlState(() => staff((t) => t.advanceCounter('cred-1', 7)))).toBe(DENIED);
    expect((await audit()).some((a) => a.action === 'staff.key.clone_suspected')).toBe(true);
  });

  it('allows a key whose counter is always zero', async () => {
    await staff((t) => t.issueEnrolment(admin, admin2, sha('zero'), 60));
    await staff((t) =>
      t.registerKey({
        staffId: admin2,
        codeHash: sha('zero'),
        credentialId: 'cred-z',
        publicKey: 'pk',
        aaguid: AAGUID,
        transports: [],
      }),
    );
    expect(await staff((t) => t.advanceCounter('cred-z', 0))).toBe(true);
    expect(await staff((t) => t.advanceCounter('cred-z', 0))).toBe(true);
  });

  it('lets only an admin create, list and disable staff, each audited', async () => {
    const id = await staff((t) =>
      t.createStaff(admin, { authSubject: 'sub-new', email: 'new@corp.test', role: 'support' }),
    );
    expect(id).toMatch(/^[0-9a-f-]{36}$/);
    expect(
      await sqlState(() =>
        staff((t) =>
          t.createStaff(agent, { authSubject: 's2', email: 'x@corp.test', role: 'support' }),
        ),
      ),
    ).toBe(DENIED);
    expect(
      await sqlState(() =>
        staff((t) =>
          t.createStaff(admin, { authSubject: 's3', email: 'not-an-email', role: 'support' }),
        ),
      ),
    ).toBe('22023');
    expect(
      await sqlState(() =>
        staff((t) =>
          t.createStaff(admin, {
            authSubject: 's4',
            email: 'x@corp.test',
            role: 'root' as 'admin',
          }),
        ),
      ),
    ).toBe('22023');
    expect(
      await sqlState(() =>
        staff((t) =>
          t.createStaff(admin, { authSubject: 'sub-new', email: 'dup@corp.test', role: 'support' }),
        ),
      ),
    ).toBe('23505');
    expect((await staff((t) => t.listStaff(admin))).map((s) => s.email)).toContain('new@corp.test');
    expect(await sqlState(() => staff((t) => t.listStaff(agent)))).toBe(DENIED);
    await staff((t) => t.disableStaff(admin, id));
    expect(await staff((t) => t.lookup('sub-new'))).toBeNull();
    expect(await sqlState(() => staff((t) => t.disableStaff(admin, admin)))).toBe(DENIED);
    expect(await sqlState(() => staff((t) => t.disableStaff(agent, admin2)))).toBe(DENIED);
    const actions = (await audit()).map((a) => a.action);
    expect(actions).toEqual(expect.arrayContaining(['staff.create', 'staff.disable']));
  });

  it('refuses keys and sign-in lookups for a disabled member', async () => {
    const id = await staff((t) =>
      t.createStaff(admin, { authSubject: 'sub-gone', email: 'gone@corp.test', role: 'support' }),
    );
    await staff((t) => t.issueEnrolment(admin, id, sha('gone'), 60));
    await staff((t) => t.disableStaff(admin, id));
    expect(
      await sqlState(() =>
        staff((t) =>
          t.registerKey({
            staffId: id,
            codeHash: sha('gone'),
            credentialId: 'cg',
            publicKey: 'p',
            aaguid: AAGUID,
            transports: [],
          }),
        ),
      ),
    ).toBe(DENIED);
  });

  it('records sign-in events only with allowed actions, without exceeding the detail cap', async () => {
    await staff((t) => t.record(agent, 'staff.sign_in', 'ok'));
    await staff((t) => t.record(null, 'staff.sign_in_failed', 'x'.repeat(500)));
    expect(
      await sqlState(() => staff((t) => t.record(agent, 'staff.create' as 'staff.sign_in', 'x'))),
    ).toBe(DENIED);
    const rows = await audit();
    expect(rows.find((r) => r.staff_user_id === null)?.detail?.length).toBe(200);
  });

  it('keeps the staff audit trail append-only and its actions to the contract list', async () => {
    expect(
      await sqlState(() => tdb.pool.query("UPDATE staff_audit_events SET detail = 'x'")),
    ).not.toBeNull();
    expect(await sqlState(() => tdb.pool.query('DELETE FROM staff_audit_events'))).not.toBeNull();
    expect(await sqlState(() => tdb.pool.query('TRUNCATE staff_audit_events'))).not.toBeNull();
    expect(
      await sqlState(() =>
        tdb.pool.query("INSERT INTO staff_audit_events (action) VALUES ('made.up')"),
      ),
    ).toBe('23514');
    const def = await tdb.pool.query<{ def: string }>(
      "SELECT pg_get_constraintdef(oid) AS def FROM pg_constraint WHERE conname = 'staff_audit_events_action_ck'",
    );
    const listed = [...(def.rows[0]?.def ?? '').matchAll(/'([a-z_.]+)'::text/g)].map((m) => m[1]);
    expect(listed.sort()).toEqual([...STAFF_AUDIT_ACTIONS].sort());
  });

  it('rejects an AAGUID that is not a UUID', async () => {
    await staff((t) => t.issueEnrolment(admin, admin2, sha('bad-aaguid'), 60));
    expect(
      await sqlState(() =>
        staff((t) =>
          t.registerKey({
            staffId: admin2,
            codeHash: sha('bad-aaguid'),
            credentialId: 'cb',
            publicKey: 'p',
            aaguid: 'nope',
            transports: [],
          }),
        ),
      ),
    ).toBe('23514');
  });
  it('an admin with no active key can neither create nor enrol staff', async () => {
    const keyless = (
      await tdb.pool.query<{ id: string }>(
        "INSERT INTO staff_users (auth_subject, email, role) VALUES ('sub-keyless','keyless@corp.test','admin') RETURNING id",
      )
    ).rows[0]?.id as string;
    const create = await sqlState(() =>
      staff((tx) =>
        tx.createStaff(keyless, { authSubject: 'sub-x', email: 'x@corp.test', role: 'support' }),
      ),
    );
    expect(create).toBe(DENIED);
    const enrol = await sqlState(() =>
      staff((tx) => tx.issueEnrolment(keyless, agent, sha('c'.repeat(8)), 60)),
    );
    expect(enrol).toBe(DENIED);
  });
});
