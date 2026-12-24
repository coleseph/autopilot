/**
 * T-604 part 1 (docs/design/T-604.md section 12, test 9 and the storage half of test 10): RLS
 * isolation, the address/hash pairing, the unique hash, the closed source and bucket values, the
 * suppression functions for the app and worker roles, no direct read of the suppression table, the
 * weekly discovery and user-contact caps, and masked listing.
 */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { type Database } from './client.js';
import {
  NEW_CONTACT_WEEKLY_CAP,
  USER_CONTACT_WEEKLY_CAP,
  addUserContact,
  contactEmailHash,
  isSuppressed,
  listContacts,
  markContactUsed,
  maskEmail,
  normalizeEmail,
  persistCandidates,
  revealEmail,
  suppressContact,
  type ContactInput,
} from './contacts.js';
import { withUserTx } from './tx.js';
import {
  asRole,
  createTestDatabase,
  DATABASE_URL,
  type TestDatabase,
  loginDatabase,
} from './__tests__/db.js';

const KEY = Buffer.from('k'.repeat(32));
const KEY2 = Buffer.from('j'.repeat(32));

function candidate(i: number, over: Partial<ContactInput> = {}): ContactInput {
  const email = `person${String(i)}@acme.example`;
  return {
    companyId: null,
    jobId: null,
    name: `Person ${String(i)}`,
    roleTitle: 'Engineering Manager',
    email,
    emailHash: contactEmailHash(KEY, email),
    roleBucket: 'hiring_manager',
    source: 'company_page',
    sourceUrl: 'https://acme.example/team',
    ...over,
  };
}

describe('pure helpers', () => {
  it('normalises by trim and lowercase only', () => {
    expect(normalizeEmail('  Jane.Doe+Tag@Acme.Example ')).toBe('jane.doe+tag@acme.example');
  });
  it('hashes the normalised address, so case and spaces never matter', () => {
    expect(Buffer.from(contactEmailHash(KEY, ' A@B.example '))).toEqual(
      Buffer.from(contactEmailHash(KEY, 'a@b.example')),
    );
    expect(Buffer.from(contactEmailHash(KEY, 'a@b.example'))).not.toEqual(
      Buffer.from(contactEmailHash(KEY2, 'a@b.example')),
    );
  });
  it('masks all but the first character and the domain', () => {
    expect(maskEmail('jane@acme.example')).toBe('j•••@acme.example');
    expect(maskEmail('nonsense')).toBe('•••');
  });
});

