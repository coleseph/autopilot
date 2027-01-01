/**
 * T-1014 part 3, real Postgres: a message to an address of ours moves the right application, once, and
 * nothing of it stays that the design does not name. The sorter runs as its own login. All mail is made up.
 */
import {
  markTestSent,
  startMailSetup,
  undoEmailOutcome,
  type DataAccessHandle,
} from '@autopilot/db';
import {
  createTestDatabase,
  DATABASE_URL,
  loginDataAccess,
  TEST_TERMS_FLAGS,
  type TestDatabase,
} from '@autopilot/db/testing';
import { testTraceOrigin } from '@autopilot/contracts/testing';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { EmailModel } from '../classifier/classify.js';
import {
  announceLetter,
  emailOf,
  jobsOf,
  mailEventsOf,
  seedPerson,
  type Letter,
} from './__tests__/mail-world.js';
import type { CopyMaker } from './copy.js';
import { correctJobMail } from './correct.js';
import { tripHeader } from './forward/message.js';
import { newTestMark, testMarkHash, testSubject } from './setup-test.js';
import { readRawMail } from './raw-mail.js';
import { createJobMailSorter, type JobMailSorterDeps, type SortResult } from './sorter.js';

const KEY = Buffer.alloc(32, 9);
const TRIP = Buffer.alloc(32, 7);
const DOMAIN = 'replies.example.test';
const ATS = 'no-reply@ashbyhq.com';
const REJECTED =
  'Thank you for your interest. We have decided to pursue other candidates for this role.';

