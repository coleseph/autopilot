/**
 * T-957 part 1 against real Postgres: the extension as a second channel of the attempt, the one-use
 * permit, the claim answer, the listing of silent attempts, and the T-959 definers reading the
 * attempt's own channel.
 */
import { randomUUID } from 'node:crypto';
import { testTraceOrigin } from '@autopilot/contracts/testing';
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  activeAttemptOf,
  AttemptActiveError,
  AttemptApplicationError,
  beginSubmitIntent,
  claimBundle,
  closeAttempt,
  issueAttempt,
  newAttemptToken,
  parseAttemptToken,
  peekAttempt,
  settleWithToken,
  type ParsedAttemptToken,
} from './auto-attempts.js';
import { type Database } from './client.js';
import {
  anySendRouteOpen,
  extensionMayClaim,
  extensionSeenAt,
  listSilentExtensionAttempts,
} from './extension-route.js';
import {
  checkSendPermit,
  issueSendPermit,
  revokeSendPermits,
  underPath,
  useSendPermit,
} from './send-permits.js';
import { withSystemTx, withUserTx, type Tx } from './tx.js';
import {
  createTestDatabase,
  DATABASE_URL,
  loginDatabase,
  seedApplication,
  type TestDatabase,
} from './__tests__/db.js';
import { setRouteAudience } from './__tests__/extension-seed.js';

const HOST = 'boards.greenhouse.io';
const PAGE = { host: HOST, path: '/acme/jobs/1', env: 'prod' };

describe('underPath', () => {
  it.each([
    ['/acme/jobs/1', true],
    ['/acme/jobs/1/', true],
    ['/acme/jobs/1/apply', true],
    ['/acme/jobs/12', false],
    ['/acme/jobs', false],
    ['/', false],
  ])('%s under /acme/jobs/1: %s', (path, yes) => {
    expect(underPath(path, '/acme/jobs/1')).toBe(yes);
  });
  it('a bound path with a closing slash means the same', () => {
    expect(underPath('/acme/1', '/acme/1/')).toBe(true);
    expect(underPath('/acme/1/x', '/acme/1/')).toBe(true);
    expect(underPath('/acme/12', '/acme/1/')).toBe(false);
  });
});

