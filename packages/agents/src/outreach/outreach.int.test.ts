/**
 * T-604 on Postgres (design section 12, tests 10 and 11, suppression half): a recipient who opts
 * out, or whom the user marks, is never approved, whether the opt-out arrives before or after the
 * draft exists; the user mark can suppress only an address that is one of the caller's own
 * contacts; the check sees every retained key version.
 */
import { randomUUID } from 'node:crypto';
import {
  contactEmailHash,
  persistCandidates,
  type ContactInput,
  type DataAccess,
} from '@autopilot/db';
import {
  createTestDatabase,
  DATABASE_URL,
  type TestDatabase,
  loginDataAccess,
} from '@autopilot/db/testing';
import { afterAll, beforeAll, describe, expect, it as vitestIt } from 'vitest';
import { runAgent, type AgentStep } from '../runner.js';
import { approveAction, createDbRunStore } from '../service.js';
import { createOutreachRecorder } from './audit.js';
import { createContactSuppression, markContactSuppressed, recordOptOut } from './suppression.js';

import { originIt } from '@autopilot/observability/testing';

const it = originIt(vitestIt);
const KEY1 = { version: 1, key: Buffer.from('a'.repeat(32)) };
const KEY2 = { version: 2, key: Buffer.from('b'.repeat(32)) };
const FACT = '00000000-0000-4000-8000-0000000000aa';
const email = (to: string) => ({
  kind: 'email',
  channel: 'mailto',
  recipientName: 'Sam',
  recipientEmail: to,
  subject: 'Backend Engineer at Acme',
  body: 'Hi Sam, a short note.',
  factIds: [FACT],
});
const draftStep = (to: string): AgentStep => ({
  name: 'draft',
  run: () => Promise.resolve({ costMicros: 0, drafts: [email(to)] }),
});
const killSwitch = { isKilled: () => Promise.resolve(false) };

function contact(addr: string, keys = KEY1): ContactInput {
  return {
    companyId: null,
    jobId: null,
    name: 'Sam Doe',
    roleTitle: 'Engineering Manager',
    email: addr,
    emailHash: contactEmailHash(keys.key, addr),
    roleBucket: 'hiring_manager',
    source: 'company_page',
    sourceUrl: 'https://acme.example/team',
  };
}

