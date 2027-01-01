/**
 * T-1014 AC 8: the role of the sorter holds exactly what sorting one message needs. An exact list, so
 * that a grant added later fails here until it stands here with its reason.
 */
import { randomUUID } from 'node:crypto';
import { testTraceOrigin } from '@autopilot/contracts/testing';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { DataAccessHandle } from './access.js';
import { readAiConsent } from './ai-consent.js';
import { loadEntitlements } from './billing.js';
import { llmActiveUsers, releaseBudget, reserveUserBudget } from './llm-budget.js';
import {
  createTestDatabase,
  DATABASE_URL,
  loginDataAccess,
  type TestDatabase,
} from './__tests__/db.js';

const TABLES: Record<string, string> = {
  // The message: its row, where it is, and what it moved (with undo).
  inbound_messages: 'INSERT,SELECT',
  // T-1017: Gmail's confirmation, sealed once into the open set-up of an address.
  mail_setups: 'SELECT',
  undo_log: 'INSERT',
  applications: 'SELECT',
  application_events: 'INSERT,SELECT',
  // T-847: an interview and what its calendar part said.
  interview_items: 'INSERT,SELECT',
  interview_invitations: 'INSERT,SELECT,UPDATE',
  // The effects of a move, the audit trail, and what the gateway reads and writes for a call.
  outbox: 'INSERT,SELECT',
  audit_events: 'INSERT',
  llm_calls: 'INSERT,SELECT',
  entitlements: 'SELECT',
};
const COLUMNS = [
  'applications UPDATE(state)',
  'companies SELECT(domain)',
  'companies SELECT(id)',
  'companies SELECT(name)',
  'companies SELECT(normalized_name)',
  'email_events SELECT(id)',
  'email_events SELECT(linked_application_id)',
  'email_events SELECT(message_key)',
  'email_events SELECT(source)',
  'email_events SELECT(user_id)',
  'email_events UPDATE(linked_application_id)',
  // T-1014 part 4: a held message that is sorted late, and the end of one (never when it was told).
  // T-1015 part 2: the 7-day readable copy (migration 0160).
  'inbound_messages UPDATE(copy_at)',
  'inbound_messages UPDATE(copy_object)',
  'inbound_messages UPDATE(email_event_id)',
  'inbound_messages UPDATE(form)',
  'inbound_messages UPDATE(forward_after)',
  'inbound_messages UPDATE(held_reason)',
  'inbound_messages UPDATE(marked_spam)',
  'inbound_messages UPDATE(sender_key)',
  'inbound_messages UPDATE(sender_verified)',
  'inbound_messages UPDATE(state)',
  'inbound_messages UPDATE(wrapped_key)',
  'interview_items UPDATE(cancelled_at)',
  'interview_items UPDATE(scheduled_at)',
  'interview_items UPDATE(status)',
  'jobs SELECT(company_id)',
  'jobs SELECT(id)',
  // T-1016: the sorter writes the text version of a message and notes where it lies.
  'mail_forwards SELECT(message_id)',
  'mail_forwards SELECT(text_key)',
  'mail_forwards SELECT(user_id)',
  'mail_forwards UPDATE(text_key)',
  'mail_setups UPDATE(code_at)',
  'mail_setups UPDATE(enc_code)',
  'mail_setups UPDATE(test_seen_at)',
  'mail_setups UPDATE(wrapped_key)',
  'user_settings SELECT(timezone)',
  'user_settings SELECT(user_id)',
  'users SELECT(ai_consent)',
  'users SELECT(ai_consent_at)',
  'users SELECT(ai_consent_version)',
  'users SELECT(id)',
];