describe.skipIf(DATABASE_URL === undefined)('T-957 extension sends', () => {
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
  const pair = (userId: string, over = '') =>
    tdb.pool.query(
      `INSERT INTO extension_pairings (user_id, token_hash, pairing_id, audience, expires_at ${over === '' ? '' : ', revoked_at'})
       VALUES ($1, $2, gen_random_uuid(), 'extension', now() + interval '1 day' ${over})`,
      [userId, `${randomUUID()}${randomUUID()}`.replaceAll('-', '')],
    );
  const openRoute = (
    route: 'runner' | 'extension',
    audience: 'everyone' | 'nobody',
    passive = false,
  ) => setRouteAudience(tdb.pool, route, audience, passive);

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
    await tdb.pool.query('DELETE FROM extension_pairings');
    await openRoute('extension', 'nobody');
    await openRoute('runner', 'nobody');
  });

  describe('the channel', () => {
    it('one active attempt per application on either channel, one per person for the browser', async () => {
      const a = await claim();
      const runner = issueAttempt;
      await expect(
        withSystemTx(
          wdb,
          { scope: 'workflow_step', userId: ann, reason: 't', trace: testTraceOrigin() },
          (tx) =>
            runner(tx, {
              userId: ann,
              applicationId: a.applicationId,
              targetHost: HOST,
              token: newAttemptToken(ann),
            }),
        ),
      ).rejects.toThrow(AttemptActiveError);
      await expect(claim()).rejects.toThrow(AttemptActiveError);
      await claim(ben);
      expect(await as((tx) => activeAttemptOf(tx, a.applicationId))).toMatchObject({
        channel: 'extension',
        state: 'issued',
      });
      expect(await as((tx) => closeAttempt(tx, a.attemptId, { outcome: 'died' }))).toBe('expired');
      await claim();
    });

    it('the API can claim only an extension attempt, and only for its own application', async () => {
      const applicationId = await newApplication();
      const input = { userId: ann, targetHost: HOST, token: newAttemptToken(ann) };
      expect(await code(as((tx) => issueAttempt(tx, { ...input, applicationId })))).toBe('42501');
      const other = await newApplication(ben);
      await expect(
        as((tx) => issueAttempt(tx, { ...input, applicationId: other, pairingId: browser })),
      ).rejects.toThrow(AttemptApplicationError);
    });

    it('neither credential opens the attempt of the other channel or another browser', async () => {
      const a = await claim();
      const { userId, attemptId, hash } = a.token;
      const asRunner = { userId, attemptId, hash };
      expect(await as((tx) => claimBundle(tx, asRunner))).toBeNull();
      expect(await as((tx) => claimBundle(tx, { ...a.token, pairingId: randomUUID() }))).toBeNull();
      expect(await as((tx) => claimBundle(tx, a.token))).toMatchObject({ attemptId: a.attemptId });
      expect(await as((tx) => peekAttempt(tx, asRunner, 'bundle_served'))).toBeNull();
      expect(await as((tx) => settleWithToken(tx, asRunner, {}))).toBeNull();
    });

    it('the browser reaches the click only through a permit; channel and browser never change', async () => {
      const a = await claim();
      await as((tx) => claimBundle(tx, a.token));
      expect(await as((tx) => beginSubmitIntent(tx, a.token))).toBeNull();
      const raw = (set: string) =>
        code(tdb.pool.query(`UPDATE auto_attempts SET ${set} WHERE id = $1`, [a.attemptId]));
      expect(await raw("state = 'submit_intent', submit_intent_at = now()")).toBe('23000');
      expect(await raw("channel = 'runner', pairing_id = NULL")).toBe('23000');
      expect(await raw('pairing_id = gen_random_uuid()')).toBe('23000');
      const p = await as((tx) => issueSendPermit(tx, a.token, { ...PAGE, checkClass: 'none' }));
      expect(p).not.toBeNull();
      expect(await code(as((tx) => beginSubmitIntent(tx, a.token)))).toBe('23000');
      expect(await as((tx) => useSendPermit(tx, a.attemptId))).toBe(true);
      expect(await as((tx) => beginSubmitIntent(tx, a.token))).toMatchObject({
        attemptId: a.attemptId,
      });
    });
  });

  describe('the permit (T-957 AC 3)', () => {
    const check = (a: Awaited<ReturnType<typeof permitted>>, over: Partial<typeof PAGE> = {}) =>
      as((tx) => checkSendPermit(tx, a.token, a.permit, { ...PAGE, ...over }));

    it('is good once, on its page, for 60 seconds, and only its hash is stored', async () => {
      const a = await permitted();
      const left = a.expiresAt.getTime() - Date.now();
      expect(left).toBeGreaterThan(50_000);
      expect(left).toBeLessThanOrEqual(61_000);
      const rows = await tdb.pool.query('SELECT to_jsonb(p) AS j FROM send_permits p');
      expect(JSON.stringify(rows.rows)).not.toContain(a.permit);
      expect(await check(a)).toBeNull();
      expect(await as((tx) => useSendPermit(tx, a.attemptId))).toBe(true);
      expect(await check(a)).toBe('permit_used');
      expect(await as((tx) => useSendPermit(tx, a.attemptId))).toBe(false);
    });

    it('names what is wrong: page, environment, browser, attempt, unknown, expired, revoked', async () => {
      const a = await permitted();
      expect(await check(a, { host: 'jobs.lever.co' })).toBe('permit_other_page');
      expect(await check(a, { path: '/acme/jobs/12' })).toBe('permit_other_page');
      expect(await check(a, { env: 'staging' })).toBe('permit_other_env');
      expect(await check({ ...a, permit: 'x'.repeat(43) })).toBe('permit_unknown');
      expect(await check({ ...a, token: { ...a.token, pairingId: randomUUID() } })).toBe(
        'permit_other_browser',
      );
      expect(await check({ ...a, token: { ...a.token, attemptId: randomUUID() } })).toBe(
        'permit_other_attempt',
      );
      expect(await as((tx) => revokeSendPermits(tx, ann))).toBe(1);
      expect(await check(a)).toBe('permit_revoked');
      // An old row cannot be made young again: time is set on a fresh one, straight in the table.
      await as((tx) => closeAttempt(tx, a.attemptId, { outcome: 'died' }));
      const b = await permitted();
      await tdb.pool.query('ALTER TABLE send_permits DISABLE TRIGGER send_permits_guard');
      await tdb.pool.query(
        "UPDATE send_permits SET created_at = now() - interval '61 seconds', expires_at = now() - interval '1 second' WHERE attempt_id = $1",
        [b.attemptId],
      );
      await tdb.pool.query('ALTER TABLE send_permits ENABLE TRIGGER send_permits_guard');
      expect(await check(b)).toBe('permit_expired');
    });

    it('another person sees no permit, and a second permit for the attempt is refused', async () => {
      const a = await permitted();
      const theirs = { ...a.token, userId: ben };
      expect(await as((tx) => checkSendPermit(tx, theirs, a.permit, PAGE), ben)).toBe(
        'permit_unknown',
      );
      expect(await as((tx) => revokeSendPermits(tx, ann), ben)).toBe(0);
      expect(
        await as((tx) => issueSendPermit(tx, a.token, { ...PAGE, checkClass: 'none' })),
      ).toBeNull();
    });

    it('is revoked by hiring system or by attempt, and a final permit stays final', async () => {
      const a = await permitted();
      expect(await as((tx) => revokeSendPermits(tx, ann, { ats: 'lever' }))).toBe(0);
      expect(await as((tx) => revokeSendPermits(tx, ann, { attemptId: randomUUID() }))).toBe(0);
      expect(await as((tx) => revokeSendPermits(tx, ann, { ats: 'greenhouse' }))).toBe(1);
      for (const set of ["state = 'issued'", "state = 'used', used_at = now()"])
        expect(
          await code(
            tdb.pool.query(`UPDATE send_permits SET ${set} WHERE attempt_id = $1`, [a.attemptId]),
          ),
        ).toBe('23000');
    });

    it('cannot be made to last longer or to name another page', async () => {
      const a = await permitted();
      const raw = (set: string) =>
        code(tdb.pool.query(`UPDATE send_permits SET ${set} WHERE attempt_id = $1`, [a.attemptId]));
      expect(await raw("expires_at = now() + interval '30 seconds'")).toBe('23000');
      expect(await raw("target_host = 'jobs.lever.co'")).toBe('23000');
      expect(await raw("path_prefix = '/'")).toBe('23000');
    });
  });

  describe('the database itself holds the permit rules, for statements of the API role', () => {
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
  });

  describe('may the browser take it', () => {
    const ask = (applicationId: string, userId = ann) =>
      as((tx) => extensionMayClaim(tx, { userId, applicationId }), userId);

    it('answers a reason until the switch is open and a browser is paired', async () => {
      const id = await newApplication();
      expect(await ask(id)).toEqual({ allowed: false, reason: 'route_closed' });
      expect(await ask(id, ben)).toEqual({ allowed: false, reason: 'not_available' });
      // The runner's switch says nothing about the browser's.
      await openRoute('runner', 'everyone');
      expect(await ask(id)).toEqual({ allowed: false, reason: 'route_closed' });
      await openRoute('extension', 'everyone', true);
      expect(await ask(id)).toEqual({ allowed: false, reason: 'no_browser' });
      await pair(ann, ', now()'); // revoked
      expect(await ask(id)).toEqual({ allowed: false, reason: 'no_browser' });
      await pair(ann);
      expect(await ask(id)).toEqual({ allowed: true, ats: 'greenhouse', passiveChecks: true });
      const seen = await as((tx) => extensionSeenAt(tx, ann));
      expect(Math.abs(Date.now() - (seen?.getTime() ?? 0))).toBeLessThan(60_000);
      expect(await as((tx) => extensionSeenAt(tx, ann), ben)).toBeNull();
    });

    it('some route is open: the runner’s, or the browser’s when one is paired', async () => {
      const any = (ats = 'greenhouse') => as((tx) => anySendRouteOpen(tx, ann, ats));
      expect(await any()).toBe(false);
      await openRoute('extension', 'everyone');
      expect(await any()).toBe(false);
      await pair(ann);
      expect(await any()).toBe(true);
      expect(await any('lever')).toBe(false);
      expect(await any('workday')).toBe(false);
      await openRoute('extension', 'nobody');
      await openRoute('runner', 'everyone');
      expect(await any()).toBe(true);
    });
  });

  describe('silent attempts (T-957 AC 5)', () => {
    const list = (scope: 'extension_sends' | 'send_health' = 'extension_sends') =>
      withSystemTx(wdb, { scope, reason: 't', trace: testTraceOrigin() }, (tx) =>
        listSilentExtensionAttempts(tx, { ageMinutes: 0, limit: 10 }),
      );

    it('lists a click without a report after 15 minutes, never a younger one or a runner’s', async () => {
      const a = await permitted();
      await as((tx) => useSendPermit(tx, a.attemptId));
      await as((tx) => beginSubmitIntent(tx, a.token));
      expect(await list()).toEqual([]);
      await tdb.pool.query('ALTER TABLE auto_attempts DISABLE TRIGGER auto_attempts_guard');
      await tdb.pool.query(
        "UPDATE auto_attempts SET submit_intent_at = now() - interval '16 minutes'",
      );
      await tdb.pool.query('ALTER TABLE auto_attempts ENABLE TRIGGER auto_attempts_guard');
      expect(await list()).toEqual([{ userId: ann, attemptId: a.attemptId }]);
      expect(await code(list('send_health'))).toBe('42501');
      await as((tx) => settleWithToken(tx, a.token, { outcome: 'unknown' }));
      expect(await list()).toEqual([]);
    });

    it('lists an attempt that ran out before its click', async () => {
      const a = await claim(ann, browser, 1);
      expect(await list()).toEqual([]);
      await new Promise((r) => setTimeout(r, 1_100));
      expect(await list()).toEqual([{ userId: ann, attemptId: a.attemptId }]);
    });
  });
});
