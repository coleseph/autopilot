/**
 * T-953 part 2a: who may confirm what a site's terms allow, and what the API and workers can read
 * of it (docs/design/T-953.md D4). Real Postgres, deployed-shaped logins. The staff functions run as
 * the support role; the reader runs as the app and worker roles.
 */
import { sql } from 'drizzle-orm';
import {
  entryContentHash,
  resolveSubmissionTerms,
  TERMS_REGISTER,
  TERMS_REGISTER_VERSION,
} from '@autopilot/core';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Database } from './client.js';
import { withStaffTx, type StaffTx } from './support.js';
import { listActiveTermsConfirmations } from './terms-confirmations.js';
import { withGlobalReadTx } from './tx.js';
import {
  createTestDatabase,
  DATABASE_URL,
  loginDatabase,
  type TestDatabase,
} from './__tests__/db.js';

const DENIED = '42501';
const NOT_FOUND = 'P0002';
const TABLES = ['submission_terms_confirmations', 'terms_page_snapshots', 'terms_review_tasks'];

async function sqlState(fn: () => Promise<unknown>): Promise<string | null> {
  try {
    await fn();
    return null;
  } catch (err) {
    const e = err as { code?: string; cause?: { code?: string } };
    return e.cause?.code ?? e.code ?? 'unknown';
  }
}

const greenhouse = TERMS_REGISTER.find(
  (e) => e.system === 'greenhouse' && e.employer === undefined,
);
const GREENHOUSE_HASH = greenhouse === undefined ? '' : entryContentHash(greenhouse);
const SAY = { evidence: 'Read the page on 2026-12-26 and agree.', capacity: 'owner' as const };