describe.skipIf(DATABASE_URL === undefined)('T-604 suppression with the approval guard', () => {
  let tdb: TestDatabase;
  let db: DataAccess;
  // Approval is the API's act (the app login); the workers cannot do it.
  let api: DataAccess;
  const a = randomUUID();
  const b = randomUUID();
  const now = new Date();
  const session = { id: 'sess-1', authTime: new Date(now.getTime() - 60_000) };

  beforeAll(async () => {
    tdb = await createTestDatabase();
    const url = new URL(DATABASE_URL ?? '');
    url.pathname = `/${tdb.name}`;
    db = await loginDataAccess(tdb, 'worker', { max: 3 });
    api = await loginDataAccess(tdb, 'app', { max: 3 });
    for (const [i, id] of [a, b].entries()) {
      await tdb.pool.query('INSERT INTO users (id, workos_user_id, email) VALUES ($1, $2, $3)', [
        id,
        `w_${String(i)}`,
        `${String(i)}@x.test`,
      ]);
    }
  });
  afterAll(async () => {
    await db.close();
    await api.close();
    await tdb.drop();
  });

  const draftFor = async (user: string, to: string): Promise<string> => {
    const out = await runAgent(
      { agentType: 'outreach', steps: [draftStep(to)] },
      { userId: user, sessionId: session.id },
      { store: createDbRunStore({ db, killSwitch, now: () => now }), killSwitch },
    );
    return out.actionIds[0] ?? '';
  };
  const apiDeps = (keys: (typeof KEY1)[]) => ({ ...deps(keys), db: api });
  const deps = (keys: (typeof KEY1)[]) => ({
    db,
    killSwitch,
    now: () => now,
    recipientSuppressed: createContactSuppression(keys),
  });

  it('an opt-out that arrives while a draft waits blocks its approval', async () => {
    const id = await draftFor(a, 'late@acme.example');
    await db.withUserTx(b, (tx) => recordOptOut(tx, [KEY1], 'Late@Acme.example', 'recipient_link'));
    expect(await approveAction(apiDeps([KEY1]), a, session, { actionId: id })).toEqual({
      ok: false,
      reason: 'suppressed',
    });
  });

  it('the opt-out is global: it blocks every user, and the same address elsewhere is unaffected', async () => {
    const forB = await draftFor(b, 'late@acme.example');
    expect(await approveAction(apiDeps([KEY1]), b, session, { actionId: forB })).toEqual({
      ok: false,
      reason: 'suppressed',
    });
    const other = await draftFor(a, 'someone-else@acme.example');
    expect(await approveAction(apiDeps([KEY1]), a, session, { actionId: other })).toEqual({
      ok: true,
    });
  });

  it('after a key rotation the old hash still suppresses', async () => {
    await db.withUserTx(a, (tx) =>
      recordOptOut(tx, [KEY1], 'rotated@acme.example', 'recipient_link'),
    );
    const id = await draftFor(a, 'rotated@acme.example');
    // New key first, old key retained: still suppressed. New key only: not (the old row cannot be re-hashed).
    expect(await approveAction(apiDeps([KEY2, KEY1]), a, session, { actionId: id })).toEqual({
      ok: false,
      reason: 'suppressed',
    });
  });

  it('the user mark suppresses only an address from the caller’s own contact', async () => {
    await db.withUserTx(a, (tx) => persistCandidates(tx, a, [contact('theirs@acme.example')]));
    const contactId = (
      await tdb.pool.query<{ id: string }>(
        "SELECT id FROM contacts WHERE email = 'theirs@acme.example'",
      )
    ).rows[0]?.id as string;
    // Another user cannot name it, and nothing is suppressed by the attempt.
    expect(await db.withUserTx(b, (tx) => markContactSuppressed(tx, [KEY1], contactId))).toBe(
      'not_found',
    );
    expect(
      await db.withUserTx(b, (tx) => createContactSuppression([KEY1])(tx, 'theirs@acme.example')),
    ).toBe(false);
    // The owner can; then it is suppressed for everyone, and the contact is flagged.
    expect(await db.withUserTx(a, (tx) => markContactSuppressed(tx, [KEY1], contactId))).toBe(
      'suppressed',
    );
    expect(
      await db.withUserTx(b, (tx) => createContactSuppression([KEY1])(tx, 'THEIRS@acme.example')),
    ).toBe(true);
    const flag = await tdb.pool.query('SELECT suppressed FROM contacts WHERE id = $1', [contactId]);
    expect(flag.rows[0]).toEqual({ suppressed: true });
  });

  it('a contact with no address cannot be marked', async () => {
    await db.withUserTx(a, (tx) =>
      persistCandidates(tx, a, [
        { ...contact('x@acme.example'), email: null, emailHash: null, name: 'No Address' },
      ]),
    );
    const id = (
      await tdb.pool.query<{ id: string }>("SELECT id FROM contacts WHERE name = 'No Address'")
    ).rows[0]?.id as string;
    expect(await db.withUserTx(a, (tx) => markContactSuppressed(tx, [KEY1], id))).toBe(
      'no_address',
    );
  });

  it('the recorder writes a contacts_found audit row for the run and nothing else', async () => {
    const runId = randomUUID();
    await createOutreachRecorder({ db })(a, runId, {
      prospects: 2,
      found: 5,
      stored: 4,
      capped: 1,
      drafted: 3,
      suppressed: 0,
      rejected: 1,
    });
    const rows = await tdb.pool.query<Record<string, string | null>>(
      "SELECT actor, target_type, target_id, reason FROM audit_events WHERE action = 'agent.outreach.contacts_found' AND user_id = $1",
      [a],
    );
    expect(rows.rows).toEqual([
      {
        actor: `agent:${runId}`,
        target_type: 'agent_run',
        target_id: runId,
        reason: 'user_request',
      },
    ]);
  });

  it('refuses to run with no key configured', () => {
    expect(() => createContactSuppression([])).toThrow();
  });
});
