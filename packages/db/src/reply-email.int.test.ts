/**
 * T-1014 part 2b, real Postgres: which reference an email field gets, what it resolves to, and that
 * an approval does not outlive a change of the address behind it.
 */
import { randomUUID } from 'node:crypto';
import { UserKey } from '@autopilot/crypto';
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { DataAccessHandle } from './access.js';
import { loadResolverInputs } from './answer-prep.js';
import { APPROVAL_INPUTS } from './approval-inputs.js';
import { decryptField, encryptField } from './codecs/encrypted.js';
import { loadRefRows } from './fill-session.js';
import {
  claimMailAddress,
  mailAddressRef,
  recordPlainAddressUsed,
  setReplyAddressChoice,
  type MailAddressRow,
} from './mail-addresses.js';
import {
  createTestDatabase,
  DATABASE_URL,
  loginDataAccess,
  TEST_TERMS_FLAGS,
  type TestDatabase,
} from './__tests__/db.js';

describe.skipIf(DATABASE_URL === undefined)('T-1014: the address on a form', () => {
  let tdb: TestDatabase;
  let app: DataAccessHandle;
  let worker: DataAccessHandle;
  const a = randomUUID();
  const b = randomUUID();
  const profile = randomUUID();
  const key = new UserKey(a, 1, Buffer.alloc(32, 7));
  const job = randomUUID();
  const neighbour = randomUUID();
  const elsewhere = randomUUID();
  let n = 0;

  const give = async (way: MailAddressRow['way'], address: string): Promise<string> => {
    const id = randomUUID();
    const hash = (n += 1).toString(16).padStart(64, '0');
    await app.withUserTx(a, async (tx) => {
      const claimed = await claimMailAddress(tx, {
        id,
        userId: a,
        way,
        domain: 'replies.example.test',
        encAddress: encryptField(key, mailAddressRef(a, id), address),
        addressHash: hash,
        mailboxHash: way === 'forwarding' ? hash : null,
      });
      expect(claimed).toBe(true);
    });
    return id;
  };
  const choose = (choice: 'application' | 'forwarding' | null) =>
    app.withUserTx(a, (tx) => setReplyAddressChoice(tx, a, choice));
  /** As the worker prepares answers: under its own login. */
  const emailRef = async (
    ats = 'greenhouse',
    profileId: string | null = profile,
    jobId: string = job,
  ) =>
    (await worker.withUserTx(a, (tx) => loadResolverInputs(tx, a, { ats, profileId, jobId }))).get(
      'email',
    )?.account?.ref;
  /** One application of the person at `jobId`, whose form carries `ref`. */
  const applied = async (jobId: string, ref: string) => {
    const id = randomUUID();
    await tdb.pool.query(
      "INSERT INTO applications (id, user_id, profile_id, job_id, state, lane, ats) VALUES ($1, $2, $3, $4, 'queued', 'auto', 'greenhouse')",
      [id, a, profile, jobId],
    );
    await tdb.pool.query(
      `INSERT INTO application_answers (user_id, application_id, field_signature, intent_key, decision, status, answer_ref)
       VALUES ($1, $2, 'gh:email', 'email', 'stored', 'ready', $3)`,
      [a, id, ref],
    );
    return id;
  };
  const sentPlain = (id: string) => app.withUserTx(a, (tx) => recordPlainAddressUsed(tx, a, id));
  const row = async (ref: string, user = a) =>
    (await app.withUserTx(user, (tx) => loadRefRows(tx, user, [ref])))[0];

  beforeAll(async () => {
    tdb = await createTestDatabase();
    app = await loginDataAccess(tdb, 'app');
    worker = await loginDataAccess(tdb, 'worker');
    for (const [id, email] of [
      [a, 'jane@example.test'],
      [b, 'other@example.test'],
    ])
      await tdb.pool.query('INSERT INTO users (id, workos_user_id, email) VALUES ($1, $2, $3)', [
        id,
        `wos-${String(id)}`,
        email,
      ]);
    await tdb.pool.query(
      "INSERT INTO question_intents (key, label, version, inheritance_rule, risk_class, sensitivity) VALUES ('email', 'Email', 1, 'account_only', 'standard', 'S2') ON CONFLICT DO NOTHING",
    );
    await tdb.pool.query("INSERT INTO profiles (id, user_id, name) VALUES ($1, $2, 'Backend')", [
      profile,
      a,
    ]);
    const boards = await tdb.pool.query<{ id: string }>(
      "INSERT INTO company_boards (ats, slug) VALUES ('greenhouse', 'acme'), ('greenhouse', 'other') RETURNING id",
    );
    for (const [id, board] of [
      [job, 0],
      [neighbour, 0],
      [elsewhere, 1],
    ] as const)
      await tdb.pool.query(
        "INSERT INTO jobs (id, title, board_id, external_id, terms_flags) VALUES ($1, 'Engineer', $2, $1::uuid::text, $3)",
        [id, boards.rows[board]?.id, JSON.stringify(TEST_TERMS_FLAGS)],
      );
  });
  afterAll(async () => {
    await app.close();
    await worker.close();
    await tdb.drop();
  });

  it('nothing chosen, or chosen without an address yet: the plain one', async () => {
    expect(await emailRef()).toBe('account:email');
    await choose('application');
    expect(await emailRef()).toBe('account:email');
  });

  it('our address: named by its row, sealed, readable by its owner only', async () => {
    const id = await give('application', 'jane.k7m2q9xa@replies.example.test');
    expect(await emailRef()).toBe(`mail_address:${id}`);
    expect(await emailRef('workday')).toBe('account:email');
    const got = await row(`mail_address:${id}`);
    expect(got).toMatchObject({ intentKey: 'email', sensitivity: 'S2', value: null });
    if (got?.enc == null) throw new Error('not sealed');
    expect(decryptField(key, got.enc.at, got.enc.ciphertext)).toBe(
      'jane.k7m2q9xa@replies.example.test',
    );
    expect(await row(`mail_address:${id}`, b)).toBeUndefined();
  });

  it('a new address changes new applications only; a closed one fills nothing', async () => {
    const old = String(await emailRef());
    const next = await give('application', 'jane.aaaaaaaa@replies.example.test');
    expect(await emailRef()).toBe(`mail_address:${next}`);
    expect(await row(old)).toBeDefined();
    await tdb.pool.query(
      `UPDATE mail_addresses SET state = 'closed', closed_at = now() WHERE id = $1`,
      [old.split(':')[1]],
    );
    expect(await row(old)).toBeUndefined();
  });

  it('the private forwarding address never goes on a form', async () => {
    const id = await give('forwarding', 'f-secret@in.replies.example.test');
    await choose('forwarding');
    expect(await emailRef()).toBe(`jobs_email:${profile}`);
    expect(await emailRef('greenhouse', null)).toBe('account:email');
    expect(await row(`mail_address:${id}`)).toBeUndefined();
  });

  it('the tag of the profile, or +jobs; a new tag voids an approval given for the old one', async () => {
    const appId = randomUUID();
    await tdb.pool.query(
      "INSERT INTO applications (id, user_id, profile_id, state, lane, ats) VALUES ($1, $2, $3, 'queued', 'one_tap', 'greenhouse')",
      [appId, a, profile],
    );
    const inputs = () =>
      app.withUserTx(a, async (tx) => {
        const res = await tx.execute<{ h: string }>(
          sql`SELECT encode(${APPROVAL_INPUTS}, 'hex') AS h FROM applications a WHERE a.id = ${appId}`,
        );
        return res.rows[0]?.h;
      });
    const ref = `jobs_email:${profile}`;
    expect((await row(ref))?.value).toBe('jane+jobs@example.test');
    expect(await row(ref, b)).toBeUndefined();
    const before = await inputs();
    await tdb.pool.query('UPDATE profiles SET contact_email_override = $2 WHERE id = $1', [
      profile,
      'jane+backend@example.test',
    ]);
    expect((await row(ref))?.value).toBe('jane+backend@example.test');
    expect(await inputs()).not.toBe(before);
  });

  it('T-1014: a changed account address voids an approval whose form carries it with a tag', async () => {
    const tagged = await applied(job, `jobs_email:${profile}`);
    const plain = await applied(neighbour, 'account:email');
    const inputs = (id: string) =>
      app.withUserTx(a, async (tx) => {
        const res = await tx.execute<{ h: string }>(
          sql`SELECT encode(${APPROVAL_INPUTS}, 'hex') AS h FROM applications a WHERE a.id = ${id}`,
        );
        return res.rows[0]?.h;
      });
    const before = [await inputs(tagged), await inputs(plain)];
    await tdb.pool.query("UPDATE users SET email = 'jane.new@example.test' WHERE id = $1", [a]);
    try {
      expect(await inputs(tagged)).not.toBe(before[0]);
      // An application without one keeps the fingerprint it was approved with.
      expect(await inputs(plain)).toBe(before[1]);
    } finally {
      await tdb.pool.query("UPDATE users SET email = 'jane@example.test' WHERE id = $1", [a]);
    }
    await tdb.pool.query('DELETE FROM applications WHERE id = ANY($1)', [[tagged, plain]]);
  });

  it('T-1014: a form that refused our address starts with the plain one next time, at that employer only', async () => {
    await choose('application');
    const ref = String(await emailRef());
    expect(ref).toMatch(/^mail_address:/);
    const first = await applied(job, ref);
    expect(await sentPlain(first)).toEqual({ way: 'application', first: true });
    const stored = await tdb.pool.query(
      'SELECT answer_ref FROM application_answers WHERE application_id = $1',
      [first],
    );
    expect(stored.rows).toEqual([{ answer_ref: 'account:email' }]);
    expect(await emailRef('greenhouse', profile, neighbour)).toBe('account:email');
    expect(await emailRef('greenhouse', profile, elsewhere)).toBe(ref);
    // A tag is another question, and an address on another domain of ours is too.
    await choose('forwarding');
    expect(await emailRef()).toBe(`jobs_email:${profile}`);
    await choose('application');
    await tdb.pool.query("UPDATE mail_address_refusals SET domain = 'old.example.test'");
    expect(await emailRef()).toBe(ref);
  });

  it('T-1014: a refusal is counted once for a board, and a plain application notes none', async () => {
    const tagged = `jobs_email:${profile}`;
    expect(await sentPlain(await applied(elsewhere, tagged))).toEqual({
      way: 'forwarding',
      first: true,
    });
    expect(await sentPlain(await applied(elsewhere, tagged))).toEqual({
      way: 'forwarding',
      first: false,
    });
    expect(await sentPlain(await applied(elsewhere, 'account:email'))).toBeNull();
    const kept = await tdb.pool.query('SELECT way, domain FROM mail_address_refusals ORDER BY way');
    expect(kept.rows).toEqual([
      { way: 'application', domain: 'old.example.test' },
      { way: 'forwarding', domain: '' },
    ]);
  });

  it('T-1014: another person cannot note a refusal for this application', async () => {
    const id = await applied(elsewhere, `jobs_email:${profile}`);
    expect(await app.withUserTx(b, (tx) => recordPlainAddressUsed(tx, b, id))).toBeNull();
  });
});
