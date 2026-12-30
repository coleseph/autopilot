/** T-103 integration tests for the refresh-token repository (real Postgres). */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  createPairing,
  findRefreshDeviceKey,
  findRefreshRef,
  keyedHash,
  listDevices,
  readAccountStatus,
  REFRESH_GRACE_MS,
  revokePairing,
  rotateRefreshToken,
} from './auth-repo.js';
import { type Database } from './client.js';
import { findUserIdByWorkosId } from './auth-repo.js';
import { withSystemTx, withUserTx } from './tx.js';
import {
  asRole,
  createTestDatabase,
  DATABASE_URL,
  type TestDatabase,
  loginDatabase,
} from './__tests__/db.js';

import { testTraceOrigin } from '@autopilot/contracts/testing';
const DAY = 86_400_000;
const h = (s: string) => keyedHash('test-pepper-0123456789abcdef', s);

describe.skipIf(DATABASE_URL === undefined)('T-103 extension pairings repository', () => {
  let tdb: TestDatabase;
  let db: Database;
  // System scopes run on the worker login: the app login cannot SET ROLE autopilot_worker.
  let wdb: Database;
  const a = randomUUID();
  const b = randomUUID();
  // created_at defaults to the database clock, so the test clock starts at real time.
  const t0 = new Date();
  const at = (ms: number) => new Date(t0.getTime() + ms);
  const lim = { idleMs: 7 * DAY, absoluteMs: 30 * DAY };

  beforeAll(async () => {
    tdb = await createTestDatabase();
    db = await loginDatabase(tdb, 'app');
    wdb = await loginDatabase(tdb, 'worker');
    for (const [id, n] of [
      [a, 'a'],
      [b, 'b'],
    ] as const) {
      await tdb.pool.query('INSERT INTO users (id, workos_user_id, email) VALUES ($1, $2, $3)', [
        id,
        `w_${n}`,
        `${n}@x.test`,
      ]);
    }
  });
  afterAll(async () => {
    await tdb.drop();
  });

  const pair = (user: string, tag: string) =>
    withUserTx(db, user, (tx) =>
      createPairing(tx, {
        userId: user,
        deviceLabel: 'Chrome on Linux',
        tokenHash: h(tag),
        now: t0,
        absoluteMs: lim.absoluteMs,
      }),
    );
  const pairFrom = (user: string, tag: string, installationId: string) =>
    withUserTx(db, user, (tx) =>
      createPairing(tx, {
        userId: user,
        deviceLabel: 'Chrome on Linux',
        installationId,
        tokenHash: h(tag),
        now: t0,
        absoluteMs: lim.absoluteMs,
      }),
    );
  const rotate = (user: string, from: string, to: string, now: Date) =>
    withUserTx(db, user, (tx) =>
      rotateRefreshToken(tx, { presentedHash: h(from), nextHash: h(to), now, ...lim }),
    );

  it("T-726: a pairing from the same install replaces the user's older one, never another user's", async () => {
    const install = randomUUID();
    const first = await pairFrom(a, 'i1', install);
    expect(first.replaced).toEqual([]);
    const theirs = await pairFrom(b, 'i2', install);
    expect(theirs.replaced).toEqual([]);
    expect((await rotate(a, 'i1', 'i1b', at(1000))).kind).toBe('ok');
    const second = await pairFrom(a, 'i3', install);
    expect(second.replaced).toEqual([first.pairingId]);
    // The old family is dead, including the rotated successor; the other user's pairing lives.
    expect((await rotate(a, 'i1b', 'i1c', at(2000))).kind).toBe('invalid');
    expect((await rotate(b, 'i2', 'i2b', at(2000))).kind).toBe('ok');
    expect((await rotate(a, 'i3', 'i3b', at(2000))).kind).toBe('ok');
    // Leave no live pairings behind for the tests that list devices.
    await withUserTx(db, b, (tx) => revokePairing(tx, b, theirs.pairingId, at(3000)));
    await withUserTx(db, a, (tx) => revokePairing(tx, a, second.pairingId, at(3000)));
  });

  it('T-890: names a refresh token’s pairing without touching it, for its own user and audience only', async () => {
    const ids = { pairingId: randomUUID(), familyId: randomUUID() };
    const made = await withUserTx(db, a, (tx) =>
      createPairing(tx, {
        userId: a,
        deviceLabel: 'Chrome on Linux',
        tokenHash: h('ref1'),
        now: t0,
        absoluteMs: lim.absoluteMs,
        ids,
      }),
    );
    expect(made).toMatchObject(ids);
    const ref = (user: string, tag: string, audience: 'extension' | 'mobile') =>
      withUserTx(db, user, (tx) => findRefreshRef(tx, h(tag), audience));
    expect(await ref(a, 'ref1', 'extension')).toEqual(ids);
    expect(await ref(a, 'ref1', 'mobile')).toBeNull();
    expect(await ref(b, 'ref1', 'extension')).toBeNull();
    expect(await ref(a, 'never', 'extension')).toBeNull();
    // Reading it was no use of the token: it still rotates, and the ids stay the same.
    expect(await rotate(a, 'ref1', 'ref2', at(REFRESH_GRACE_MS + 1000))).toMatchObject({
      kind: 'ok',
      ...ids,
    });
    expect(await ref(a, 'ref2', 'extension')).toEqual(ids);
    await withUserTx(db, a, (tx) =>
      revokePairing(tx, a, ids.pairingId, at(REFRESH_GRACE_MS + 2000)),
    );
  });

  it('rotates once, then a late replay revokes the whole family', async () => {
    const ref = await pair(a, 'a1');
    expect((await rotate(a, 'a1', 'a2', at(1000))).kind).toBe('ok');
    const reuse = await rotate(a, 'a1', 'a3', at(REFRESH_GRACE_MS + 5000));
    expect(reuse).toMatchObject({ kind: 'reuse', pairingId: ref.pairingId });
    expect((await rotate(a, 'a2', 'a4', at(REFRESH_GRACE_MS + 6000))).kind).toBe('invalid');
  });

  it('a replay inside the grace window issues a sibling and keeps the family alive', async () => {
    await pair(a, 'g1');
    expect((await rotate(a, 'g1', 'g2', at(1000))).kind).toBe('ok');
    expect((await rotate(a, 'g1', 'g3', at(2000))).kind).toBe('ok');
    expect((await rotate(a, 'g3', 'g4', at(3000))).kind).toBe('ok');
  });

  it('unknown tokens and expired ones are invalid', async () => {
    expect((await rotate(a, 'nope', 'x', at(0))).kind).toBe('invalid');
    await pair(a, 'e1');
    expect((await rotate(a, 'e1', 'e2', at(8 * DAY))).kind).toBe('invalid');
  });

  it('a pairings floor kills a family created before it, not one created after (CO-8)', async () => {
    await pair(a, 'f1');
    const rotateWith = (from: string, to: string, notBefore: Date) =>
      withUserTx(db, a, (tx) =>
        rotateRefreshToken(tx, {
          presentedHash: h(from),
          nextHash: h(to),
          now: at(1000),
          notBefore,
          ...lim,
        }),
      );
    // Floor an hour back: the pairing is newer, so it keeps working.
    expect((await rotateWith('f1', 'f2', new Date(Date.now() - 3_600_000))).kind).toBe('ok');
    // Floor a minute ahead: the family started earlier, so its refresh is refused.
    expect((await rotateWith('f2', 'f3', new Date(Date.now() + 60_000))).kind).toBe('invalid');
  });

  it('lists and revokes only the caller’s devices; RLS hides other users', async () => {
    const ref = await pair(b, 'b1');
    const mine = await withUserTx(db, b, (tx) => listDevices(tx, at(1000)));
    expect(mine.map((d) => [d.pairingId, d.audience])).toEqual([[ref.pairingId, 'extension']]);
    expect(await withUserTx(db, a, (tx) => revokePairing(tx, a, ref.pairingId, at(2000)))).toBe(
      null,
    );
    expect(await withUserTx(db, b, (tx) => revokePairing(tx, b, ref.pairingId, at(2000)))).toBe(
      'extension',
    );
    expect(await withUserTx(db, b, (tx) => listDevices(tx, at(3000)))).toEqual([]);
    expect((await rotate(b, 'b1', 'b2', at(4000))).kind).toBe('invalid');
  });

  describe('T-901 mobile pairings', () => {
    const jwk = { kty: 'EC', crv: 'P-256', x: 'x-coordinate', y: 'y-coordinate' } as const;
    const deviceKey = { jwk, thumbprint: 'thumb-1' };
    const pairMobile = (user: string, tag: string, installationId?: string) =>
      withUserTx(db, user, (tx) =>
        createPairing(tx, {
          userId: user,
          audience: 'mobile',
          deviceKey,
          deviceLabel: 'iPhone',
          ...(installationId ? { installationId } : {}),
          tokenHash: h(tag),
          now: t0,
          absoluteMs: lim.absoluteMs,
        }),
      );
    const rotateAs = (audience: 'extension' | 'mobile', from: string, to: string, now: Date) =>
      withUserTx(db, a, (tx) =>
        rotateRefreshToken(tx, { audience, presentedHash: h(from), nextHash: h(to), now, ...lim }),
      );
    const keyOf = (tag: string, audience: 'extension' | 'mobile') =>
      withUserTx(db, a, (tx) => findRefreshDeviceKey(tx, h(tag), audience));

    it('stores the device key, carries it to every rotated row, and finds it without writing', async () => {
      const ref = await pairMobile(a, 'm1');
      expect(await keyOf('m1', 'mobile')).toEqual({ pairingId: ref.pairingId, ...deviceKey });
      expect((await rotateAs('mobile', 'm1', 'm2', at(1000))).kind).toBe('ok');
      expect(await keyOf('m2', 'mobile')).toEqual({ pairingId: ref.pairingId, ...deviceKey });
      // A used row still answers: rotation, after the proof, decides that it is reuse.
      expect(await keyOf('m1', 'mobile')).toEqual({ pairingId: ref.pairingId, ...deviceKey });
      await withUserTx(db, a, (tx) => revokePairing(tx, a, ref.pairingId, at(2000)));
    });

    const late = { windowMs: DAY, maxPerWindow: 3 };
    const retryAs = (from: string, to: string, now: Date, d: Database = db) =>
      withUserTx(d, a, (tx) =>
        rotateRefreshToken(tx, {
          audience: 'mobile',
          presentedHash: h(from),
          nextHash: h(to),
          now,
          ...lim,
          lateRetry: late,
        }),
      );

    it('T-910: a late retry with no successor used revokes the lost successor and issues a fresh one', async () => {
      await pairMobile(a, 'lr1');
      expect((await retryAs('lr1', 'lr2', at(1000))).kind).toBe('ok');
      const again = await retryAs('lr1', 'lr3', at(61_000));
      expect(again).toMatchObject({ kind: 'ok', lateRetryGapMs: 60_000 });
      // The lost successor was revoked: presenting it now means a second holder.
      expect((await retryAs('lr2', 'lr4', at(62_000))).kind).toBe('reuse');
      expect((await retryAs('lr3', 'lr5', at(63_000))).kind).toBe('invalid');
    });

    it('T-910: once a successor was used, a repeat of the old token is a reuse', async () => {
      await pairMobile(a, 'lu1');
      expect((await retryAs('lu1', 'lu2', at(1000))).kind).toBe('ok');
      expect((await retryAs('lu2', 'lu3', at(2000))).kind).toBe('ok');
      expect((await retryAs('lu1', 'lu4', at(60_000))).kind).toBe('reuse');
      expect((await retryAs('lu3', 'lu5', at(61_000))).kind).toBe('invalid');
    });

    it('T-910: at most three late retries per family per window, and none past the window', async () => {
      await pairMobile(a, 'lc1');
      await retryAs('lc1', 'lc2', at(1000));
      for (const [i, next] of ['lc3', 'lc4', 'lc5'].entries())
        expect((await retryAs('lc1', next, at(60_000 * (i + 1)))).kind).toBe('ok');
      expect((await retryAs('lc1', 'lc6', at(300_000))).kind).toBe('reuse');
      await pairMobile(a, 'lw1');
      await retryAs('lw1', 'lw2', at(1000));
      expect((await retryAs('lw1', 'lw3', at(DAY + 2000))).kind).toBe('reuse');
    });

    it('T-910: without the late-retry policy (the extension), a repeat after the grace is a reuse', async () => {
      await pairMobile(a, 'le1');
      expect((await rotateAs('mobile', 'le1', 'le2', at(1000))).kind).toBe('ok');
      expect((await rotateAs('mobile', 'le1', 'le3', at(60_000))).kind).toBe('reuse');
    });

    it('T-910: a successor used while a late retry runs ends as a reuse, never two live tokens', async () => {
      // Run the race both ways round; each must end with the whole family revoked.
      for (const order of ['use-first', 'retry-first'] as const) {
        const p = `race-${order}`;
        await pairMobile(a, `${p}-0`);
        await retryAs(`${p}-0`, `${p}-1`, at(1000));
        const db2 = await loginDatabase(tdb, 'app');
        const use = () => retryAs(`${p}-1`, `${p}-u`, at(60_000), db2);
        const retry = () => retryAs(`${p}-0`, `${p}-r`, at(60_000));
        // Start both at once; the family lock serialises them in some order.
        const [first, second] =
          order === 'use-first'
            ? await Promise.all([use(), retry()])
            : await Promise.all([retry(), use()]);
        const kinds = [first.kind, second.kind].sort();
        expect(kinds).toEqual(['ok', 'reuse']);
        // Whatever won, nothing of this family can refresh any more.
        for (const tag of [`${p}-u`, `${p}-r`])
          expect((await retryAs(tag, `${tag}-next`, at(61_000))).kind).not.toBe('ok');
      }
    });

    it('lists a phone as a mobile device, and revoking it reports the mobile audience', async () => {
      const ref = await pairMobile(a, 'l1');
      const listed = await withUserTx(db, a, (tx) => listDevices(tx, at(1000)));
      expect(listed.find((d) => d.pairingId === ref.pairingId)?.audience).toBe('mobile');
      expect(await withUserTx(db, a, (tx) => revokePairing(tx, a, ref.pairingId, at(2000)))).toBe(
        'mobile',
      );
      expect(await withUserTx(db, a, (tx) => revokePairing(tx, a, ref.pairingId, at(2000)))).toBe(
        null,
      );
    });

    it('a token only refreshes at its own audience', async () => {
      const ref = await pairMobile(a, 'x1');
      expect((await rotateAs('extension', 'x1', 'x2', at(1000))).kind).toBe('invalid');
      expect(await keyOf('x1', 'extension')).toBeNull();
      await pair(a, 'x3');
      expect((await rotateAs('mobile', 'x3', 'x4', at(1000))).kind).toBe('invalid');
      // An extension row has no key to find.
      expect(await keyOf('x3', 'mobile')).toBeNull();
      // Neither refused attempt consumed anything.
      expect((await rotateAs('mobile', 'x1', 'x5', at(2000))).kind).toBe('ok');
      expect((await rotateAs('extension', 'x3', 'x6', at(2000))).kind).toBe('ok');
      await withUserTx(db, a, (tx) => revokePairing(tx, a, ref.pairingId, at(3000)));
    });

    it('a re-pair replaces only the same install of the same audience', async () => {
      const install = randomUUID();
      const ext = await pairFrom(a, 'r1', install);
      const phone = await pairMobile(a, 'r2', install);
      expect(phone.replaced).toEqual([]);
      const phone2 = await pairMobile(a, 'r3', install);
      expect(phone2.replaced).toEqual([phone.pairingId]);
      for (const p of [ext.pairingId, phone2.pairingId])
        await withUserTx(db, a, (tx) => revokePairing(tx, a, p, at(3000)));
    });

    it('the database refuses a mobile row without a key, and the repository refuses a mismatch', async () => {
      const err = await tdb.pool
        .query(
          "INSERT INTO extension_pairings (user_id, token_hash, audience, expires_at) VALUES ($1, $2, 'mobile', now())",
          [a, h('k1')],
        )
        .catch((e: unknown) => e);
      expect(err).toMatchObject({ code: '23514', constraint: 'extension_pairings_mobile_key_ck' });
      // Two-way: an extension row cannot carry a key, and no row can hold a private `d`.
      const insert = (audience: string, jwk: object, tag: string) =>
        tdb.pool
          .query(
            "INSERT INTO extension_pairings (user_id, token_hash, audience, expires_at, device_public_jwk, device_key_thumbprint) VALUES ($1, $2, $3, now(), $4, 't')",
            [a, h(tag), audience, JSON.stringify(jwk)],
          )
          .catch((e: unknown) => e);
      expect(await insert('extension', jwk, 'k4')).toMatchObject({
        code: '23514',
        constraint: 'extension_pairings_mobile_key_ck',
      });
      expect(await insert('mobile', { ...jwk, d: 'private' }, 'k5')).toMatchObject({
        code: '23514',
        constraint: 'extension_pairings_public_jwk_ck',
      });
      const base = { userId: a, deviceLabel: 'x', now: t0, absoluteMs: lim.absoluteMs };
      await expect(
        withUserTx(db, a, (tx) =>
          createPairing(tx, { ...base, audience: 'mobile', tokenHash: h('k2') }),
        ),
      ).rejects.toThrow(/device key/);
      await expect(
        withUserTx(db, a, (tx) => createPairing(tx, { ...base, deviceKey, tokenHash: h('k3') })),
      ).rejects.toThrow(/device key/);
    });
  });

  it('stores only the keyed hash', async () => {
    const r = await tdb.pool.query<{ token_hash: Buffer }>(
      'SELECT token_hash FROM extension_pairings',
    );
    expect(r.rows.length).toBeGreaterThan(0);
    for (const row of r.rows) expect(row.token_hash).toHaveLength(32);
  });

  it('app_auth_user_id returns only the id for one provider id, to the worker only', async () => {
    const id = await asRole(tdb.pool, 'autopilot_worker', null, async (c) => {
      const r = await c.query<{ id: string | null }>('SELECT app_auth_user_id($1) AS id', ['w_a']);
      return r.rows[0]?.id;
    });
    expect(id).toBe(a);
    const none = await asRole(tdb.pool, 'autopilot_worker', null, async (c) => {
      const r = await c.query<{ id: string | null }>('SELECT app_auth_user_id($1) AS id', [
        'w_nobody',
      ]);
      return r.rows[0]?.id;
    });
    expect(none).toBeNull();
    // The worker still cannot read other users' rows directly.
    const rows = await asRole(tdb.pool, 'autopilot_worker', null, async (c) => {
      const r = await c.query('SELECT id FROM users');
      return r.rowCount;
    });
    expect(rows).toBe(0);
    // The request role has no EXECUTE privilege.
    const denied = await asRole(tdb.pool, 'autopilot_app', null, async (c) => {
      await c.query('SAVEPOINT p');
      try {
        await c.query("SELECT app_auth_user_id('w_a')");
        return null;
      } catch (e) {
        return (e as { code?: string }).code;
      }
    });
    expect(denied).toBe('42501');
  });

  it('findUserIdByWorkosId resolves through the function', async () => {
    const found = await withSystemTx(
      wdb,
      { scope: 'auth_identity', reason: 'test', trace: testTraceOrigin() },
      (tx) => findUserIdByWorkosId(tx, 'w_a'),
    );
    expect(found).toBe(a);
  });

  describe('T-810 readAccountStatus (app login, own row only)', () => {
    it('reads active, pending_deletion and a gone or deleted row as null', async () => {
      const c = randomUUID();
      await tdb.pool.query('INSERT INTO users (id, workos_user_id, email) VALUES ($1, $2, $3)', [
        c,
        'w_c',
        'c@x.test',
      ]);
      const read = (id: string) => withUserTx(db, id, (tx) => readAccountStatus(tx, id));
      expect(await read(c)).toBe('active');
      await tdb.pool.query("UPDATE users SET status = 'pending_deletion' WHERE id = $1", [c]);
      expect(await read(c)).toBe('pending_deletion');
      await tdb.pool.query("UPDATE users SET status = 'disabled' WHERE id = $1", [c]);
      expect(await read(c)).toBe('disabled');
      await tdb.pool.query("UPDATE users SET status = 'active', deleted_at = now() WHERE id = $1", [
        c,
      ]);
      expect(await read(c)).toBeNull();
      expect(await read(randomUUID())).toBeNull();
    });

    it("another user's row is invisible, so it reads as gone", async () => {
      expect(await withUserTx(db, a, (tx) => readAccountStatus(tx, b))).toBeNull();
    });
  });
});