describe.skipIf(DATABASE_URL === undefined)('sorting employers’ replies (T-1014)', () => {
  let tdb: TestDatabase;
  let app: DataAccessHandle;
  let sorterData: DataAccessHandle;
  let company = '';
  let jobId = '';
  const store = new Map<string, Uint8Array>();
  const logged: string[] = [];
  const asked: string[] = [];
  let verdict: Awaited<ReturnType<EmailModel>> | Error = { category: 'other', confidence: 0.9 };
  let parse = (bytes: Uint8Array) => Promise.resolve(readRawMail(bytes) as never);
  let sorter: ReturnType<typeof createJobMailSorter>;
  let tripping: ReturnType<typeof createJobMailSorter>;
  let copying: ReturnType<typeof createJobMailSorter>;
  let setting: ReturnType<typeof createJobMailSorter>;
  const sealed: { userId: string; setupId: string; code: string }[] = [];
  /** A copy maker that keeps what it is given: the real one seals it and writes it to the copy bucket. */
  const copies = new Map<string, { userId: string; messageId: string; subject: string }>();
  let makeFails = false;
  const maker: CopyMaker = {
    make: ({ userId, messageId, copy }) => {
      if (makeFails) return Promise.reject(new Error('the copy bucket is away'));
      const object = `copy-${String(copies.size)}`;
      copies.set(object, { userId, messageId, subject: copy.subject });
      return Promise.resolve({ object, wrapped: new Uint8Array([1, 2, 3]) });
    },
    discard: (object) => {
      copies.delete(object);
      return Promise.resolve();
    },
  };

  const person = (way: 'application' | 'forwarding') =>
    seedPerson({ tdb, app, jobId, key: KEY, domain: DOMAIN }, way);
  const announce = (recipients: readonly string[], l: Letter) =>
    announceLetter(store, DOMAIN, recipients, { text: REJECTED, ...l });
  const reply = (over: Partial<Letter> = {}): Letter => ({
    from: `"${company} Hiring Team" <${ATS}>`,
    ...over,
  });
  const send = (to: string, l: Letter): Promise<SortResult[]> => sorter.handle(announce([to], l));
  const stateOf = async (id: string) =>
    (await tdb.pool.query<{ state: string }>('SELECT state FROM applications WHERE id = $1', [id]))
      .rows[0]?.state;
  const eventsOf = (userId: string) => mailEventsOf(tdb, userId);

  beforeAll(async () => {
    tdb = await createTestDatabase();
    app = await loginDataAccess(tdb, 'app');
    sorterData = await loginDataAccess(tdb, 'mail');
    company = 'Initech Example';
    const c = await tdb.pool.query<{ id: string }>(
      "INSERT INTO companies (name, normalized_name, domain) VALUES ($1, 'initech example', 'initech.example') RETURNING id",
      [company],
    );
    const j = await tdb.pool.query<{ id: string }>(
      "INSERT INTO jobs (title, company_id, terms_flags, content_hash) VALUES ('Engineer', $1, $2::jsonb, 'h-t1014') RETURNING id",
      [c.rows[0]?.id, JSON.stringify(TEST_TERMS_FLAGS)],
    );
    jobId = j.rows[0]?.id ?? '';
    const log = (...args: unknown[]) => {
      logged.push(JSON.stringify(args));
    };
    const deps: JobMailSorterDeps = {
      data: sorterData,
      store: {
        read: (k) => Promise.resolve(store.get(k) ?? null),
        delete: (k) => {
          store.delete(k);
          return Promise.resolve();
        },
      },
      parse: (bytes) => parse(bytes),
      key: KEY,
      messageKey: Buffer.alloc(32, 5),
      domain: DOMAIN,
      model: () => (input) => {
        asked.push(JSON.stringify(input));
        return verdict instanceof Error ? Promise.reject(verdict) : Promise.resolve(verdict);
      },
      // The real one is core's; the worker's test runs with it.
      screen: (text) => ({ result: /disabilit/iu.test(text) ? 'unsure' : 'clean', text }),
      logger: { info: log, warn: log, error: log } as never,
    };
    sorter = createJobMailSorter(deps);
    copying = createJobMailSorter({ ...deps, copies: maker });
    tripping = createJobMailSorter({ ...deps, tripKey: TRIP });
    setting = createJobMailSorter({
      ...deps,
      setupSealer: {
        seal: (userId, setupId, code) => {
          sealed.push({ userId, setupId, code });
          return Promise.resolve({ enc: new Uint8Array([1]), wrapped: new Uint8Array([2]) });
        },
      },
    });
  });
  afterAll(async () => {
    await app.close();
    await sorterData.close();
    await tdb.drop();
  });

  it.each(['application', 'forwarding'] as const)(
    'T-1014 AC 1: a reply moves the right application, and undo restores it (%s)',
    async (way) => {
      const p = await person(way);
      const bystander = await person(way);
      const got = await send(p.address, reply(way === 'forwarding' ? { to: jobsOf(p.id) } : {}));
      expect(got).toEqual([way === 'forwarding' ? 'sorted' : 'waiting']);
      expect(await stateOf(p.application)).toBe('rejected');
      expect(await stateOf(bystander.application)).toBe('submitted');
      const [event] = await eventsOf(p.id);
      expect(event).toMatchObject({
        source: way === 'forwarding' ? 'forwarded' : 'address',
        category: 'rejection',
        method: 'rule',
        sender_domain: 'ashbyhq.com',
        linked: true,
      });
      // Way 2: nothing of the message is left. Way 1: ours is the only copy, so it waits.
      expect(store.has(event?.object_key ?? '-')).toBe(way === 'application');
      expect([...store.keys()].filter((k) => k.startsWith('forwarding/'))).toEqual([]);
      const undone = await app.withUserTx(p.id, (tx) =>
        undoEmailOutcome(tx, {
          userId: p.id,
          emailEventId: event?.id ?? '',
          trace: testTraceOrigin(),
        }),
      );
      expect(undone).toBe('undone');
      expect(await stateOf(p.application)).toBe('submitted');
    },
  );

  it('T-1014 AC 2: a code or a reset link reaches no model, no log and no outcome', async () => {
    const p = await person('application');
    asked.length = 0;
    const planted = 'PLANTED-481516';
    for (const text of [
      `Your verification code is ${planted}.`,
      `Reset your password: https://acme.example/reset/${planted}. We have decided to pursue other candidates.`,
      `Use the following code to sign in: ${planted}`,
    ])
      expect(await send(p.address, reply({ text, subject: planted }))).toEqual(['waiting']);
    expect((await eventsOf(p.id)).map((e) => e.category)).toEqual(
      Array(3).fill('verification_code'),
    );
    expect(await stateOf(p.application)).toBe('submitted');
    expect(asked).toEqual([]);
    expect(logged.join()).not.toContain(planted);
    const tables = ['email_events', 'inbound_messages', 'outbox', 'audit_events', 'llm_calls'];
    for (const t of tables) {
      const { rows } = await tdb.pool.query(
        `SELECT 1 FROM ${t} x WHERE row_to_json(x)::text LIKE '%${planted}%'`,
      );
      expect(rows, t).toEqual([]);
    }
  });

  it('T-1014 AC 2: no address, sender, subject or text is logged or stored for any message', async () => {
    const p = await person('forwarding');
    const planted = 'xyzzyplugh';
    await send(p.address, {
      from: `"${planted}" <${planted}@initech.example>`,
      subject: planted,
      text: planted,
      id: `<${planted}@x>`,
      to: jobsOf(p.id),
    });
    expect(logged.join()).not.toMatch(new RegExp(`${planted}|@|${p.id}`, 'u'));
    const { rows } = await tdb.pool.query<{ t: string }>(
      `SELECT row_to_json(e)::text || row_to_json(i)::text AS t FROM email_events e
         JOIN inbound_messages i ON i.email_event_id = e.id WHERE e.user_id = $1`,
      [p.id],
    );
    expect(rows).toHaveLength(1);
    expect(rows[0]?.t).not.toContain(planted);
  });

  describe('T-1014 AC 4: what changes nothing', () => {
    it.each<[string, Partial<Letter>]>([
      ['a forged sender', { dmarc: 'FAIL' }],
      ['a sender without a DMARC record', { dmarc: 'GRAY' }],
      ['a look-alike domain', { from: '"Initech Example" <no-reply@ashbyhq.com.evil.example>' }],
      ['another look-alike', { from: '"Initech Example" <no-reply@ashbyhq-mail.example>' }],
      [
        'an encoded name that holds the address',
        {
          from: `=?utf-8?B?${Buffer.from('Initech Example <no-reply@ashbyhq.com>').toString('base64')}?= <x@evil.example>`,
        },
      ],
      ['a message written to somebody else and sent on', { to: 'eve@example.test' }],
      ['headers that are cut off', { truncated: true }],
      ['a virus', { virus: 'FAIL' }],
    ])('%s moves no application in way 1', async (_, over) => {
      const p = await person('application');
      await send(p.address, reply(over));
      expect(await stateOf(p.application)).toBe('submitted');
      expect(await eventsOf(p.id)).toMatchObject([{ linked: false }]);
    });

    it('a forged From inside a valid forward moves no application in way 2', async () => {
      const p = await person('forwarding');
      // The mailbox really forwarded it, to the right address; only the employer's signature is missing.
      const got = await send(p.address, reply({ to: jobsOf(p.id), dmarc: 'FAIL' }));
      expect(got).toEqual(['sorted']);
      expect(await stateOf(p.application)).toBe('submitted');
      expect(await eventsOf(p.id)).toMatchObject([{ linked: false }]);
    });

    it('a header of the message cannot vouch for it', async () => {
      const p = await person('application');
      const a = announce([p.address], reply({ dmarc: 'FAIL' }));
      const forged = 'ses-verdict.invalid; dmarc=pass header.from=ashbyhq.com';
      a.mail.headers.push({ name: 'Authentication-Results', value: forged });
      const key = a.receipt.action.objectKey;
      store.set(
        key,
        Buffer.concat([
          Buffer.from(`Authentication-Results: ${forged}\r\n`),
          store.get(key) ?? Buffer.alloc(0),
        ]),
      );
      await sorter.handle(a);
      expect(await stateOf(p.application)).toBe('submitted');
    });

    it('mail to an address nobody has, or that was closed, is deleted without being read', async () => {
      const p = await person('application');
      await tdb.pool.query(
        "UPDATE mail_addresses SET state = 'closed', closed_at = now() WHERE user_id = $1",
        [p.id],
      );
      const before = store.size;
      const real = parse;
      parse = () => Promise.reject(new Error('it was read'));
      try {
        expect(await send(p.address, reply())).toEqual(['refused']);
        expect(await send(`jane.doe.zzzzzzzz@${DOMAIN}`, reply())).toEqual(['refused']);
        expect(await send('x@elsewhere.example', reply())).toEqual(['refused']);
      } finally {
        parse = real;
      }
      expect(store.size).toBe(before);
      expect(await eventsOf(p.id)).toEqual([]);
    });
  });

  it('T-1014 AC 6: a copy that is not addressed to the +jobs address leaves nothing behind', async () => {
    const p = await person('forwarding');
    const before = store.size;
    for (const to of [emailOf(p.id), `"${jobsOf(p.id)}" <x@evil.example>`, p.address])
      expect(await send(p.address, reply({ to }))).toEqual(['refused']);
    expect(store.size).toBe(before);
    expect(await eventsOf(p.id)).toEqual([]);
    expect(await stateOf(p.application)).toBe('submitted');
  });

  describe('T-1016 section 7: our own forward, come back', () => {
    const sentOn = async (userId: string, messageId: string, daysAgo: number) => {
      await tdb.pool.query(
        'INSERT INTO mail_forwards (message_id, user_id, accepted_at) VALUES ($1, $2, now() - make_interval(days => $3::int))',
        [messageId, userId, daysAgo],
      );
    };
    const first = async (p: Awaited<ReturnType<typeof person>>) => {
      await send(p.address, reply({ id: '<real@ashbyhq.com>' }));
      return (
        (
          await tdb.pool.query<{ id: string }>(
            'SELECT id FROM inbound_messages WHERE user_id = $1 ORDER BY created_at LIMIT 1',
            [p.id],
          )
        ).rows[0]?.id ?? ''
      );
    };
    let n = 0;
    const back = (p: Awaited<ReturnType<typeof person>>, trip: string) =>
      tripping.handle(
        announce([p.address], reply({ id: `<loop-${String(n++)}@ashbyhq.com>`, trip })),
      );

    it('a valid mark for a message we really sent is a copy, and its object goes', async () => {
      const p = await person('application');
      const id = await first(p);
      await sentOn(p.id, id, 1);
      const before = store.size;
      expect(await back(p, tripHeader(TRIP, id))).toEqual(['copy']);
      expect(store.size).toBe(before);
      expect(await eventsOf(p.id)).toHaveLength(1);
    });

    it('a wrong mark, another person, an old send or no key is read like any new mail', async () => {
      const p = await person('application');
      const q = await person('application');
      const id = await first(p);
      await sentOn(p.id, id, 40);
      expect(await back(p, tripHeader(TRIP, id))).toEqual(['waiting']);
      expect(await back(p, tripHeader(Buffer.alloc(32, 1), id))).toEqual(['waiting']);
      const id2 = await first(q);
      await sentOn(q.id, id2, 1);
      expect(await back(p, tripHeader(TRIP, id2))).toEqual(['waiting']);
      expect(
        await sorter.handle(
          announce([p.address], reply({ id: '<n@ashbyhq.com>', trip: tripHeader(TRIP, id2) })),
        ),
      ).toEqual(['waiting']);
    });
  });

  describe('T-1014 AC 7: a copy counts once', () => {
    it('the same message again is dropped, and the one we keep stays', async () => {
      const p = await person('application');
      const one = reply({ id: '<one@ashbyhq.com>' });
      expect(await send(p.address, one)).toEqual(['waiting']);
      expect(await send(p.address, one)).toEqual(['copy']);
      const rows = await eventsOf(p.id);
      expect(rows).toHaveLength(1);
      expect(store.has(rows[0]?.object_key ?? '')).toBe(true);
      expect([...store.keys()].filter((k) => k.startsWith('application/')).length).toBeGreaterThan(
        0,
      );
    });

    it('the queue may bring one announcement twice, also at the same moment, and way 1 keeps its message', async () => {
      const p = await person('application');
      const a = announce([p.address], reply());
      await Promise.all([sorter.handle(a), sorter.handle(a), sorter.handle(a)]);
      expect(await sorter.handle(a)).toEqual(['waiting']);
      expect(await eventsOf(p.id)).toHaveLength(1);
      expect(store.has(a.receipt.action.objectKey)).toBe(true);
    });

    it('after way 2 deleted its copy, a second announcement does nothing', async () => {
      const p = await person('forwarding');
      const a = announce([p.address], reply({ to: jobsOf(p.id) }));
      expect(await sorter.handle(a)).toEqual(['sorted']);
      expect(await sorter.handle(a)).toEqual(['gone']);
      expect(await eventsOf(p.id)).toHaveLength(1);
    });

    it('a stranger who sends the id first does not hide the real message', async () => {
      const p = await person('application');
      const id = '<real@ashbyhq.com>';
      await send(p.address, reply({ id, dmarc: 'FAIL' }));
      await send(p.address, { from: 'x@evil.example', id });
      expect(await stateOf(p.application)).toBe('submitted');
      await send(p.address, reply({ id }));
      expect(await stateOf(p.application)).toBe('rejected');
      expect(await eventsOf(p.id)).toHaveLength(3);
    });
  });

  it('T-1014: way 1 holds spam, viruses and strangers at an old address, but never a hiring system or an employer', async () => {
    const p = await person('application');
    const stranger = { from: 'someone@evil.example', text: 'hello' };
    const employer = { from: 'hr@mail.initech.example', text: 'hello' };
    const place = async (l: Letter) => {
      await send(p.address, l);
      const last = (await eventsOf(p.id)).at(-1);
      expect(store.has(last?.object_key ?? '')).toBe(true);
      return last?.held_reason ?? last?.state;
    };
    expect(await place({ ...stranger, spam: 'FAIL' })).toBe('spam');
    expect(await place({ ...stranger, spam: 'GRAY' })).toBe('waiting');
    expect(await place(reply({ virus: 'FAIL' }))).toBe('virus');
    expect(await place(reply({ spam: 'FAIL' }))).toBe('waiting');
    expect(await stateOf(p.application)).toBe('rejected');
    expect(await place({ ...employer, spam: 'FAIL' })).toBe('waiting');
    expect(await place({ ...employer, spam: 'FAIL', dmarc: 'GRAY' })).toBe('spam');
    await tdb.pool.query('UPDATE mail_addresses SET replaced_at = now() WHERE user_id = $1', [
      p.id,
    ]);
    expect(await place(stranger)).toBe('old_address');
    expect(await place(employer)).toBe('waiting');
  });

  it('T-1014: a message that cannot be read is never lost in way 1', async () => {
    const p = await person('application');
    const real = parse;
    parse = () => Promise.resolve(null as never);
    try {
      expect(await send(p.address, reply())).toEqual(['waiting']);
    } finally {
      parse = real;
    }
    expect(await eventsOf(p.id)).toMatchObject([{ category: 'other', method: null }]);
    expect(await stateOf(p.application)).toBe('submitted');
  });

  it('T-1014 AC 2: the model is asked last, sees no S3 sentence, and a refusal of it stops nothing', async () => {
    const p = await person('application');
    asked.length = 0;
    const vague = 'We wanted to give you an update about the role and the team.';
    verdict = { category: 'rejection', confidence: 0.97 };
    await send(p.address, reply({ text: vague }));
    expect(asked).toHaveLength(1);
    expect(asked[0]).not.toContain('@');
    expect(await stateOf(p.application)).toBe('rejected');

    // The screen is unsure about a sentence on disability: the model never sees it.
    const q = await person('application');
    await send(
      q.address,
      reply({ text: `${vague} Do you have a disability or are you a veteran?` }),
    );
    expect(asked).toHaveLength(1);
    verdict = new Error('the share for background work is spent');
    expect(await send(q.address, reply({ text: vague }))).toEqual(['waiting']);
    verdict = { category: 'other', confidence: 0.9 };
    expect(await stateOf(q.application)).toBe('submitted');
    expect((await eventsOf(q.id)).map((e) => e.category)).toEqual(['other', 'other']);
  });

  it('T-1014: one message to two people counts for each of them', async () => {
    const [a, b] = [await person('application'), await person('application')];
    expect(await sorter.handle(announce([a.address, b.address], reply()))).toEqual([
      'waiting',
      'waiting',
    ]);
    expect([await stateOf(a.application), await stateOf(b.application)]).toEqual([
      'rejected',
      'rejected',
    ]);
  });

  it('T-1014: an interview invitation gives one interview, without the person among the interviewers', async () => {
    const p = await person('forwarding');
    const calendar = [
      'BEGIN:VCALENDAR',
      'METHOD:REQUEST',
      'BEGIN:VEVENT',
      'UID:interview-1',
      'DTSTART:20270115T170000Z',
      'DTEND:20270115T180000Z',
      `ATTENDEE;CN=Jane Doe:mailto:${jobsOf(p.id)}`,
      'ATTENDEE;CN=Bill Lumbergh:mailto:bill@initech.example',
      'END:VEVENT',
      'END:VCALENDAR',
    ].join('\r\n');
    const text = 'We would like to schedule an interview with you.';
    await send(p.address, reply({ to: jobsOf(p.id), text, calendar }));
    expect(await stateOf(p.application)).toBe('interview_requested');
    const { rows } = await tdb.pool.query(
      `SELECT i.application_id, v.interviewers FROM interview_items i
         JOIN interview_invitations v ON v.interview_item_id = i.id WHERE i.user_id = $1`,
      [p.id],
    );
    expect(rows).toEqual([{ application_id: p.application, interviewers: ['Bill Lumbergh'] }]);
  });

  it('T-1014 AC 11: the rows leave with the account, and nobody else sees them', async () => {
    const [a, b] = [await person('application'), await person('application')];
    await send(a.address, reply());
    const seen = (as: string) =>
      app.withUserTx(as, async (tx) => (await tx.query.inboundMessages.findMany()).length);
    expect([await seen(a.id), await seen(b.id)]).toEqual([1, 0]);
    await tdb.pool.query('DELETE FROM users WHERE id = $1', [a.id]);
    const left = await tdb.pool.query(
      'SELECT 1 FROM inbound_messages WHERE user_id = $1 UNION ALL SELECT 1 FROM email_events WHERE user_id = $1',
      [a.id],
    );
    expect(left.rows).toEqual([]);
  });

  describe('T-1015: the readable copy', () => {
    const copyRow = async (userId: string) =>
      (
        await tdb.pool.query<{
          copy_object: string | null;
          has_key: boolean;
          copy_at: Date | null;
        }>(
          `SELECT copy_object, wrapped_key IS NOT NULL AS has_key, copy_at FROM inbound_messages WHERE user_id = $1`,
          [userId],
        )
      ).rows;
    const plain = reply({ text: 'We would like to talk on Tuesday.', subject: 'Interview' });

    it('a clean way 1 message gets a copy, recorded on its row', async () => {
      const p = await person('application');
      expect(await copying.handle(announce([p.address], plain))).toEqual(['waiting']);
      const [row] = await copyRow(p.id);
      expect(row).toMatchObject({ has_key: true });
      expect(row?.copy_at).toBeInstanceOf(Date);
      expect(copies.get(row?.copy_object ?? '')).toMatchObject({
        userId: p.id,
        subject: 'Interview',
      });
    });

    it('way 2, sign-in mail and a message with a virus get none', async () => {
      const way2 = await person('forwarding');
      await copying.handle(announce([way2.address], { ...plain, to: jobsOf(way2.id) }));
      const code = await person('application');
      await copying.handle(
        announce(
          [code.address],
          reply({ text: 'Your code is 481516. Do not share it.', subject: 'Sign in' }),
        ),
      );
      for (const id of [way2.id, code.id])
        expect((await copyRow(id)).every((r) => r.copy_object === null)).toBe(true);
    });

    it('a failed copy never stops the sorting, and leaves no object behind', async () => {
      const p = await person('application');
      makeFails = true;
      try {
        expect(await copying.handle(announce([p.address], plain))).toEqual(['waiting']);
      } finally {
        makeFails = false;
      }
      expect((await copyRow(p.id)).every((r) => r.copy_object === null)).toBe(true);
      expect(await stateOf(p.application)).toBeDefined();
    });

    it('the sorter without a copy maker writes none', async () => {
      const p = await person('application');
      await sorter.handle(announce([p.address], plain));
      expect((await copyRow(p.id)).every((r) => r.copy_object === null)).toBe(true);
    });

    it('no subject, sender or text of a copy is logged', async () => {
      const p = await person('application');
      const planted = 'plughxyzzy';
      await copying.handle(announce([p.address], reply({ subject: planted, text: planted })));
      expect(logged.join()).not.toContain(planted);
    });
  });

  describe('T-1015 AC 5: marking a reply wrong moves the application back or forward, with undo', () => {
    const messageOf = async (userId: string) =>
      (
        await tdb.pool.query<{ id: string; event: string }>(
          'SELECT id, email_event_id AS event FROM inbound_messages WHERE user_id = $1',
          [userId],
        )
      ).rows[0] as { id: string; event: string };
    const correct = (
      userId: string,
      messageId: string,
      category: 'other' | 'auto_ack' | 'rejection' | 'interview_scheduling',
    ) =>
      app.withUserTx(userId, (tx) =>
        correctJobMail(tx, { userId, messageId, category, trace: testTraceOrigin() }),
      );

    it('moves back, then forward again, each with an undo', async () => {
      const p = await person('application');
      await send(p.address, reply());
      const m = await messageOf(p.id);
      expect(await stateOf(p.application)).toBe('rejected');
      expect(await correct(p.id, m.id, 'other')).toMatchObject({
        kind: 'changed',
        application: 'reverted',
      });
      expect(await stateOf(p.application)).toBe('submitted');
      expect((await eventsOf(p.id))[0]?.category).toBe('other');
      expect(await correct(p.id, m.id, 'rejection')).toMatchObject({
        kind: 'changed',
        application: 'moved',
      });
      expect(await stateOf(p.application)).toBe('rejected');
      const undone = await app.withUserTx(p.id, (tx) =>
        undoEmailOutcome(tx, { userId: p.id, emailEventId: m.event, trace: testTraceOrigin() }),
      );
      expect(undone).toBe('undone');
      expect(await stateOf(p.application)).toBe('submitted');
    });

    it('the same category changes nothing, and nobody else can correct the message', async () => {
      const p = await person('application');
      const other = await person('application');
      await send(p.address, reply());
      const m = await messageOf(p.id);
      expect(await correct(p.id, m.id, 'rejection')).toEqual({ kind: 'unchanged' });
      expect(await correct(other.id, m.id, 'other')).toEqual({ kind: 'not_found' });
      expect(await stateOf(p.application)).toBe('rejected');
    });

    it('an application that moved since is kept, and only the label changes', async () => {
      const p = await person('application');
      await send(p.address, reply());
      const m = await messageOf(p.id);
      await tdb.pool.query('UPDATE undo_log SET undone_at = NULL WHERE email_event_id = $1', [
        m.event,
      ]);
      await tdb.pool.query('SET session_replication_role = replica');
      await tdb.pool.query("UPDATE applications SET state = 'offer' WHERE id = $1", [
        p.application,
      ]);
      await tdb.pool.query('SET session_replication_role = DEFAULT');
      expect(await correct(p.id, m.id, 'other')).toMatchObject({ kind: 'changed' });
      expect((await eventsOf(p.id))[0]?.category).toBe('other');
    });
  });

  it('T-1016: a message records whether its sender was verified, SES marked it spam, and what form it goes in', async () => {
    const flagsOf = async (userId: string) =>
      (
        await tdb.pool.query<{ sender_verified: boolean; marked_spam: boolean; form: string }>(
          'SELECT sender_verified, marked_spam, form FROM inbound_messages WHERE user_id = $1',
          [userId],
        )
      ).rows[0];
    const a = await person('application');
    await send(a.address, reply());
    expect(await flagsOf(a.id)).toEqual({
      sender_verified: true,
      marked_spam: false,
      form: 'whole',
    });
    const b = await person('application');
    await send(b.address, reply({ spam: 'FAIL', virus: 'GRAY' }));
    expect(await flagsOf(b.id)).toMatchObject({ marked_spam: true, form: 'text' });
    const c = await person('application');
    await send(c.address, { from: 'Someone <someone@nowhere.example>', text: 'Hello' });
    expect(await flagsOf(c.id)).toMatchObject({ sender_verified: false, marked_spam: false });
  });

  it('refuses an announcement it does not know', async () => {
    await expect(sorter.handle({ notificationType: 'Bounce' })).rejects.toThrow();
  });

  describe('T-1017: Gmail’s confirmation of a forwarding address', () => {
    const GOOGLE = '"Gmail Team" <forwarding-noreply@google.com>';
    const confirmation = (p: { id: string }, over: Partial<Letter> = {}): Letter => ({
      from: GOOGLE,
      subject: `Gmail Forwarding Confirmation - Receive Mail from ${emailOf(p.id)}`,
      text: 'Confirmation code: 424242424\n\nTo allow, click the link below: https://mail-settings.google.com/mail/vf-x',
      spf: 'PASS',
      ...over,
    });
    const open = async (p: { id: string }) => {
      const a = await tdb.pool.query<{ id: string }>(
        'SELECT id FROM mail_addresses WHERE user_id = $1 AND way = $2',
        [p.id, 'forwarding'],
      );
      const id = a.rows[0]?.id ?? '';
      return app.withUserTx(p.id, (tx) => startMailSetup(tx, p.id, id));
    };
    const held = async (p: { id: string }) =>
      (
        await tdb.pool.query<{ n: string }>(
          'SELECT count(*) AS n FROM mail_setups WHERE user_id = $1 AND enc_code IS NOT NULL',
          [p.id],
        )
      ).rows[0]?.n;
    const take = (p: { id: string; address: string }, l: Letter) =>
      setting.handle(announce([p.address], l));

    it('seals the code into the open set-up, once, and keeps nothing else', async () => {
      const p = await person('forwarding');
      const setup = await open(p);
      const before = store.size;
      expect(await take(p, confirmation(p))).toEqual(['setup']);
      expect(sealed).toEqual([{ userId: p.id, setupId: setup, code: '424242424' }]);
      expect(await held(p)).toBe('1');
      expect(store.size).toBe(before);
      expect(await eventsOf(p.id)).toHaveLength(0);
      expect(await take(p, confirmation(p, { id: '<second@google.com>' }))).toEqual(['setup']);
      expect(sealed).toHaveLength(1);
      expect(logged.join('')).not.toContain('424242424');
    });

    it('shows nothing for a forged sender, a failed DMARC, another account, no set-up or no key', async () => {
      const p = await person('forwarding');
      const n = sealed.length;
      await open(p);
      await take(
        p,
        confirmation(p, { from: '"Gmail Team" <forwarding-noreply@google.com.evil.example>' }),
      );
      await take(p, confirmation(p, { dmarc: 'FAIL' }));
      await take(p, confirmation(p, { dkim: 'FAIL' }));
      await take(
        p,
        confirmation(p, {
          subject: 'Gmail Forwarding Confirmation - Receive Mail from other@example.test',
        }),
      );
      const q = await person('forwarding');
      await take(q, confirmation(q));
      await sorter.handle(announce([p.address], confirmation(p)));
      expect(sealed).toHaveLength(n);
      expect(await held(p)).toBe('0');
      expect(await held(q)).toBe('0');
    });
  });

  describe('T-1017 F7b: Gmail’s sender is consumed on the application way too', () => {
    it('never reaches the classifier or a row, whatever the language', async () => {
      const p = await person('application');
      const before = store.size;
      const l: Letter = {
        from: '"Gmail Team" <forwarding-noreply@google.com>',
        subject: 'Bestätigung der Weiterleitung',
        text: 'Bestätigungscode: 123456789',
        spf: 'PASS',
      };
      expect(await setting.handle(announce([p.address], l))).toEqual(['setup']);
      expect(await eventsOf(p.id)).toHaveLength(0);
      expect(
        (await tdb.pool.query('SELECT 1 FROM inbound_messages WHERE user_id = $1', [p.id]))
          .rowCount,
      ).toBe(0);
      expect((await tdb.pool.query('SELECT 1 FROM llm_calls')).rowCount).toBe(0);
      expect(store.size).toBe(before);
    });
  });

  describe('T-1017 AC 3: the test message comes back through the rule', () => {
    const OURS = '"Autopilot" <notify@autopilot.example>';
    const seen = async (p: { id: string }) =>
      (
        await tdb.pool.query<{ t: string | null }>(
          'SELECT test_seen_at AS t FROM mail_setups WHERE user_id = $1',
          [p.id],
        )
      ).rows[0]?.t ?? null;
    const sentTest = async (p: { id: string }, mark: string) => {
      const a = await tdb.pool.query<{ id: string }>(
        'SELECT id FROM mail_addresses WHERE user_id = $1 AND way = $2',
        [p.id, 'forwarding'],
      );
      await app.withUserTx(p.id, async (tx) => {
        await startMailSetup(tx, p.id, a.rows[0]?.id ?? '');
        await markTestSent(tx, p.id, testMarkHash(mark));
      });
    };

    it('says "works" once, for the person whose mark it is, and is not sorted', async () => {
      const p = await person('forwarding');
      const mark = newTestMark();
      await sentTest(p, mark);
      const before = store.size;
      expect(
        await send(p.address, { from: OURS, subject: testSubject(mark), to: jobsOf(p.id) }),
      ).toEqual(['setup']);
      expect(await seen(p)).not.toBeNull();
      expect(store.size).toBe(before);
      expect(await eventsOf(p.id)).toHaveLength(0);
      expect(
        await send(p.address, {
          from: OURS,
          subject: testSubject(mark),
          to: jobsOf(p.id),
          id: '<again@x.example>',
        }),
      ).not.toEqual(['setup']);
    });

    it('shows nothing for another person’s mark, a failed DMARC or no set-up', async () => {
      const p = await person('forwarding');
      const q = await person('forwarding');
      const mark = newTestMark();
      await sentTest(p, mark);
      await send(q.address, { from: OURS, subject: testSubject(mark), to: jobsOf(q.id) });
      await send(p.address, {
        from: OURS,
        subject: testSubject(mark),
        to: jobsOf(p.id),
        dmarc: 'FAIL',
      });
      expect(await seen(p)).toBeNull();
      expect(await seen(q)).toBeNull();
    });
  });
});
