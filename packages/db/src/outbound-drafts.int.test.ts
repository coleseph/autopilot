/**
 * T-820 on real Postgres: an agent's outbound draft keeps the text it was written with, so the text
 * a user approves is the text that is sent (T-930 AC 1). The trigger refuses every content or
 * ownership change, from creation, for the app and worker roles; inserts and deletes still work.
 */
import { randomUUID } from 'node:crypto';
import type pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { insertAgentRun, insertPendingAction, markActionApproved } from './agents.js';
import { type Database } from './client.js';
import { withUserTx } from './tx.js';
import {
  asRole,
  createTestDatabase,
  DATABASE_URL,
  loginDatabase,
  type Role,
  sqlState,
  type TestDatabase,
} from './__tests__/db.js';

const REFUSED = '42501';
const ROLES: readonly Role[] = ['autopilot_app', 'autopilot_worker'];

/** One UPDATE per locked column. Each one changes the value it sets. */
const EDITS: readonly (readonly [string, unknown[]])[] = [
  ['UPDATE outbound_drafts SET body = $2 WHERE id = $1', ['Edited after approval.']],
  ['UPDATE outbound_drafts SET subject = $2 WHERE id = $1', ['Another subject']],
  ['UPDATE outbound_drafts SET recipient_name = $2 WHERE id = $1', ['Someone Else']],
  ['UPDATE outbound_drafts SET recipient_email = $2 WHERE id = $1', ['else@x.test']],
  ['UPDATE outbound_drafts SET recipient_email = NULL WHERE id = $1', []],
  ["UPDATE outbound_drafts SET channel = 'linkedin_note' WHERE id = $1", []],
  ['UPDATE outbound_drafts SET fact_ids = $2 WHERE id = $1', [[randomUUID()]]],
  ['UPDATE outbound_drafts SET fact_ids = NULL WHERE id = $1', []],
  ['UPDATE outbound_drafts SET action_id = NULL WHERE id = $1', []],
  ["UPDATE outbound_drafts SET created_at = created_at - interval '1 day' WHERE id = $1", []],
  ['UPDATE outbound_drafts SET id = $2 WHERE id = $1', [randomUUID()]],
];

/** True when the guard is a live, row-level BEFORE UPDATE trigger on outbound_drafts. */
async function guardInstalled(client: pg.Pool | pg.PoolClient): Promise<boolean> {
  const { rows } = await client.query<{ ok: boolean }>(
    `SELECT coalesce(bool_or(
        t.tgenabled IN ('O', 'A')
        AND NOT t.tgisinternal
        AND (t.tgtype & 1) = 1      -- FOR EACH ROW
        AND (t.tgtype & 2) = 2      -- BEFORE
        AND (t.tgtype & 16) = 16    -- UPDATE
        AND p.proname = 'app_guard_outbound_draft_immutable'), false) AS ok
       FROM pg_trigger t
       JOIN pg_class c ON c.oid = t.tgrelid
       JOIN pg_namespace n ON n.oid = c.relnamespace
       JOIN pg_proc p ON p.oid = t.tgfoid
      WHERE n.nspname = 'public' AND c.relname = 'outbound_drafts'
        AND t.tgname = 'outbound_drafts_immutable'`,
  );
  return rows[0]?.ok === true;
}

