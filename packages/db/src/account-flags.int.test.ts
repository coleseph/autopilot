/**
 * CO-27 (AB-06), real Postgres: a flag is invisible to every app role (including its owner), only
 * the current user can be flagged, a flagged account stops counting as established for posting
 * reports (CO-26) and for the k>=5 exemplar promotion, support clears it with a grant, a ticket and
 * a rate limit, and a cleared flag stays cleared until the signal fires again.
 */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { flagSharedMailbox } from './account-flags.js';
import type { DataAccessHandle } from './access.js';
import { createDatabase } from './client.js';
import { insertIntentVersion, listExemplarCandidates } from './intents.js';
import { withSupportTx } from './support.js';
import { reportPosting } from './posting-reports.js';
import {
  asRole,
  createTestDatabase,
  DATABASE_URL,
  sqlState,
  TEST_TERMS_FLAGS,
  loginDataAccess,
  type TestDatabase,
} from './__tests__/db.js';

import { testTraceOrigin } from '@autopilot/contracts/testing';
describe.skipIf(DATABASE_URL === undefined)('CO-27 account flags', () => {
  let tdb: TestDatabase;
  let data: DataAccessHandle;
  let dataW: DataAccessHandle;
  const users = Array.from({ length: 8 }, () => randomUUID());
  const [a, b, c, d, e, f, g, h] = users as [
    string,
    string,
    string,
    string,
    string,
    string,
    string,
    string,
  ];
  const db = () => createDatabase(tdb.pool);
  const q = async <T extends Record<string, unknown>>(text: string, values: unknown[] = []) =>
    (await tdb.pool.query<T>(text, values)).rows;
  const flag = (u: string) => data.withUserTx(u, (tx) => flagSharedMailbox(tx, u));
  const isFlagged = async (u: string) =>
    (await q<{ f: boolean }>('SELECT app_account_is_flagged($1) AS f', [u]))[0]?.f === true;

  async function job(title: string): Promise<string> {
    const rows = await q<{ id: string }>(
      'INSERT INTO jobs (title, terms_flags) VALUES ($1, $2) RETURNING id',
      [title, JSON.stringify(TEST_TERMS_FLAGS)],
    );
    return rows[0]?.id as string;
  }

  beforeAll(async () => {
    tdb = await createTestDatabase();
    data = await loginDataAccess(tdb, 'app');
    dataW = await loginDataAccess(tdb, 'worker');
    for (const [i, id] of users.entries()) {
      await tdb.pool.query('INSERT INTO users (id, workos_user_id, email) VALUES ($1, $2, $3)', [
        id,
        `wos_flag_${String(i)}`,
        `flag${String(i)}@example.test`,
      ]);
      // Established: first observation older than 14 days and at least 10 of them.
      await tdb.pool.query(
        `INSERT INTO question_observations (user_id, ats, method, created_at)
         SELECT $1, 'greenhouse', 'lexicon', now() - interval '30 days' + n * interval '1 hour'
         FROM generate_series(1, 10) n`,
        [id],
      );
    }
  });
  afterAll(async () => {
    await data.close();
    await dataW.close();
    await tdb.drop();
  });

  it('flags only the current user, idempotently', async () => {
    expect(await flag(a)).toBe(true);
    expect(await flag(a)).toBe(false);
    await asRole(tdb.pool, 'autopilot_app', b, async (cl) => {
      expect(await sqlState(cl, 'SELECT app_flag_shared_mailbox($1)', [a])).toBe('42501');
    });
    expect(await isFlagged(a)).toBe(true);
    expect(await isFlagged(b)).toBe(false);
  });

  it('no app, worker or analytics role can read or write a flag, and none can ask whether one is set', async () => {
    for (const role of ['autopilot_app', 'autopilot_worker', 'autopilot_analytics'] as const) {
      await asRole(tdb.pool, role, a, async (cl) => {
        expect(await sqlState(cl, 'SELECT * FROM account_flags'), role).toBe('42501');
        expect(await sqlState(cl, 'SELECT user_id FROM account_flags'), role).toBe('42501');
        expect(
          await sqlState(
            cl,
            "INSERT INTO account_flags (user_id, kind) VALUES ($1, 'shared_mailbox')",
            [b],
          ),
          role,
        ).toBe('42501');
        expect(await sqlState(cl, 'UPDATE account_flags SET cleared_ref = $1', ['x']), role).toBe(
          '42501',
        );
        expect(await sqlState(cl, 'SELECT app_account_is_flagged($1)', [a]), role).toBe('42501');
      });
    }
  });

  it('a flagged account does not count as established for posting reports', async () => {
    await flag(c);
    const j = await job('Flagged reporters');
    for (const u of [c, d, e])
      await data.withUserTx(u, (tx) =>
        reportPosting(tx, { userId: u, jobId: j, reason: 'scam', note: null }),
      );
    const row = (
      await q<{ report_count: number; established_count: number }>(
        'SELECT report_count, established_count FROM posting_report_flags WHERE job_id = $1',
        [j],
      )
    )[0];
    expect(row).toMatchObject({ report_count: 3, established_count: 2 });
  });

  it('a flagged account does not count toward the k>=5 promotion', async () => {
    const sys = { scope: 'intent_catalog', reason: 'policy', trace: testTraceOrigin() } as const;
    await dataW.withSystemTx(sys, (tx) =>
      insertIntentVersion(tx, {
        key: 'why_flag',
        version: 1,
        label: 'Why',
        riskClass: 'standard',
        sensitivity: 'S1',
        answerType: 'long_text',
        inheritanceRule: 'profile_overridable',
        exemplars: ['why'],
        lexicon: [{ pattern: '\\bwhy\\b', kind: 'phrase' }],
      }),
    );
    const intent = (
      await q<{ id: string }>("SELECT id FROM question_intents WHERE key = 'why_flag'")
    )[0]?.id;
    // Six established accounts answered the same text; two of them (c, f) are flagged.
    for (const u of [c, d, e, f, g, h])
      await tdb.pool.query(
        `INSERT INTO question_observations (user_id, ats, method, intent_id, normalized_text, created_at)
         VALUES ($1, 'greenhouse', 'user', $2, 'the same answer', now() - interval '20 days')`,
        [u, intent],
      );
    const ask = () =>
      dataW.withSystemTx(sys, (tx) =>
        listExemplarCandidates(tx, {
          establishedBefore: new Date(Date.now() - 14 * 86_400_000),
          minObservations: 10,
          minAccounts: 2,
          limit: 10,
        }),
      );
    const before = (await ask()).find((r) => r.normalizedText === 'the same answer');
    expect(before?.establishedAccounts).toBe(5); // c is flagged already
    await flag(f);
    const after = (await ask()).find((r) => r.normalizedText === 'the same answer');
    expect(after?.establishedAccounts).toBe(4);
  });

  describe('support clears a flag', () => {
    const staff = randomUUID();
    const grant = randomUUID();
    const clear = (user: string, grantId: string, ticket: string, who = staff) =>
      withSupportTx(db(), { staffId: who, traceId: testTraceOrigin().traceId }, (tx) =>
        tx.clearAccountFlag(user, grantId, ticket),
      );
    beforeAll(async () => {
      await q(
        "INSERT INTO staff_users (id, auth_subject, email, role) VALUES ($1, 'co27-1', 'agent@corp.test', 'support')",
        [staff],
      );
      await q(
        "INSERT INTO support_access_grants (id, user_id, scopes, expires_at) VALUES ($1, $2, '{account}', now() + interval '1 hour')",
        [grant, a],
      );
    });

    it('needs the grant of that user and a ticket reference, and changes nothing without them', async () => {
      const pgCode = (err: unknown) => (err as { cause?: { code?: string } }).cause?.code;
      await expect(clear(a, randomUUID(), 'SUP-1')).rejects.toSatisfy((e) => pgCode(e) === '42501');
      await expect(clear(b, grant, 'SUP-1')).rejects.toSatisfy((e) => pgCode(e) === '42501');
      await expect(clear(a, grant, 'not a ticket!')).rejects.toSatisfy(
        (e) => pgCode(e) === '23514',
      );
      expect(await isFlagged(a)).toBe(true);
    });

    it('clears it once, audits it, and a later sign-in does not bring it back', async () => {
      await expect(clear(a, grant, 'SUP-2')).resolves.toBe(true);
      expect(await isFlagged(a)).toBe(false);
      const audit = await q<{ actor: string; reason: string | null }>(
        "SELECT actor, reason FROM audit_events WHERE user_id = $1 AND action = 'support.flag_clear'",
        [a],
      );
      expect(audit).toEqual([{ actor: `support:${staff}`, reason: 'support_ticket' }]);
      await expect(clear(a, grant, 'SUP-3')).resolves.toBe(false);
      // Raising the signal again restores it; nothing else does.
      expect(await flag(a)).toBe(true);
      expect(await isFlagged(a)).toBe(true);
    });
  });

  it('limits one staff member to 20 clears an hour without limiting another', async () => {
    const pgCode = (err: unknown) => (err as { cause?: { code?: string } }).cause?.code;
    const busy = randomUUID();
    const other = randomUUID();
    for (const [i, id] of [busy, other].entries()) {
      await q(
        "INSERT INTO staff_users (id, auth_subject, email, role) VALUES ($1, $2, $3, 'support')",
        [id, `co27-rl-${String(i)}`, `rl${String(i)}@corp.test`],
      );
    }
    const targets: { user: string; grant: string }[] = [];
    for (let i = 0; i < 21; i++) {
      const user = randomUUID();
      const grant = randomUUID();
      await q('INSERT INTO users (id, workos_user_id, email) VALUES ($1, $2, $3)', [
        user,
        `wos_rl_${String(i)}`,
        `rl-user${String(i)}@example.test`,
      ]);
      await q(
        "INSERT INTO support_access_grants (id, user_id, scopes, expires_at) VALUES ($1, $2, '{account}', now() + interval '1 hour')",
        [grant, user],
      );
      await flag(user);
      targets.push({ user, grant });
    }
    const clearAs = (who: string, t: { user: string; grant: string }) =>
      withSupportTx(db(), { staffId: who, traceId: testTraceOrigin().traceId }, (tx) =>
        tx.clearAccountFlag(t.user, t.grant, 'SUP-RL'),
      );
    for (const t of targets.slice(0, 20)) await expect(clearAs(busy, t)).resolves.toBe(true);
    const last = targets[20] as { user: string; grant: string };
    await expect(clearAs(busy, last)).rejects.toSatisfy((e) => pgCode(e) === '42501');
    expect(await isFlagged(last.user)).toBe(true);
    await expect(clearAs(other, last)).resolves.toBe(true);
  });

  it('is removed with the account', async () => {
    await flag(h);
    await q('DELETE FROM users WHERE id = $1', [h]);
    expect(await isFlagged(h)).toBe(false);
  });
});