describe.skipIf(DATABASE_URL === undefined)('T-604 contacts', () => {
  let tdb: TestDatabase;
  const a = randomUUID();
  const b = randomUUID();

  beforeAll(async () => {
    tdb = await createTestDatabase();
    appDb = await loginDatabase(tdb, 'app');
    for (const [id, n] of [
      [a, 'a'],
      [b, 'b'],
    ] as const) {
      await tdb.pool.query('INSERT INTO users (id, workos_user_id, email) VALUES ($1, $2, $3)', [
        id,
        `wos_${n}`,
        `${n}@example.test`,
      ]);
    }
  });
  afterAll(async () => {
    await tdb.drop();
  });

  let appDb: Database;
  const db = () => appDb;

  it('isolates contacts per user (RLS)', async () => {
    await withUserTx(db(), a, (tx) => persistCandidates(tx, a, [candidate(1)]));
    expect(await withUserTx(db(), a, (tx) => listContacts(tx))).toHaveLength(1);
    expect(await withUserTx(db(), b, (tx) => listContacts(tx))).toHaveLength(0);
  });

  it('shows discovered addresses masked and the user’s own back to them', async () => {
    await withUserTx(db(), b, async (tx) => {
      await persistCandidates(tx, b, [candidate(2)]);
      const mine = candidate(3, { source: 'user', sourceUrl: null });
      expect(await addUserContact(tx, b, mine)).toBe('added');
      const rows = await listContacts(tx);
      const found = rows.find((r) => r.source === 'company_page');
      const typed = rows.find((r) => r.source === 'user');
      expect(found?.email).toBe('p•••@acme.example');
      expect(typed?.email).toBe('person3@acme.example');
    });
  });

  it('keeps a person without an address, undraftable', async () => {
    const c = candidate(4, { email: null, emailHash: null, roleBucket: 'team_member' });
    await withUserTx(db(), a, (tx) => persistCandidates(tx, a, [c]));
    const rows = await withUserTx(db(), a, (tx) => listContacts(tx));
    const row = rows.find((r) => r.name === 'Person 4');
    expect(row?.hasEmail).toBe(false);
    expect(row?.email).toBeNull();
  });

  it('one row per (user, address hash); the same address for another user is a separate row', async () => {
    const c = candidate(5);
    const first = await withUserTx(db(), a, (tx) => persistCandidates(tx, a, [c]));
    const again = await withUserTx(db(), a, (tx) => persistCandidates(tx, a, [c]));
    const other = await withUserTx(db(), b, (tx) => persistCandidates(tx, b, [c]));
    expect([first.inserted, again.duplicates, other.inserted]).toEqual([1, 1, 1]);
  });

  it('enforces the table rules in SQL: pairing, source, bucket', async () => {
    // A new row needs a role-owned session, so run as the app role with the user set.
    const asApp = (cols: string, vals: unknown[]) =>
      asRole(tdb.pool, 'autopilot_app', a, async (c) => {
        await c.query('SAVEPOINT s');
        try {
          await c.query(
            `INSERT INTO contacts (user_id, name, ${cols}) VALUES ($1, 'X', ${vals.map((_, i) => `$${String(i + 2)}`).join(', ')})`,
            [a, ...vals],
          );
          return 'ok';
        } catch (err) {
          return (err as { code?: string }).code ?? 'unknown';
        }
      });
    expect(await asApp('email, source', ['x@y.example', 'user'])).toBe('23514'); // address without hash
    expect(await asApp('email_hash, source', [Buffer.from('h'), 'user'])).toBe('23514');
    expect(await asApp('source', ['github_org'])).toBe('23514');
    expect(await asApp('source, role_bucket', ['user', 'ceo'])).toBe('23514');
    expect(await asApp('source', ['user'])).toBe('ok');
  });

  it('suppression: the app and worker roles can ask and record, and neither can read the table', async () => {
    const h = contactEmailHash(KEY, 'gone@acme.example');
    const old = contactEmailHash(KEY2, 'gone@acme.example');
    for (const role of ['autopilot_app', 'autopilot_worker'] as const) {
      await asRole(tdb.pool, role, a, async (c) => {
        const none = await c.query<{ s: boolean }>(
          'SELECT app_contact_is_suppressed($1::bytea[]) AS s',
          [[Buffer.from(h)]],
        );
        expect(none.rows[0]?.s).toBe(false);
        await c.query("SELECT app_contact_suppress($1, 'recipient_link', 1)", [Buffer.from(h)]);
        const yes = await c.query<{ s: boolean }>(
          'SELECT app_contact_is_suppressed($1::bytea[]) AS s',
          [[Buffer.from(old), Buffer.from(h)]],
        );
        expect(yes.rows[0]?.s).toBe(true);
        const direct = await c.query('SELECT 1 FROM contact_suppressions').then(
          () => 'ok',
          (e: unknown) => (e as { code?: string }).code,
        );
        expect(direct).toBe('42501');
      });
    }
  });

  it('suppression persists and is idempotent, and the list stores hashes with their source', async () => {
    const h = contactEmailHash(KEY, 'optout@acme.example');
    await withUserTx(db(), a, (tx) => suppressContact(tx, h, 'user_marked', 1));
    await withUserTx(db(), b, (tx) => suppressContact(tx, h, 'recipient_link', 1));
    expect(await withUserTx(db(), b, (tx) => isSuppressed(tx, [h]))).toBe(true);
    const rows = await tdb.pool.query(
      'SELECT source, key_version FROM contact_suppressions WHERE email_hash = $1',
      [Buffer.from(h)],
    );
    expect(rows.rows).toEqual([{ source: 'user_marked', key_version: 1 }]);
  });

  it('a candidate whose address is suppressed is stored flagged, and its address is not revealed', async () => {
    const c = candidate(6, { email: 'optout@acme.example' });
    const c2 = { ...c, emailHash: contactEmailHash(KEY, 'optout@acme.example') };
    await withUserTx(db(), a, async (tx) => {
      await persistCandidates(tx, a, [c2]);
      const row = (await listContacts(tx)).find((r) => r.name === 'Person 6');
      expect(row?.suppressed).toBe(true);
      expect(await revealEmail(tx, row?.id ?? '', [c2.emailHash])).toBeNull();
    });
  });

  it('reveals the full address for an unsuppressed contact only to its owner', async () => {
    const c = candidate(7);
    const id = await withUserTx(db(), a, async (tx) => {
      await persistCandidates(tx, a, [c]);
      return (await listContacts(tx)).find((r) => r.name === 'Person 7')?.id ?? '';
    });
    const hash = c.emailHash ? [c.emailHash] : [];
    expect(await withUserTx(db(), a, (tx) => revealEmail(tx, id, hash))).toBe(c.email);
    expect(await withUserTx(db(), b, (tx) => revealEmail(tx, id, hash))).toBeNull();
  });

  it('stops storing discovered contacts at the weekly cap, and counts user contacts apart', async () => {
    const u = randomUUID();
    await tdb.pool.query('INSERT INTO users (id, workos_user_id, email) VALUES ($1, $2, $3)', [
      u,
      'wos_cap',
      'cap@example.test',
    ]);
    const batch = Array.from({ length: NEW_CONTACT_WEEKLY_CAP + 3 }, (_, i) => candidate(100 + i));
    const r = await withUserTx(db(), u, (tx) => persistCandidates(tx, u, batch));
    expect(r).toEqual({ inserted: NEW_CONTACT_WEEKLY_CAP, duplicates: 0, capped: 3 });
    const more = await withUserTx(db(), u, (tx) => persistCandidates(tx, u, [candidate(200)]));
    expect(more.capped).toBe(1);
    // The user's own contacts have their own ceiling.
    const results: string[] = [];
    await withUserTx(db(), u, async (tx) => {
      for (let i = 0; i < USER_CONTACT_WEEKLY_CAP + 1; i++) {
        results.push(
          await addUserContact(tx, u, candidate(300 + i, { source: 'user', sourceUrl: null })),
        );
      }
    });
    expect(results.filter((x) => x === 'added')).toHaveLength(USER_CONTACT_WEEKLY_CAP);
    expect(results.at(-1)).toBe('cap');
  });

  it('refuses a discovered contact through the user path and the reverse', async () => {
    await expect(
      withUserTx(db(), a, (tx) => addUserContact(tx, a, candidate(8))),
    ).rejects.toThrow();
    await expect(
      withUserTx(db(), a, (tx) =>
        persistCandidates(tx, a, [candidate(9, { source: 'user', sourceUrl: null })]),
      ),
    ).rejects.toThrow();
  });

  it('using a contact moves last_used_at and updated_at (retention clock), and the hash check is validated', async () => {
    await withUserTx(db(), a, (tx) => persistCandidates(tx, a, [candidate(20)]));
    const [row] = await withUserTx(db(), a, async (tx) => {
      const rows = await listContacts(tx);
      return rows.filter((r) => r.name === candidate(20).name);
    });
    expect(row).toBeDefined();
    const id = row?.id ?? '';
    await tdb.pool.query(
      `UPDATE contacts SET updated_at = now() - interval '400 days' WHERE id = $1`,
      [id],
    );
    await withUserTx(db(), a, (tx) => markContactUsed(tx, id));
    const after = await tdb.pool.query<{ used: boolean; fresh: boolean }>(
      `SELECT last_used_at IS NOT NULL AS used, updated_at > now() - interval '1 day' AS fresh
         FROM contacts WHERE id = $1`,
      [id],
    );
    expect(after.rows[0]).toEqual({ used: true, fresh: true });
    const ck = await tdb.pool.query<{ convalidated: boolean }>(
      `SELECT convalidated FROM pg_constraint WHERE conname = 'contacts_email_hash_ck'`,
    );
    expect(ck.rows[0]?.convalidated).toBe(true);
  });
});