describe.skipIf(DATABASE_URL === undefined)('T-953 terms confirmations (database)', () => {
  let tdb: TestDatabase;
  let support: Database;
  let app: Database;
  let worker: Database;
  const ids: Record<string, string> = {};
  const staff = <T>(fn: (tx: StaffTx) => Promise<T>) =>
    withStaffTx(support, { traceId: 'trace-t' }, fn);
  const confirm = (who: string, hash = GREENHOUSE_HASH, employer: string | null = null) =>
    staff((tx) =>
      tx.confirmTerms(who, {
        system: 'greenhouse',
        employer,
        entryHash: hash,
        registerVersion: TERMS_REGISTER_VERSION,
        ...SAY,
      }),
    );
  const active = (db: Database) => withGlobalReadTx(db, (tx) => listActiveTermsConfirmations(tx));
  const count = async (table: string) =>
    Number((await tdb.pool.query<{ n: string }>(`SELECT count(*) AS n FROM ${table}`)).rows[0]?.n);

  beforeAll(async () => {
    tdb = await createTestDatabase();
    // Counted before any test writes: a migrated database holds no confirmation and no grant.
    for (const t of TABLES) ids[`rows_${t}`] = String(await count(t));
    const granted = await tdb.pool.query<{ n: string }>(
      'SELECT count(*) AS n FROM staff_users WHERE terms_confirmer',
    );
    ids['granted'] = String(granted.rows[0]?.n);
    support = await loginDatabase(tdb, 'support');
    app = await loginDatabase(tdb, 'app');
    worker = await loginDatabase(tdb, 'worker');
    const ins = async (name: string, role: string) => {
      const r = await tdb.pool.query<{ id: string }>(
        'INSERT INTO staff_users (auth_subject, email, role) VALUES ($1,$2,$3) RETURNING id',
        [`sub-${name}`, `${name}@corp.test`, role],
      );
      ids[name] = r.rows[0]?.id ?? '';
      await tdb.pool.query(
        "INSERT INTO staff_security_keys (staff_user_id, credential_id, public_key, aaguid, transports) VALUES ($1,$2,'pk','00000000-0000-4000-8000-000000000001',ARRAY['usb'])",
        [ids[name], `cred-${name}`],
      );
    };
    await ins('cole', 'admin');
    await ins('lawyer', 'support');
    await ins('agent', 'support');
    await ins('other', 'admin');
    await tdb.pool.query(
      "INSERT INTO staff_users (auth_subject, email, role) VALUES ('sub-nokey', 'nokey@corp.test', 'support')",
    );
    ids['nokey'] =
      (
        await tdb.pool.query<{ id: string }>(
          "SELECT id FROM staff_users WHERE auth_subject = 'sub-nokey'",
        )
      ).rows[0]?.id ?? '';
  });
  afterAll(async () => {
    await tdb.drop();
  });

  it('T-953 AC 3: a migrated database holds no confirmation, no snapshot, no task and no grant', () => {
    expect(ids['rows_submission_terms_confirmations']).toBe('0');
    expect(ids['rows_terms_page_snapshots']).toBe('0');
    expect(ids['rows_terms_review_tasks']).toBe('0');
    expect(ids['granted']).toBe('0');
  });

  it('T-953 AC 3: with no confirmation the seeded greenhouse entry stays one click', async () => {
    const one = resolveSubmissionTerms({
      system: 'greenhouse',
      employer: null,
      candidateLogin: false,
      today: '2026-12-26',
      register: { version: TERMS_REGISTER_VERSION, entries: [...TERMS_REGISTER] },
      confirmations: await active(app),
    });
    expect(one.mode).toBe('one_click');
    expect(one.reason).toBe('terms_unconfirmed');
  });

  it('T-953 AC 2: confirming needs the grant, whatever the role', async () => {
    expect(await sqlState(() => confirm(ids['agent'] ?? ''))).toBe(DENIED);
    expect(await sqlState(() => confirm(ids['cole'] ?? ''))).toBe(DENIED);
    expect(await count('submission_terms_confirmations')).toBe(0);
  });

  it('T-953 AC 2: granting takes an admin, and every grant is audited', async () => {
    expect(
      await sqlState(() =>
        staff((tx) => tx.grantTermsConfirmer(ids['agent'] ?? '', ids['agent'] ?? '', true)),
      ),
    ).toBe(DENIED);
    expect(
      await sqlState(() =>
        staff((tx) => tx.grantTermsConfirmer(ids['lawyer'] ?? '', ids['lawyer'] ?? '', true)),
      ),
    ).toBe(DENIED);
    expect(
      await sqlState(() =>
        staff((tx) => tx.grantTermsConfirmer(ids['cole'] ?? '', crypto.randomUUID(), true)),
      ),
    ).toBe(NOT_FOUND);
    await staff((tx) => tx.grantTermsConfirmer(ids['cole'] ?? '', ids['cole'] ?? '', true));
    await staff((tx) => tx.grantTermsConfirmer(ids['cole'] ?? '', ids['lawyer'] ?? '', true));
    await staff((tx) => tx.grantTermsConfirmer(ids['cole'] ?? '', ids['nokey'] ?? '', true));
    expect(await staff((tx) => tx.termsConfirmer(ids['lawyer'] ?? ''))).toBe(true);
    expect(await staff((tx) => tx.termsConfirmer(ids['agent'] ?? ''))).toBe(false);
    const audit = await tdb.pool.query<{ action: string; detail: string }>(
      "SELECT action, detail FROM staff_audit_events WHERE action = 'terms.grant' ORDER BY created_at, id",
    );
    expect(audit.rows.map((r) => r.detail)).toEqual([
      `target=${ids['cole']} on=true`,
      `target=${ids['lawyer']} on=true`,
      `target=${ids['nokey']} on=true`,
    ]);
  });

  it('T-953 AC 2: a confirmer with no security key is refused', async () => {
    expect(await sqlState(() => confirm(ids['nokey'] ?? ''))).toBe(DENIED);
  });

  it('T-953 AC 2: a confirmation names the staff member who made it and is audited', async () => {
    const id = await confirm(ids['cole'] ?? '');
    const row = await tdb.pool.query<{
      confirmed_by: string;
      capacity: string;
      entry_hash: string;
    }>(
      'SELECT confirmed_by, capacity, entry_hash FROM submission_terms_confirmations WHERE id = $1',
      [id],
    );
    expect(row.rows[0]).toEqual({
      confirmed_by: ids['cole'],
      capacity: 'owner',
      entry_hash: GREENHOUSE_HASH,
    });
    const audit = await tdb.pool.query<{ detail: string; staff_user_id: string }>(
      "SELECT detail, staff_user_id FROM staff_audit_events WHERE action = 'terms.confirm'",
    );
    expect(audit.rows).toHaveLength(1);
    expect(audit.rows[0]?.staff_user_id).toBe(ids['cole']);
    expect(audit.rows[0]?.detail).toContain(`hash=${GREENHOUSE_HASH.slice(0, 12)}`);
  });

  it('T-953 AC 3: the confirmation lets the entry through, and only for that exact hash', async () => {
    const confirmations = await active(app);
    expect(confirmations).toHaveLength(1);
    const input = {
      system: 'greenhouse',
      employer: null,
      candidateLogin: false,
      today: '2026-12-26',
      register: { version: TERMS_REGISTER_VERSION, entries: [...TERMS_REGISTER] },
    };
    expect(resolveSubmissionTerms({ ...input, confirmations }).mode).toBe('auto_allowed');
    // The same person confirming a different hash opens nothing: the register entry did not change.
    const stale = confirmations.map((c) => ({ ...c, entryHash: 'a'.repeat(64) }));
    expect(resolveSubmissionTerms({ ...input, confirmations: stale }).mode).toBe('one_click');
  });

  it('T-953 AC 2: an entry is confirmed once at a time, and a bad hash or capacity is refused', async () => {
    expect(await sqlState(() => confirm(ids['lawyer'] ?? ''))).toBe('23505');
    expect(await sqlState(() => confirm(ids['lawyer'] ?? '', 'not-a-hash'))).toBe('23514');
    const bad = (capacity: string) =>
      staff((tx) =>
        tx.confirmTerms(ids['lawyer'] ?? '', {
          system: 'lever',
          employer: null,
          entryHash: 'b'.repeat(64),
          registerVersion: 'terms-v1',
          evidence: 'x',
          capacity: capacity as 'owner',
        }),
      );
    expect(await sqlState(() => bad('build_session'))).toBe('23514');
    expect(
      await sqlState(() =>
        staff((tx) =>
          tx.confirmTerms(ids['lawyer'] ?? '', {
            system: 'Lever; drop',
            employer: null,
            entryHash: 'b'.repeat(64),
            registerVersion: 'terms-v1',
            evidence: 'x',
            capacity: 'counsel',
          }),
        ),
      ),
    ).toBe('22023');
  });

  it('T-953 AC 2: the workers read the same confirmations, and a revoked grant ends them', async () => {
    // A worker login cannot become the app role, so it reads in its own transaction.
    expect(await worker.transaction((tx) => listActiveTermsConfirmations(tx))).toHaveLength(1);
    await staff((tx) => tx.grantTermsConfirmer(ids['cole'] ?? '', ids['cole'] ?? '', false));
    expect(await active(app)).toEqual([]);
    await staff((tx) => tx.grantTermsConfirmer(ids['cole'] ?? '', ids['cole'] ?? '', true));
    expect(await active(app)).toHaveLength(1);
  });

  it('T-953 AC 2: a disabled confirmer no longer counts', async () => {
    await tdb.pool.query('UPDATE staff_users SET disabled_at = now() WHERE id = $1', [ids['cole']]);
    expect(await active(app)).toEqual([]);
    await tdb.pool.query('UPDATE staff_users SET disabled_at = NULL WHERE id = $1', [ids['cole']]);
    expect(await active(app)).toHaveLength(1);
  });

  it('T-953 AC 2: withdrawing needs a confirmer or an admin, is audited and ends the confirmation', async () => {
    const [row] = await staff((tx) => tx.listTermsConfirmations(ids['cole'] ?? ''));
    expect(row?.confirmedByEmail).toBe('cole@corp.test');
    expect(
      await sqlState(() => staff((tx) => tx.withdrawTerms(ids['agent'] ?? '', row?.id ?? ''))),
    ).toBe(DENIED);
    expect(await sqlState(() => staff((tx) => tx.listTermsConfirmations(ids['agent'] ?? '')))).toBe(
      DENIED,
    );
    await staff((tx) => tx.withdrawTerms(ids['lawyer'] ?? '', row?.id ?? ''));
    expect(await active(app)).toEqual([]);
    expect(
      await sqlState(() => staff((tx) => tx.withdrawTerms(ids['cole'] ?? '', row?.id ?? ''))),
    ).toBe(NOT_FOUND);
    const audit = await tdb.pool.query<{ detail: string }>(
      "SELECT detail FROM staff_audit_events WHERE action = 'terms.withdraw'",
    );
    expect(audit.rows).toEqual([{ detail: `id=${row?.id}` }]);
    // The row is kept, with who withdrew it; and the same hash can be confirmed again.
    const kept = await tdb.pool.query<{ withdrawn_by: string }>(
      'SELECT withdrawn_by FROM submission_terms_confirmations WHERE id = $1',
      [row?.id],
    );
    expect(kept.rows[0]?.withdrawn_by).toBe(ids['lawyer']);
    await confirm(ids['lawyer'] ?? '');
    expect(await active(app)).toHaveLength(1);
  });

  it('T-953 AC 2: the app and worker logins cannot read or write any terms table, or call a staff function', async () => {
    for (const db of [app, worker]) {
      for (const t of TABLES) {
        expect(await sqlState(() => db.execute(sql.raw(`SELECT * FROM ${t}`)))).toBe(DENIED);
        expect(await sqlState(() => db.execute(sql.raw(`DELETE FROM ${t}`)))).toBe(DENIED);
      }
      expect(
        await sqlState(() =>
          db.execute(
            sql.raw(
              `INSERT INTO submission_terms_confirmations (system, entry_hash, register_version, capacity, confirmed_by, evidence) VALUES ('lever', '${'c'.repeat(64)}', 'terms-v1', 'owner', '${ids['cole']}', 'x')`,
            ),
          ),
        ),
      ).toBe(DENIED);
      expect(
        await sqlState(() =>
          db.execute(
            sql.raw(
              `SELECT staff_terms_confirm('${ids['cole']}', 'lever', null, '${'c'.repeat(64)}', 'terms-v1', 'owner', 'x')`,
            ),
          ),
        ),
      ).toBe(DENIED);
      expect(
        await sqlState(() => db.execute(sql.raw(`UPDATE staff_users SET terms_confirmer = true`))),
      ).toBe(DENIED);
    }
    expect(await count('submission_terms_confirmations')).toBe(2);
  });

  it('T-953 AC 2: the support login has no table privilege on the terms tables either', async () => {
    for (const t of TABLES)
      expect(await sqlState(() => support.execute(sql.raw(`SELECT * FROM ${t}`)))).toBe(DENIED);
  });
});
