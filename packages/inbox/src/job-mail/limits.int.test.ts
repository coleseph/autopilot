/**
 * T-1014 part 4, real Postgres: what a flood does, and what the hourly clean-up does with the clock
 * moved (T-1013 sections 3.5 and 7). Both run as the mail service's own login. All mail is made up.
 */
import type { DataAccessHandle } from '@autopilot/db';
import {
  createTestDatabase,
  DATABASE_URL,
  loginDataAccess,
  TEST_TERMS_FLAGS,
  type TestDatabase,
} from '@autopilot/db/testing';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { announceLetter, seedPerson, type Letter } from './__tests__/mail-world.js';
import { readRawMail } from './raw-mail.js';
import { createJobMailSorter } from './sorter.js';
import { tidyJobMail } from './tidy.js';

const KEY = Buffer.alloc(32, 9);
const DOMAIN = 'replies.example.test';
const DAY = 86_400_000;
const START = Date.now();

describe.skipIf(DATABASE_URL === undefined)('limits and clean-up of employers’ replies', () => {
  let tdb: TestDatabase;
  let app: DataAccessHandle;
  let mail: DataAccessHandle;
  let jobId = '';
  let asked = 0;
  const store = new Map<string, Uint8Array>();
  const written = new Map<string, number>();
  const logged: string[] = [];
  let clock = START;
  let sorter: ReturnType<typeof createJobMailSorter>;

  const deps = () => ({
    data: mail,
    store: {
      read: (k: string) => Promise.resolve(store.get(k) ?? null),
      delete: (k: string) => {
        store.delete(k);
        return Promise.resolve();
      },
      async *list(prefix: string) {
        const all = [...store.keys()].filter((k) => k.startsWith(prefix));
        for (let i = 0; i < all.length; i += 2)
          yield await Promise.resolve(
            all.slice(i, i + 2).map((key) => ({
              key,
              writtenAt: new Date(written.get(key) ?? START),
              bytes: store.get(key)?.byteLength ?? 0,
            })),
          );
      },
      renew: (k: string) => {
        written.set(k, clock);
        return Promise.resolve();
      },
    },
    parse: (bytes: Uint8Array) => Promise.resolve(readRawMail(bytes)),
    key: KEY,
    messageKey: Buffer.alloc(32, 5),
    domain: DOMAIN,
    logger: Object.fromEntries(
      ['info', 'warn', 'error'].map((l) => [
        l,
        (...a: unknown[]) => logged.push(JSON.stringify(a)),
      ]),
    ) as never,
    now: () => new Date(clock),
  });
  const person = () => seedPerson({ tdb, app, jobId, key: KEY, domain: DOMAIN }, 'application');
  const announce = (to: string, l: Partial<Letter>) =>
    announceLetter(store, DOMAIN, [to], { from: 'x@stranger.example', text: 'hello', ...l });
  const rows = async (userId: string) =>
    (
      await tdb.pool.query<{
        state: string;
        reason: string | null;
        later: boolean;
        event: boolean;
      }>(
        `SELECT state, held_reason AS reason, forward_after IS NOT NULL AS later,
                email_event_id IS NOT NULL AS event
           FROM inbound_messages WHERE user_id = $1 ORDER BY id`,
        [userId],
      )
    ).rows;
  const last = async (userId: string) => {
    const r = (await rows(userId)).at(-1);
    return r?.reason ?? (r?.later === true ? 'later' : r?.state);
  };
  /** `n` messages that went through before, from other people. */
  const earlier = (userId: string, n: number, ago: string) =>
    tdb.pool.query(
      `WITH e AS (INSERT INTO email_events (user_id, source, message_key, category, action_taken, dry_run, received_at)
                  SELECT $1, 'address', sha256((random()::text || g)::bytea), 'other', 'none', false, now()
                    FROM generate_series(1, $2::int) g RETURNING id)
       INSERT INTO inbound_messages (user_id, email_event_id, mail_address_id, state, object_key, sender_key, created_at)
       SELECT $1, e.id, a.id, 'waiting', 'gone/' || e.id, sha256(e.id::text::bytea), now() - $3::interval
         FROM e, mail_addresses a WHERE a.user_id = $1`,
      [userId, n, ago],
    );
  /** Moves the clock of the clean-up. Rows and objects are as old as the days that passed. */
  const daysLater = (d: number) => {
    clock += d * DAY;
  };
  const tidy = () => tidyJobMail(deps());
  const tell = (userId: string, at: number) =>
    tdb.pool.query('UPDATE inbound_messages SET told_at = $2 WHERE user_id = $1', [
      userId,
      new Date(at),
    ]);

  beforeAll(async () => {
    tdb = await createTestDatabase();
    app = await loginDataAccess(tdb, 'app');
    mail = await loginDataAccess(tdb, 'mail');
    const c = await tdb.pool.query<{ id: string }>(
      "INSERT INTO companies (name, normalized_name, domain) VALUES ('Initech Example', 'initech example', 'initech.example') RETURNING id",
    );
    const j = await tdb.pool.query<{ id: string }>(
      "INSERT INTO jobs (title, company_id, terms_flags, content_hash) VALUES ('Engineer', $1, $2::jsonb, 'h-t1014-4') RETURNING id",
      [c.rows[0]?.id, JSON.stringify(TEST_TERMS_FLAGS)],
    );
    jobId = j.rows[0]?.id ?? '';
    sorter = createJobMailSorter({
      ...deps(),
      model: () => () => {
        asked += 1;
        return Promise.resolve({ category: 'other', confidence: 0.9 });
      },
      screen: (text) => ({ result: 'clean', text }),
    });
  });
  afterAll(async () => {
    await app.close();
    await mail.close();
    await tdb.drop();
  });
  beforeEach(() => {
    store.clear();
    written.clear();
    logged.length = 0;
    clock = START;
    asked = 0;
  });

  it('T-1014: the 21st message in an hour from one sender is held, and others still come through', async () => {
    const p = await person();
    // Side by side, as the service takes them: the limit holds all the same.
    await Promise.all(Array.from({ length: 23 }, () => sorter.handle(announce(p.address, {}))));
    const got = (await rows(p.id)).map((r) => r.reason);
    expect(got.filter((r) => r === null)).toHaveLength(20);
    expect(got.filter((r) => r === 'one_sender')).toHaveLength(3);
    await sorter.handle(announce(p.address, { from: 'other@stranger.example' }));
    expect(await last(p.id)).toBe('waiting');
    // Somebody who writes under that name without proof does not use up the real sender's share.
    await sorter.handle(announce(p.address, { dmarc: 'FAIL' }));
    expect(await last(p.id)).toBe('waiting');
  });

  it('T-1014 AC 10: over 200 a day strangers are held; employers, hiring systems and spam verdicts are not in the way', async () => {
    const p = await person();
    await earlier(p.id, 199, '2 hours');
    await sorter.handle(announce(p.address, { spam: 'FAIL' }));
    expect(await last(p.id)).toBe('spam');
    // Held spam did not use up the day.
    await sorter.handle(announce(p.address, {}));
    expect(await last(p.id)).toBe('waiting');
    asked = 0;
    await sorter.handle(announce(p.address, { from: 'y@stranger.example' }));
    expect(await last(p.id)).toBe('too_many');
    // A flood is not read by a model.
    expect(asked).toBe(0);
    await sorter.handle(
      announce(p.address, {
        from: 'z@stranger.example',
        text: 'Your verification code is 481516.',
      }),
    );
    expect(await last(p.id)).toBe('too_many');
    for (const from of ['no-reply@ashbyhq.com', 'hr@initech.example']) {
      await sorter.handle(announce(p.address, { from }));
      expect(await last(p.id)).toBe('waiting');
    }
    expect((await rows(p.id)).every((r) => r.state !== 'deleted')).toBe(true);
  });

  it('T-1014: yesterday’s mail does not count today', async () => {
    const p = await person();
    await earlier(p.id, 300, '25 hours');
    await sorter.handle(announce(p.address, {}));
    expect(await last(p.id)).toBe('waiting');
  });

  it('T-1014: codes have a share of their own: five an hour from a stranger, and other mail never uses it', async () => {
    const p = await person();
    const code = { text: 'Your verification code is 481516.' };
    for (let i = 0; i < 20; i++) await sorter.handle(announce(p.address, {}));
    for (let i = 0; i < 5; i++) {
      await sorter.handle(announce(p.address, code));
      expect(await last(p.id)).toBe('waiting');
    }
    await sorter.handle(announce(p.address, code));
    expect(await last(p.id)).toBe('one_sender');
  }, 30_000);

  it('T-1014: a hiring system over the limit is not held, it goes an hour later', async () => {
    const p = await person();
    const ats = { from: 'no-reply@ashbyhq.com' };
    for (let i = 0; i < 20; i++) await sorter.handle(announce(p.address, ats));
    expect(await last(p.id)).toBe('waiting');
    await sorter.handle(announce(p.address, ats));
    expect(await last(p.id)).toBe('later');
    await sorter.handle(announce(p.address, { ...ats, text: 'Your verification code is 481516.' }));
    expect(await last(p.id)).toBe('waiting');
  }, 30_000);

  it('T-1014 AC 3: a held message goes 7 days after its owner was told, and never before', async () => {
    const p = await person();
    const a = announce(p.address, { spam: 'FAIL' });
    const key = a.receipt.action.objectKey;
    await sorter.handle(a);
    daysLater(6);
    expect(await tidy()).toMatchObject({ seen: 1, deleted: 0, untold: 0 });
    await tell(p.id, clock);
    daysLater(6.9);
    expect(await tidy()).toMatchObject({ deleted: 0 });
    daysLater(0.2);
    expect(await tidy()).toMatchObject({ deleted: 1 });
    expect(store.has(key)).toBe(false);
    expect(await rows(p.id)).toMatchObject([{ state: 'deleted', reason: 'spam', event: true }]);
  });

  it('T-1014: nobody was told, so it stays past the 21 days of the bucket, and somebody is paged', async () => {
    const p = await person();
    const a = announce(p.address, { spam: 'FAIL' });
    const key = a.receipt.action.objectKey;
    await sorter.handle(a);
    daysLater(9);
    expect(await tidy()).toMatchObject({ untold: 1, renewed: 0 });
    expect(logged.join()).toContain('job mail needs a look');
    daysLater(5);
    expect(await tidy()).toMatchObject({ renewed: 1, deleted: 0 });
    // Day 22: the bucket counts from the day it was written anew.
    daysLater(8);
    expect(await tidy()).toMatchObject({ renewed: 0, deleted: 0 });
    expect(clock - (written.get(key) ?? 0)).toBeLessThan(21 * DAY);
    // Told on day 22, it goes on day 29.
    await tell(p.id, clock);
    daysLater(6);
    expect(await tidy()).toMatchObject({ renewed: 1, deleted: 0 });
    daysLater(1.1);
    expect(await tidy()).toMatchObject({ deleted: 1 });
  });

  it('T-1014: what the person asked for a moment ago is not deleted', async () => {
    const p = await person();
    await sorter.handle(announce(p.address, { spam: 'FAIL' }));
    await tell(p.id, clock);
    daysLater(8);
    // The page of rows was read before the press.
    const raced = deps();
    raced.data = {
      ...mail,
      withSystemTx: async (request, fn) => {
        await tdb.pool.query(
          "UPDATE inbound_messages SET state = 'waiting', held_reason = NULL WHERE user_id = $1",
          [p.id],
        );
        return mail.withSystemTx(request, fn);
      },
    };
    expect(await tidyJobMail(raced)).toMatchObject({ deleted: 0 });
    expect(store.size).toBe(1);
  });

  it('T-1014: the sorter was off for a day, so the message is held, and sorting it late still works', async () => {
    const p = await person();
    const text =
      'Thank you for your interest. We have decided to pursue other candidates for this role.';
    const a = announce(p.address, {
      from: '"Initech Example Hiring Team" <no-reply@ashbyhq.com>',
      text,
    });
    expect(await tidy()).toMatchObject({ seen: 1, unhandled: 0 });
    daysLater(1.1);
    expect(await tidy()).toMatchObject({ unhandled: 1 });
    expect(await tidy()).toMatchObject({ unhandled: 0, deleted: 0 });
    expect(await rows(p.id)).toMatchObject([{ state: 'held', reason: 'unhandled', event: false }]);
    // The operator sends the dead letters back to the queue.
    expect(await sorter.handle(a)).toEqual(['waiting']);
    expect(await rows(p.id)).toMatchObject([{ state: 'waiting', reason: null, event: true }]);
    const { rows: apps } = await tdb.pool.query<{ state: string }>(
      'SELECT state FROM applications WHERE id = $1',
      [p.application],
    );
    expect(apps).toEqual([{ state: 'rejected' }]);
  });

  it('T-1014: the sorter was off for 22 days, and no message is gone', async () => {
    const p = await person();
    const key = announce(p.address, {}).receipt.action.objectKey;
    for (let day = 0; day < 22; day++) {
      daysLater(1);
      await tidy();
      expect(clock - (written.get(key) ?? START)).toBeLessThan(21 * DAY);
    }
    expect(store.has(key)).toBe(true);
    expect(await rows(p.id)).toMatchObject([{ reason: 'unhandled' }]);
  });

  it('T-1014 AC 11: after the account is gone, its messages go with the next clean-up', async () => {
    const p = await person();
    await sorter.handle(announce(p.address, { spam: 'FAIL' }));
    announce(p.address, {});
    await tdb.pool.query('DELETE FROM users WHERE id = $1', [p.id]);
    expect(await rows(p.id)).toEqual([]);
    daysLater(1.1);
    expect(await tidy()).toMatchObject({ seen: 2, deleted: 2, lost: 0 });
    expect(store.size).toBe(0);
  });

  it('T-1014: a message that does not say whose it is is kept, and somebody is paged', async () => {
    const p = await person();
    announce(p.address, { receivedFor: null });
    announce(p.address, { receivedFor: 'x@elsewhere.example' });
    daysLater(14);
    expect(await tidy()).toMatchObject({ lost: 2, deleted: 0, renewed: 2 });
    // Counts only: no address, key or person.
    expect(logged.join()).not.toMatch(/@|application\/|stranger/u);
  });

  it('T-1014: a message for two of our people goes only when both were told', async () => {
    const [p, q] = [await person(), await person()];
    const a = announceLetter(store, DOMAIN, [p.address, q.address], {
      from: 'x@stranger.example',
      spam: 'FAIL',
    });
    await sorter.handle(a);
    await tell(p.id, clock);
    daysLater(8);
    expect(await tidy()).toMatchObject({ deleted: 0 });
    await tell(q.id, clock);
    daysLater(7);
    expect(await tidy()).toMatchObject({ deleted: 1 });
  });

  describe('T-1015: the readable copies end after 7 days', () => {
    const made = new Set<string>();
    const copyDeps = (fail = false) => ({
      ...deps(),
      copies: {
        delete: (o: string) => {
          if (fail) return Promise.reject(new Error('away'));
          made.delete(o);
          return Promise.resolve();
        },
      },
    });
    const copyOf = async (userId: string) =>
      (
        await tdb.pool.query<{ copy_object: string | null; has_key: boolean }>(
          'SELECT copy_object, wrapped_key IS NOT NULL AS has_key FROM inbound_messages WHERE user_id = $1',
          [userId],
        )
      ).rows;
    const giveCopy = async (userId: string, object: string, ageDays: number) => {
      made.add(object);
      await tdb.pool.query(
        `UPDATE inbound_messages SET copy_object = $2, wrapped_key = '\\x01',
                copy_at = $3 WHERE user_id = $1`,
        [userId, object, new Date(clock - ageDays * DAY)],
      );
    };

    it('deletes the object and forgets the key at 7 days, and not a minute before', async () => {
      const p = await person();
      await sorter.handle(announce(p.address, {}));
      await giveCopy(p.id, 'c-1', 7 - 1 / 1440);
      await tidyJobMail(copyDeps());
      expect(await copyOf(p.id)).toEqual([{ copy_object: 'c-1', has_key: true }]);
      clock += 2 * 60_000;
      expect(await tidyJobMail(copyDeps())).toMatchObject({ copies: 1 });
      expect(await copyOf(p.id)).toEqual([{ copy_object: null, has_key: false }]);
      expect(made.has('c-1')).toBe(false);
    });

    it('a failed delete keeps the row so that the next hour tries again', async () => {
      const p = await person();
      await sorter.handle(announce(p.address, {}));
      await giveCopy(p.id, 'c-2', 8);
      expect(await tidyJobMail(copyDeps(true))).toMatchObject({ copies: 0, failed: 1 });
      expect(await copyOf(p.id)).toEqual([{ copy_object: 'c-2', has_key: true }]);
      expect(await tidyJobMail(copyDeps())).toMatchObject({ copies: 1 });
    });

    it('with copies off, nothing is asked of the database or the bucket', async () => {
      const p = await person();
      await sorter.handle(announce(p.address, {}));
      await giveCopy(p.id, 'c-3', 9);
      expect(await tidy()).toMatchObject({ copies: 0 });
      expect(await copyOf(p.id)).toEqual([{ copy_object: 'c-3', has_key: true }]);
    });
  });
});