describe.skipIf(DATABASE_URL === undefined)('the sorter’s role (T-1014)', () => {
  let tdb: TestDatabase;
  let data: DataAccessHandle;
  const [alice, bob] = [randomUUID(), randomUUID()];
  const names = async (sql: string) =>
    (await tdb.pool.query<{ n: string }>(sql)).rows.map((r) => r.n);

  beforeAll(async () => {
    tdb = await createTestDatabase();
    data = await loginDataAccess(tdb, 'mail');
    for (const id of [alice, bob])
      await tdb.pool.query('INSERT INTO users (id, workos_user_id, email) VALUES ($1, $2, $3)', [
        id,
        `w_${id}`,
        `${id}@example.test`,
      ]);
  });
  afterAll(async () => {
    await data.close();
    await tdb.drop();
  });

  it('T-1014 AC 8: holds these tables and columns and no other', async () => {
    const { rows } = await tdb.pool.query<{ t: string; p: string }>(
      `SELECT c.relname AS t, string_agg(v.verb, ',' ORDER BY v.verb) AS p
         FROM pg_class c JOIN pg_namespace s ON s.oid = c.relnamespace AND s.nspname = 'public'
         CROSS JOIN (VALUES ('SELECT'),('INSERT'),('UPDATE'),('DELETE'),('TRUNCATE'),('REFERENCES'),('TRIGGER')) v(verb)
        WHERE c.relkind IN ('r','p','v','m','f') AND has_table_privilege('autopilot_mail', c.oid, v.verb)
        GROUP BY c.relname`,
    );
    expect(Object.fromEntries(rows.map((r) => [r.t, r.p]))).toEqual({
      ...TABLES,
      email_events: 'INSERT',
    });
    expect(
      await names(
        `SELECT c.relname || ' ' || v.verb || '(' || a.attname || ')' AS n
           FROM pg_class c JOIN pg_namespace s ON s.oid = c.relnamespace AND s.nspname = 'public'
           JOIN pg_attribute a ON a.attrelid = c.oid AND a.attnum > 0 AND NOT a.attisdropped
           CROSS JOIN (VALUES ('SELECT'),('INSERT'),('UPDATE')) v(verb)
          WHERE c.relkind IN ('r','p') AND NOT has_table_privilege('autopilot_mail', c.oid, v.verb)
            AND has_column_privilege('autopilot_mail', c.oid, a.attnum, v.verb) ORDER BY 1`,
      ),
    ).toEqual(COLUMNS);
  });

  it('T-1014 AC 8: may run these definers and no other, and only it may ask whose address one is', async () => {
    expect(
      await names(
        `SELECT p.proname AS n FROM pg_proc p JOIN pg_namespace s ON s.oid = p.pronamespace
          WHERE s.nspname = 'public' AND p.prosecdef
            AND has_function_privilege('autopilot_mail', p.oid, 'EXECUTE') ORDER BY 1`,
      ),
    ).toEqual([
      'app_mail_copies_due',
      'app_mail_forward_seen',
      'app_mail_objects',
      'app_mail_recipient',
      'app_mail_text_due',
      'llm_active_users',
      'llm_budget_release',
      'llm_budget_reserve_v2',
      'llm_budget_settle',
    ]);
    expect(
      await names(
        `SELECT DISTINCT r.rolname AS n FROM pg_roles r, pg_proc p
          WHERE p.proname IN ('app_mail_recipient', 'app_mail_objects', 'app_mail_copies_due') AND NOT r.rolsuper AND r.rolname LIKE 'autopilot\\_%'
            AND has_function_privilege(r.oid, p.oid, 'EXECUTE') ORDER BY 1`,
      ),
      // T-1016: the forwarder may ask which rows still owe an object (app_mail_objects) before it deletes one.
    ).toEqual([
      'autopilot_forward',
      'autopilot_forward_login',
      'autopilot_mail',
      'autopilot_mail_login',
      'autopilot_migrator',
    ]);
  });

  it('T-1014 AC 8: every policy that lets it in names the person, and none a schedule or a queue', async () => {
    const { rows } = await tdb.pool.query<{ p: string; q: string }>(
      `SELECT tablename || '.' || policyname AS p, coalesce(qual, with_check) AS q FROM pg_policies
        WHERE 'autopilot_mail' = ANY(roles) OR 'public' = ANY(roles)`,
    );
    const others = rows.filter((r) => !/^\(\(?(user_id|id) = app_current_user_id\(\)\)/u.test(r.q));
    expect(others.map((r) => r.p)).toEqual(['audit_events.audit_events_system_insert_mail']);
  });

  it('T-1014: what the gateway asks before a model call works as this role, for one person only', async () => {
    const got = await data.withUserTx(alice, async (tx) => ({
      plan: (await loadEntitlements(tx, alice)).planKey,
      consent: (await readAiConsent(tx, alice)).answer,
      held: await reserveUserBudget(tx, {
        route: 'classifyEmail',
        worstMicros: 1000,
        userLimitMicros: 1e6,
        routeLimitMicros: 1e7,
        shareOptions: { share: 'people', potLimitMicros: 1e7 },
      }),
      people: await llmActiveUsers(tx),
    }));
    expect(got).toMatchObject({ plan: 'free', consent: null, held: { ok: true }, people: 0 });
    const { held } = got;
    if (held.ok)
      await data.withUserTx(alice, (tx) =>
        releaseBudget(tx, { reservationId: held.reservationId, shared: false }),
      );
  });

  it('T-1014: may use its two scopes and no other', async () => {
    const as = (scope: 'gmail_scheduler' | 'job_mail_lookup') =>
      data.withSystemTx({ scope, reason: 'test', trace: testTraceOrigin() }, () =>
        Promise.resolve('in'),
      );
    expect(await as('job_mail_lookup')).toBe('in');
    await expect(as('gmail_scheduler')).rejects.toThrow(/not allowed/u);
  });
});
