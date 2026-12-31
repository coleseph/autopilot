/** T-991: the invite page's database functions, through the console's own login. Real Postgres. */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Database } from './client.js';
import { insertUser } from './auth-repo.js';
import { redeemInvite } from './invites.js';
import {
  deriveInviteKey,
  inviteHash,
  newInviteCode,
  withStaffTx,
  type StaffTx,
} from './support.js';
import { withUserTx } from './tx.js';
import {
  createTestDatabase,
  DATABASE_URL,
  loginDatabase,
  type TestDatabase,
} from './__tests__/db.js';

const sqlState = async (fn: () => Promise<unknown>): Promise<string | null> => {
  try {
    await fn();
    return null;
  } catch (err) {
    const e = err as { code?: string; cause?: { code?: string } };
    return e.cause?.code ?? e.code ?? 'unknown';
  }
};

describe.skipIf(DATABASE_URL === undefined)('invite codes on the console (T-991)', () => {
  let tdb: TestDatabase;
  let support: Database;
  let app: Database;
  const ids: Record<string, string> = {};
  const key = deriveInviteKey('k'.repeat(44));
  const staff = <T>(fn: (tx: StaffTx) => Promise<T>) =>
    withStaffTx(support, { traceId: 'trace-i' }, fn);
  const create = async (actor = 'cole') => {
    const id = randomUUID();
    const code = newInviteCode();
    await staff((tx) => tx.createInvite(ids[actor] ?? '', { id, codeHash: inviteHash(key, code) }));
    return { id, code };
  };
  const signUp = async (code: string): Promise<boolean> => {
    const id = randomUUID();
    try {
      await withUserTx(app, id, async (tx) => {
        const user = { id, workosUserId: `w_${id}`, email: `${id}@x.test` };
        await insertUser(tx, { ...user, verifiedAt: new Date() });
        if (!(await redeemInvite(tx, inviteHash(key, code)))) throw new Error('no invite');
      });
      return true;
    } catch (e) {
      if (e instanceof Error && e.message === 'no invite') return false;
      throw e;
    }
  };

  beforeAll(async () => {
    tdb = await createTestDatabase();
    support = await loginDatabase(tdb, 'support');
    app = await loginDatabase(tdb, 'app');
    for (const [name, withKey] of [
      ['cole', true],
      ['nokey', false],
    ] as const) {
      const r = await tdb.pool.query<{ id: string }>(
        "INSERT INTO staff_users (auth_subject, email, role) VALUES ($1, $2, 'admin') RETURNING id",
        [`sub-${name}`, `${name}@corp.test`],
      );
      ids[name] = r.rows[0]?.id ?? '';
      if (withKey)
        await tdb.pool.query(
          "INSERT INTO staff_security_keys (staff_user_id, credential_id, public_key, aaguid, transports) VALUES ($1, $2, 'pk', '00000000-0000-4000-8000-000000000001', ARRAY['usb'])",
          [ids[name], `cred-${name}`],
        );
    }
  });
  afterAll(async () => {
    await tdb.drop();
  });

  it('T-991 AC 5: a code made on the console signs one person up, and creating it is audited', async () => {
    const { id, code } = await create();
    expect(code).toMatch(/^[2-9A-HJ-NP-Z]{4}(-[2-9A-HJ-NP-Z]{4}){2}$/);
    expect(await signUp(code)).toBe(true);
    expect(await signUp(code)).toBe(false);
    const list = await staff((tx) => tx.listInvites(ids['cole'] ?? ''));
    expect(list[0]).toMatchObject({ id, cancelledAt: null });
    expect(list[0]?.usedAt).not.toBeNull();
    expect(Object.keys(list[0] ?? {}).sort()).toEqual([
      'cancelledAt',
      'createdAt',
      'expiresAt',
      'id',
      'usedAt',
    ]);
    const audit = await tdb.pool.query<{ detail: string }>(
      "SELECT detail FROM staff_audit_events WHERE action = 'invite.create'",
    );
    expect(audit.rows).toEqual([{ detail: `id=${id}` }]);
  });

  it('T-991 AC 5: a cancelled code signs nobody up; a used or unknown one cannot be cancelled', async () => {
    const { id, code } = await create();
    await staff((tx) => tx.cancelInvite(ids['cole'] ?? '', id));
    expect(await signUp(code)).toBe(false);
    for (const gone of [id, randomUUID()])
      expect(await sqlState(() => staff((tx) => tx.cancelInvite(ids['cole'] ?? '', gone)))).toBe(
        'P0002',
      );
  });

  it('T-991 AC 5: without a security key nobody makes a code, and the app login cannot call it', async () => {
    expect(await sqlState(() => create('nokey'))).toBe('42501');
    expect(
      await sqlState(() =>
        withUserTx(app, randomUUID(), (tx) =>
          tx.execute(
            `select staff_invite_create('${ids['cole'] ?? ''}', gen_random_uuid(), decode(repeat('00', 32), 'hex'))`,
          ),
        ),
      ),
    ).toBe('42501');
  });
});