describe.skipIf(DATABASE_URL === undefined)('T-820 outbound drafts are immutable', () => {
  let tdb: TestDatabase;
  let db: Database;
  const user = randomUUID();
  let actionId: string;
  let draftId: string;
  const draft = {
    channel: 'email',
    recipientName: 'Ada Recruiter',
    recipientEmail: 'ada@x.test',
    subject: 'Hello',
    body: 'The approved text.',
    factIds: [randomUUID()],
  };

  const stored = async () =>
    (
      await tdb.pool.query<Record<string, unknown>>(
        'SELECT channel, recipient_name, recipient_email, subject, body, fact_ids, action_id FROM outbound_drafts WHERE id = $1',
        [draftId],
      )
    ).rows[0];

  const everyEditRefused = async () => {
    for (const role of ROLES) {
      await asRole(tdb.pool, role, user, async (c) => {
        for (const [text, values] of EDITS) {
          const code = await sqlState(c, text, [draftId, ...values]);
          expect({ role, text, code }).toEqual({ role, text, code: REFUSED });
        }
        // Only updated_at may move: it is the timestamp trigger's column, not content.
        expect(
          await sqlState(c, 'UPDATE outbound_drafts SET updated_at = now() WHERE id = $1', [
            draftId,
          ]),
        ).toBeNull();
      });
    }
  };

  beforeAll(async () => {
    tdb = await createTestDatabase();
    db = await loginDatabase(tdb, 'app');
    await tdb.pool.query(
      "INSERT INTO users (id, workos_user_id, email) VALUES ($1, 'wos_t820', 't820@x.test')",
      [user],
    );
    actionId = await withUserTx(db, user, async (tx) => {
      const run = await insertAgentRun(tx, {
        userId: user,
        agentType: 'outreach',
        budget: {},
        startedAt: new Date(),
      });
      return insertPendingAction(tx, {
        userId: user,
        runId: run.id,
        kind: 'send_email',
        target: null,
        draft,
      });
    });
    const row = await tdb.pool.query<{ draft_id: string }>(
      'SELECT draft_id FROM agent_actions WHERE id = $1',
      [actionId],
    );
    draftId = row.rows[0]?.draft_id ?? '';
  });
  afterAll(async () => {
    await tdb.drop();
  });

  it('T-820 AC 3: a pending action is still inserted with its draft', async () => {
    expect(draftId).not.toBe('');
    expect(await stored()).toEqual({
      channel: draft.channel,
      recipient_name: draft.recipientName,
      recipient_email: draft.recipientEmail,
      subject: draft.subject,
      body: draft.body,
      fact_ids: draft.factIds,
      action_id: actionId,
    });
  });

  it('T-820 AC 1: app and worker cannot change a pending draft', async () => {
    await everyEditRefused();
  });

  it('T-820 AC 1: app and worker cannot change an approved draft, and the text is unchanged', async () => {
    const approved = await withUserTx(db, user, (tx) =>
      markActionApproved(tx, actionId, { sessionId: 'sess_t820', now: new Date() }),
    );
    expect(approved).toBe(true);
    await everyEditRefused();
    expect((await stored())?.['body']).toBe(draft.body);
  });

  it('T-820 AC 1: the guard holds past RLS too, so no role can move or edit a draft', async () => {
    // The admin connection bypasses RLS, so only the trigger can refuse these.
    const other = randomUUID();
    await tdb.pool.query(
      "INSERT INTO users (id, workos_user_id, email) VALUES ($1, 'wos_t820b', 't820b@x.test')",
      [other],
    );
    for (const [text, values] of [
      ["UPDATE outbound_drafts SET body = 'owner edit' WHERE id = $1", []],
      ['UPDATE outbound_drafts SET user_id = $2 WHERE id = $1', [other]],
    ] as const) {
      const code = await tdb.pool.query(text, [draftId, ...values]).then(
        () => null,
        (err: unknown) => (err as { code?: string }).code,
      );
      expect({ text, code }).toEqual({ text, code: REFUSED });
    }
  });

  it('T-820 AC 2: the catalog check finds the trigger, and fails when it is disabled or gone', async () => {
    expect(await guardInstalled(tdb.pool)).toBe(true);
    const c = await tdb.pool.connect();
    try {
      await c.query('BEGIN');
      await c.query('ALTER TABLE outbound_drafts DISABLE TRIGGER outbound_drafts_immutable');
      expect(await guardInstalled(c)).toBe(false);
      await c.query('ROLLBACK');
      await c.query('BEGIN');
      await c.query('DROP TRIGGER outbound_drafts_immutable ON outbound_drafts');
      await c.query(
        'CREATE TRIGGER outbound_drafts_immutable AFTER UPDATE ON outbound_drafts FOR EACH ROW EXECUTE FUNCTION app_guard_outbound_draft_immutable()',
      );
      expect(await guardInstalled(c)).toBe(false);
      await c.query('ROLLBACK');
    } finally {
      c.release();
    }
    expect(await guardInstalled(tdb.pool)).toBe(true);
  });

  it('T-820 AC 3: the retention purge still deletes an expired draft', async () => {
    const old = randomUUID();
    await tdb.pool.query(
      "INSERT INTO outbound_drafts (id, user_id, channel, body, created_at) VALUES ($1, $2, 'email', 'old', now() - interval '13 months')",
      [old, user],
    );
    const deleted = await asRole(tdb.pool, 'autopilot_worker', null, async (c) => {
      await c.query("SELECT set_config('app.system_scope', 'retention_purge', true)");
      return (await c.query('DELETE FROM outbound_drafts WHERE id = $1', [old])).rowCount;
    });
    expect(deleted).toBe(1);
  });
});
