/**
 * T-957 part 1: the database itself holds the rules of the one-use permit. Every refused statement
 * here is raw SQL as the API role under row security, not a call of send-permits.ts.
 */
import { randomUUID } from 'node:crypto';
import { testTraceOrigin } from '@autopilot/contracts/testing';
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  claimBundle,
  closeAttempt,
  issueAttempt,
  newAttemptToken,
  parseAttemptToken,
  type ParsedAttemptToken,
} from './auto-attempts.js';
import { type Database } from './client.js';
import { issueSendPermit, revokeSendPermits, useSendPermit } from './send-permits.js';
import { withSystemTx, withUserTx, type Tx } from './tx.js';
import {
  createTestDatabase,
  DATABASE_URL,
  loginDatabase,
  seedApplication,
  type TestDatabase,
} from './__tests__/db.js';

const HOST = 'boards.greenhouse.io';
const PAGE = { host: HOST, path: '/acme/jobs/1', env: 'prod' };

describe.skipIf(DATABASE_URL === undefined)(
  'T-957: the permit rules, for statements of the API role',
  () => {
    let tdb: TestDatabase;
    let db: Database;
    let wdb: Database;
    const [ann, ben] = [randomUUID(), randomUUID()];
    const browser = randomUUID();

    const as = <T>(fn: (tx: Tx) => Promise<T>, userId = ann) => withUserTx(db, userId, fn);
    const code = async (p: Promise<unknown>) => {
      try {
        await p;
        return 'ok';
      } catch (err) {
        const e = err as { code?: string; cause?: { code?: string } };
        return e.code ?? e.cause?.code ?? 'error';
      }
    };
    const newApplication = (userId = ann) =>
      seedApplication(tdb.pool, { userId, state: 'queued', lane: 'auto' });
    const claim = async (userId = ann, pairingId = browser, ttlSeconds?: number) => {
      const applicationId = await newApplication(userId);
      const token = newAttemptToken(userId);
      await as(
        (tx) =>
          issueAttempt(tx, {
            userId,
            applicationId,
            targetHost: HOST,
            token,
            pairingId,
            ...(ttlSeconds === undefined ? {} : { ttlSeconds }),
          }),
        userId,
      );
      const parsed = parseAttemptToken(token.token) as ParsedAttemptToken;
      return { applicationId, attemptId: token.attemptId, token: { ...parsed, pairingId } };
    };
    /** An attempt with its bundle served and a permit issued. */
    const permitted = async () => {
      const a = await claim();
      await as((tx) => claimBundle(tx, a.token));
      const p = await as((tx) => issueSendPermit(tx, a.token, { ...PAGE, checkClass: 'none' }));
      if (p === null) throw new Error('no permit');
      return { ...a, permit: p.permit, expiresAt: p.expiresAt };
    };
    beforeAll(async () => {
      tdb = await createTestDatabase();
      db = await loginDatabase(tdb, 'app');
      wdb = await loginDatabase(tdb, 'worker');
      for (const [i, id] of [ann, ben].entries())
        await tdb.pool.query('INSERT INTO users (id, workos_user_id, email) VALUES ($1, $2, $3)', [
          id,
          `w_ext_${String(i)}`,
          `ext${String(i)}@x.test`,
        ]);
    }, 60_000);
    afterAll(async () => {
      await tdb.drop();
    });
    beforeEach(async () => {
      await tdb.pool.query('DELETE FROM auto_attempts');
    });

    type Permit = Partial<
      Record<
        'attempt_id' | 'pairing_id' | 'state' | 'created_at' | 'expires_at' | 'used_at',
        string
      >
    >;
    const lit = (v: string) => `'${v}'`;
    const served = async (userId = ann) => {
      const a = await claim(userId);
      await as((tx) => claimBundle(tx, a.token), userId);
      return a;
    };
    const insert = (over: Permit, userId = ann) => {
      const row = {
        user_id: lit(userId),
        pairing_id: lit(browser),
        permit_hash: lit(randomUUID().replaceAll('-', '').repeat(2)),
        target_host: lit(HOST),
        path_prefix: lit('/acme/jobs/1'),
        env: lit('prod'),
        check_class: lit('none'),
        expires_at: "now() + interval '60 seconds'",
        ...over,
      };
      return code(
        as(
          (tx) =>
            tx.execute(
              sql.raw(
                `INSERT INTO send_permits (${Object.keys(row).join(', ')}) VALUES (${Object.values(row).join(', ')})`,
              ),
            ),
          userId,
        ),
      );
    };
    const update = (statement: string) => code(as((tx) => tx.execute(sql.raw(statement))));

    it('a permit starts unused, now, for at most 60 seconds', async () => {
      const a = await served();
      const attempt_id = lit(a.attemptId);
      expect(await insert({ attempt_id, state: lit('used'), used_at: 'now()' })).toBe('42501');
      expect(await insert({ attempt_id, state: lit('revoked') })).toBe('42501');
      for (const [created_at, expires_at] of [
        ["now() - interval '2 minutes'", "now() - interval '1 minute'"],
        ["now() - interval '30 seconds'", "now() + interval '20 seconds'"],
        ["now() + interval '1 hour'", "now() + interval '61 minutes'"],
        ['now()', 'now()'],
      ] as const)
        expect(await insert({ attempt_id, created_at, expires_at })).toBe('42501');
      expect(await insert({ attempt_id, expires_at: "now() + interval '61 seconds'" })).not.toBe(
        'ok',
      );
      expect(await insert({ attempt_id })).toBe('ok');
    });

    it('a permit is for the person’s own attempt, in that browser, with its bundle served', async () => {
      const bens = await served(ben);
      expect(await insert({ attempt_id: lit(bens.attemptId) })).toBe('42501');
      const unserved = await claim();
      expect(await insert({ attempt_id: lit(unserved.attemptId) })).toBe('42501');
      await as((tx) => claimBundle(tx, unserved.token));
      const attempt_id = lit(unserved.attemptId);
      expect(await insert({ attempt_id, pairing_id: lit(randomUUID()) })).toBe('42501');
      expect(await insert({ attempt_id })).toBe('ok');
    });

    it('a runner attempt never gets a permit', async () => {
      const applicationId = await newApplication();
      const token = newAttemptToken(ann);
      await withSystemTx(
        wdb,
        { scope: 'workflow_step', userId: ann, reason: 't', trace: testTraceOrigin() },
        (tx) => issueAttempt(tx, { userId: ann, applicationId, targetHost: HOST, token }),
      );
      await as((tx) => claimBundle(tx, parseAttemptToken(token.token) as ParsedAttemptToken));
      expect(await insert({ attempt_id: lit(token.attemptId) })).toBe('42501');
    });

    it('an attempt reaches permit_issued only with a live permit', async () => {
      const a = await served();
      expect(
        await update(
          `UPDATE auto_attempts SET state = 'permit_issued' WHERE id = '${a.attemptId}'`,
        ),
      ).toBe('23000');
    });

    it('an expired permit cannot be used', async () => {
      const a = await permitted();
      await tdb.pool.query('ALTER TABLE send_permits DISABLE TRIGGER send_permits_guard');
      await tdb.pool.query(
        "UPDATE send_permits SET created_at = now() - interval '61 seconds', expires_at = now() - interval '1 second' WHERE attempt_id = $1",
        [a.attemptId],
      );
      await tdb.pool.query('ALTER TABLE send_permits ENABLE TRIGGER send_permits_guard');
      expect(
        await update(
          `UPDATE send_permits SET state = 'used', used_at = now() WHERE attempt_id = '${a.attemptId}'`,
        ),
      ).toBe('23000');
      expect(await as((tx) => useSendPermit(tx, a.attemptId))).toBe(false);
      expect(await as((tx) => revokeSendPermits(tx, ann))).toBe(1);
    });

    it('an attempt reaches the click only after its permit was used', async () => {
      const a = await permitted();
      const click = `UPDATE auto_attempts SET state = 'submit_intent', submit_intent_at = now() WHERE id = '${a.attemptId}'`;
      expect(await update(click)).toBe('23000');
      await as((tx) => revokeSendPermits(tx, ann));
      expect(await update(click)).toBe('23000');
      await as((tx) => closeAttempt(tx, a.attemptId, { outcome: 'died' }));
      const b = await permitted();
      expect(await as((tx) => useSendPermit(tx, b.attemptId))).toBe(true);
      expect(await update(click.replace(a.attemptId, b.attemptId))).toBe('ok');
    });
  },
);
