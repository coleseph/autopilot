/**
 * T-953 part 2c: what the admin /terms view reads and writes (docs/design/T-953.md D4). Real Postgres,
 * deployed-shaped logins. A task is opened the way the weekly watcher opens it (here: directly, as the
 * database owner, because the watcher's writer lives in the workers).
 */
import { entryContentHash, TERMS_REGISTER, TERMS_REGISTER_VERSION } from '@autopilot/core';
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
const BAD_NOTE = '23514';
const URL_ = 'https://my.greenhouse.io/users/agreement';
const NOTE = 'Read the change: only the contact address moved.';

async function sqlState(fn: () => Promise<unknown>): Promise<string | null> {
  try {
    await fn();
    return null;
  } catch (err) {
    const e = err as { code?: string; cause?: { code?: string } };
    return e.cause?.code ?? e.code ?? 'unknown';
  }
}

const greenhouse = TERMS_REGISTER.find((e) => e.system === 'greenhouse');
const HASH = greenhouse === undefined ? '' : entryContentHash(greenhouse);

describe.skipIf(DATABASE_URL === undefined)('T-953 terms console (database)', () => {
  let tdb: TestDatabase;
  let support: Database;
  let app: Database;
  let worker: Database;
  const ids: Record<string, string> = {};
  const staff = <T>(fn: (tx: StaffTx) => Promise<T>) =>
    withStaffTx(support, { traceId: 'trace-c' }, fn);
  const count = async (table: string, where = 'true') =>
    Number(
      (await tdb.pool.query<{ n: string }>(`SELECT count(*) AS n FROM ${table} WHERE ${where}`))
        .rows[0]?.n,
    );
  const openTask = async (kind = 'changed', oldHash = 'a'.repeat(64), newHash = 'b'.repeat(64)) =>
    (
      await tdb.pool.query<{ id: string }>(
        `INSERT INTO terms_review_tasks (url, kind, entries, old_hash, new_hash, opened_at)
         VALUES ($1, $2, ARRAY['greenhouse'], $3, $4, now()) RETURNING id`,
        [URL_, kind, oldHash, newHash],
      )
    ).rows[0]?.id ?? '';

  beforeAll(async () => {
    tdb = await createTestDatabase();
    support = await loginDatabase(tdb, 'support');
    app = await loginDatabase(tdb, 'app');
    worker = await loginDatabase(tdb, 'worker');
    const ins = async (name: string, role: string, key = true) => {
      const r = await tdb.pool.query<{ id: string }>(
        'INSERT INTO staff_users (auth_subject, email, role) VALUES ($1,$2,$3) RETURNING id',
        [`sub-${name}`, `${name}@corp.test`, role],
      );
      ids[name] = r.rows[0]?.id ?? '';
      if (key) {
        await tdb.pool.query(
          "INSERT INTO staff_security_keys (staff_user_id, credential_id, public_key, aaguid, transports) VALUES ($1,$2,'pk','00000000-0000-4000-8000-000000000001',ARRAY['usb'])",
          [ids[name], `cred-${name}`],
        );
      }
    };
    await ins('cole', 'admin');
    await ins('lawyer', 'support');
    await ins('agent', 'support');
    await ins('nokey', 'admin', false);
    await staff((tx) => tx.grantTermsConfirmer(ids['cole'] ?? '', ids['lawyer'] ?? '', true));
    for (const old of ['a', 'b']) {
      await tdb.pool.query(
        `INSERT INTO terms_page_snapshots (url, http_status, text_hash, normalised_text, fetched_at)
         VALUES ($1, 200, $2, $3, now())`,
        [
          URL_,
          old.repeat(64),
          old === 'a'
            ? 'you may use the service. automated access is allowed.'
            : 'you may use the service. automated access is not allowed.',
        ],
      );
    }
  });
  afterAll(async () => {
    await tdb.drop();
  });

  it('T-953 AC 4: a changed page raises a task a confirmer or an admin can read, with both stored texts', async () => {
    const id = await openTask();
    for (const who of ['cole', 'lawyer']) {
      const tasks = await staff((tx) => tx.listTermsTasks(ids[who] ?? ''));
      const t = tasks.find((x) => x.id === id);
      expect(t).toMatchObject({
        kind: 'changed',
        url: URL_,
        entries: ['greenhouse'],
        closedAt: null,
      });
      expect(t?.oldText).toContain('automated access is allowed');
      expect(t?.newText).toContain('automated access is not allowed');
    }
  });

  it('T-953 AC 4: a support agent without the grant cannot read tasks, and the app and worker logins cannot call the function', async () => {
    expect(await sqlState(() => staff((tx) => tx.listTermsTasks(ids['agent'] ?? '')))).toBe(DENIED);
    for (const db of [app, worker]) {
      expect(
        await sqlState(() =>
          withStaffTx(db, { traceId: 'x' }, (tx) => tx.listTermsTasks(ids['cole'] ?? '')),
        ),
      ).toBe(DENIED);
    }
  });

  it('closing a task needs the grant or admin and a key, and a note of 10 to 500 characters', async () => {
    const id = await openTask('unreachable', 'c'.repeat(64), 'd'.repeat(64));
    const close = (who: string, note = NOTE, task = id) =>
      staff((tx) => tx.closeTermsTask(ids[who] ?? '', task, note));
    expect(await sqlState(() => close('agent'))).toBe(DENIED);
    expect(await sqlState(() => close('nokey'))).toBe(DENIED);
    expect(await sqlState(() => close('cole', 'short'))).toBe(BAD_NOTE);
    expect(await sqlState(() => close('cole', 'x'.repeat(501)))).toBe(BAD_NOTE);
    expect(await count('terms_review_tasks', `id = '${id}' AND closed_at IS NULL`)).toBe(1);
    expect(await sqlState(() => close('lawyer'))).toBeNull();
    expect(await sqlState(() => close('cole'))).toBe(NOT_FOUND);
  });

  it('closing a task is audited as terms.close and moves no confirmation and no register row', async () => {
    const id = await openTask('reread_due', 'e'.repeat(64), 'f'.repeat(64));
    const before = [
      await count('submission_terms_confirmations'),
      await count('terms_page_snapshots'),
    ];
    await staff((tx) => tx.closeTermsTask(ids['cole'] ?? '', id, NOTE));
    expect([
      await count('submission_terms_confirmations'),
      await count('terms_page_snapshots'),
    ]).toEqual(before);
    const audit = await tdb.pool.query<{ detail: string; staff_user_id: string }>(
      "SELECT detail, staff_user_id FROM staff_audit_events WHERE action = 'terms.close' ORDER BY created_at DESC LIMIT 1",
    );
    expect(audit.rows[0]?.staff_user_id).toBe(ids['cole']);
    expect(audit.rows[0]?.detail).toContain(`id=${id}`);
    const closed = (await staff((tx) => tx.listTermsTasks(ids['cole'] ?? ''))).find(
      (t) => t.id === id,
    );
    expect(closed).toMatchObject({ closedByEmail: 'cole@corp.test', note: NOTE });
    expect(closed?.oldText).toBeNull();
  });

  it('shows the confirmations that count now: the same rows SubmitGate reads', async () => {
    await staff((tx) =>
      tx.confirmTerms(ids['lawyer'] ?? '', {
        system: 'greenhouse',
        employer: null,
        entryHash: HASH,
        registerVersion: TERMS_REGISTER_VERSION,
        capacity: 'counsel',
        evidence: 'Read the page and agree.',
      }),
    );
    const seen = async () =>
      (await staff((tx) => tx.listEffectiveTermsConfirmations(ids['cole'] ?? ''))).map(
        (c) => c.entryHash,
      );
    const read = async () =>
      (await withGlobalReadTx(app, (tx) => listActiveTermsConfirmations(tx))).map(
        (c) => c.entryHash,
      );
    expect(await seen()).toEqual([HASH]);
    expect(await read()).toEqual([HASH]);
    // Taking the grant away ends the confirmation for both views at once.
    await staff((tx) => tx.grantTermsConfirmer(ids['cole'] ?? '', ids['lawyer'] ?? '', false));
    expect(await seen()).toEqual([]);
    expect(await read()).toEqual([]);
    expect(
      await sqlState(() => staff((tx) => tx.listEffectiveTermsConfirmations(ids['agent'] ?? ''))),
    ).toBe(DENIED);
  });
});
