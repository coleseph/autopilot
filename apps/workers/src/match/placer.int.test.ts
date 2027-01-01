/**
 * T-956 part 4, the placer, on real Postgres 16: it reserves applications for matches that are
 * provisionally Auto, only for a person whose approval names the profile, under the same checks as
 * the person's own "add", and never more in a day than the approval or the profile allows.
 */
import { testTraceOrigin } from '@autopilot/contracts/testing';
import { randomUUID } from 'node:crypto';
import { SEND_APPROVAL_VERSION, type SendScope } from '@autopilot/contracts';
import {
  loadPlacementFacts,
  recordFormSchema,
  writeGrant,
  writeWithdraw,
  type DataAccessHandle,
} from '@autopilot/db';
import {
  createTestDatabase,
  DATABASE_URL,
  seedApplication,
  TEST_TERMS_FLAGS,
  type TestDatabase,
  loginDataAccess,
} from '@autopilot/db/testing';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { placeMatches } from './placer.js';

const trace = testTraceOrigin();
const NOW = new Date();

describe.skipIf(DATABASE_URL === undefined)('T-956 the placer', () => {
  let tdb: TestDatabase;
  let data: DataAccessHandle;
  let web: DataAccessHandle;
  let n = 0;

  const q = async <T extends object>(sql: string, args: unknown[] = []): Promise<T[]> =>
    (await tdb.pool.query<T>(sql, args)).rows;
  const one = async (sql: string, args: unknown[] = []): Promise<string> => {
    const id = (await q<{ id: string }>(sql, args))[0]?.id;
    if (id === undefined) throw new Error('no row');
    return id;
  };
  /** A person on the paid plan with one profile set to Auto. */
  const person = async (over: { autonomy?: string | null; dailyCap?: number } = {}) => {
    n += 1;
    const user = randomUUID();
    await q('INSERT INTO users (id, workos_user_id, email) VALUES ($1, $2, $3)', [
      user,
      `w_placer_${String(n)}`,
      `placer${String(n)}@x.test`,
    ]);
    await q(
      `INSERT INTO entitlements (user_id, plan_key, catalog_version, daily_cap, weekly_cap,
                                 voice_minutes_month, agent_drafts_week, stripe_subscription_id, source)
       VALUES ($1, 'pro', 1, 25, 100, 300, 20, $2, 'stripe')`,
      [user, `sub_test_${user}`],
    );
    const profile = await one(
      "INSERT INTO profiles (user_id, name, is_default, autonomy, daily_cap, weekly_cap, fit_threshold) VALUES ($1, 'main', true, $2, $3, 100, 50) RETURNING id",
      [user, over.autonomy === undefined ? 'auto' : over.autonomy, over.dailyCap ?? 20],
    );
    return { user, profile };
  };
  /** A job at its own company and board, with a form that was read, and this person's match. */
  const match = async (
    who: { user: string; profile: string },
    over: {
      score?: number;
      lane?: string;
      company?: string;
      form?: boolean;
      via?: null;
      reasons?: string[];
    } = {},
  ) => {
    n += 1;
    const company =
      over.company ??
      (await one('INSERT INTO companies (name, normalized_name) VALUES ($1, $1) RETURNING id', [
        `co${String(n)}`,
      ]));
    const board = await one(
      "INSERT INTO company_boards (company_id, ats, slug, confirmed_via) VALUES ($1, 'greenhouse', $2, $3) RETURNING id",
      [company, `b${String(n)}`, over.via === null ? null : 'import'],
    );
    const job = await one(
      "INSERT INTO jobs (title, company_id, board_id, external_id, terms_flags) VALUES ('Engineer', $1, $2, $3, $4::jsonb) RETURNING id",
      [company, board, `ext-${String(n)}`, JSON.stringify(TEST_TERMS_FLAGS)],
    );
    if (over.form !== false)
      await data.withSystemTx(
        { scope: 'application_runner', userId: who.user, reason: 'test', trace },
        (tx) =>
          recordFormSchema(tx, {
            jobId: job,
            ats: 'greenhouse',
            signature: `form:${String(n)}`,
            source: 'api',
            schema: { version: 1, ats: 'greenhouse', source: 'api', fields: [] },
          }),
      );
    // T-821: without a form, the posting's detail is still waiting to be read.
    else
      await q(
        `INSERT INTO posting_detail_queue (job_id, board_id, crawl_lane, host_key, detail_ref,
           listing_hash, reason, state, priority, queued_at, claim_at, lease_seq)
         SELECT j.id, j.board_id, 'ats_feed', 'greenhouse', '{"v":1,"slug":"s","id":"1"}', 'h',
                'new', 'waiting', 1, now(), now(), nextval('posting_detail_lease_seq')
           FROM jobs j WHERE j.id = $1`,
        [job],
      );
    const id = await one(
      "INSERT INTO matches (user_id, profile_id, job_id, score, lane, lane_reasons, policy_version, status) VALUES ($1, $2, $3, $4, $5, $6, 'lane-v2', 'scored') RETURNING id",
      [who.user, who.profile, job, over.score ?? 90, over.lane ?? 'auto', over.reasons ?? []],
    );
    return { id, job, company };
  };
  const approve = (who: { user: string; profile: string }, over: Partial<SendScope> = {}) =>
    web.withUserTx(who.user, (tx) =>
      writeGrant(tx, who.user, {
        approvalId: randomUUID(),
        textVersion: SEND_APPROVAL_VERSION,
        scope: {
          profileIds: [who.profile],
          dailyLimit: 10,
          minFit: 60,
          excludedCompanyIds: [],
          answerGroups: ['contact'],
          ...over,
        },
        client: 'web',
        at: new Date(),
      }),
    );
  const place = (who: { user: string; profile: string }) =>
    placeMatches(data, { userId: who.user, profileId: who.profile, now: NOW, trace });
  const reserved = (user: string) =>
    q<{ match_id: string; state: string; lane: string; actor: string; reason: string }>(
      `SELECT a.match_id, a.state, a.lane, e.actor, e.reason FROM applications a
         JOIN application_events e ON e.application_id = a.id AND e.event = 'queue'
        WHERE a.user_id = $1 ORDER BY a.created_at, a.id`,
      [user],
    );

  beforeAll(async () => {
    tdb = await createTestDatabase();
    data = await loginDataAccess(tdb, 'worker', { max: 4 });
    web = await loginDataAccess(tdb, 'app');
  });
  afterAll(async () => {
    await data.close();
    await web.close();
    await tdb.drop();
  });

  it('without the person’s approval, or once it is withdrawn, nothing is reserved', async () => {
    const who = await person();
    await match(who);
    expect(await place(who)).toEqual({ status: 'not_approved' });
    await approve(who);
    await web.withUserTx(who.user, (tx) => writeWithdraw(tx, who.user, new Date()));
    expect(await place(who)).toEqual({ status: 'not_approved' });
    expect(await reserved(who.user)).toEqual([]);
  });

  it('reserves what is provisionally Auto under its own name, best first, and once', async () => {
    const who = await person();
    const good = await match(who, { score: 80 });
    const best = await match(who, { score: 95 });
    const review = await match(who, { lane: 'one_tap' });
    await approve(who);
    expect(await place(who)).toEqual({ status: 'placed', reserved: 2, refused: 0 });
    const rows = await reserved(who.user);
    expect(rows.map((r) => r.match_id)).toEqual([best.id, good.id]);
    for (const r of rows)
      expect(r).toMatchObject({
        state: 'queued',
        lane: 'auto',
        actor: 'worker:placer',
        reason: 'lane_policy',
      });
    expect(rows.map((r) => r.match_id)).not.toContain(review.id);
    // W3 on #899: the check at the click reads these as the placer's own (`reservedBy`), which is
    // what lets it skip a weak one (send-check.int.test.ts, condition 6).
    const apps = await q<{ id: string }>('SELECT id FROM applications WHERE user_id = $1', [
      who.user,
    ]);
    for (const a of apps) {
      const facts = await web.withUserTx(who.user, (tx) =>
        loadPlacementFacts(tx, who.user, a.id, new Date(0)),
      );
      expect(facts?.reservedBy).toBe('placer');
    }
    // Each reservation starts its draft, as the person's own "add" does.
    expect(
      await q("SELECT 1 FROM outbox WHERE user_id = $1 AND topic = 'workflow.draft'", [who.user]),
    ).toHaveLength(2);
    // A second run finds both matches reserved and adds nothing.
    expect(await place(who)).toEqual({ status: 'placed', reserved: 0, refused: 0 });
    expect(await reserved(who.user)).toHaveLength(2);
  });

  it('T-956 AC 2: a weak match is never reserved and never raises a click request', async () => {
    const who = await person();
    // Below the approval's own minimum (60), and below the profile's threshold (50).
    await match(who, { score: 55 });
    await match(who, { score: 40 });
    await approve(who);
    expect(await place(who)).toEqual({ status: 'placed', reserved: 0, refused: 0 });
    expect(await reserved(who.user)).toEqual([]);
    expect(await q('SELECT 1 FROM needs_you_items WHERE user_id = $1', [who.user])).toEqual([]);
  });

  it('T-956 part 5: a match still placed by the old rules is not reserved until it is placed again', async () => {
    const who = await person();
    const old = await match(who, { score: 90 });
    await q("UPDATE matches SET policy_version = 'lane-v1' WHERE id = $1", [old.id]);
    await approve(who);
    expect(await place(who)).toEqual({ status: 'placed', reserved: 0, refused: 0 });
    expect(await reserved(who.user)).toEqual([]);
    await q("UPDATE matches SET policy_version = 'lane-v2' WHERE id = $1", [old.id]);
    expect(await place(who)).toEqual({ status: 'placed', reserved: 1, refused: 0 });
  });

  it('T-853 D4: with no saved pace on the profile or the account, the placer takes nothing and Auto stays off', async () => {
    const who = await person({ autonomy: null });
    await match(who);
    await approve(who);
    expect(await place(who)).toEqual({ status: 'placed', reserved: 0, refused: 0 });
    expect(await reserved(who.user)).toEqual([]);
    // Neither the profile nor the account has a pace saved.
    const pace = await q(
      'SELECT p.autonomy, us.default_autonomy FROM profiles p LEFT JOIN user_settings us ON us.user_id = p.user_id WHERE p.id = $1',
      [who.profile],
    );
    expect(pace).toEqual([{ autonomy: null, default_autonomy: null }]);
  });

  it('a profile the person reviews or applies by hand, and one outside the approval, are left to them', async () => {
    const reviewer = await person({ autonomy: 'one_tap' });
    await match(reviewer);
    await approve(reviewer);
    expect(await place(reviewer)).toEqual({ status: 'placed', reserved: 0, refused: 0 });
    const other = await one(
      "INSERT INTO profiles (user_id, name, autonomy, daily_cap, weekly_cap, fit_threshold) VALUES ($1, 'second', 'auto', 20, 100, 50) RETURNING id",
      [reviewer.user],
    );
    await match({ user: reviewer.user, profile: other });
    expect(await place({ user: reviewer.user, profile: other })).toEqual({
      status: 'not_approved',
    });
    expect(await reserved(reviewer.user)).toEqual([]);
  });

  it('W2 on #939: the approval’s daily limit is the person’s, across every profile it names', async () => {
    const who = await person();
    const second = {
      user: who.user,
      profile: await one(
        "INSERT INTO profiles (user_id, name, autonomy, daily_cap, weekly_cap, fit_threshold) VALUES ($1, 'second', 'auto', 20, 100, 50) RETURNING id",
        [who.user],
      ),
    };
    for (const p of [who, who, second, second, second]) await match(p);
    await approve(who, { profileIds: [who.profile, second.profile], dailyLimit: 3 });
    expect(await place(who)).toEqual({ status: 'placed', reserved: 2, refused: 0 });
    // Two of the person's three are used: the second profile gets one, not three more.
    expect(await place(second)).toEqual({ status: 'placed', reserved: 1, refused: 0 });
    expect(await place(second)).toEqual({ status: 'placed', reserved: 0, refused: 0 });
    expect(await reserved(who.user)).toHaveLength(3);
  });

  it('T-1010 AC 5: reserves no more than the places left after what the person sent themselves', async () => {
    const who = await person();
    for (let i = 0; i < 4; i += 1) await match(who);
    await approve(who, { dailyLimit: 5 });
    // Three sent by the person today (on the employer's page or by one press), one yesterday.
    for (const submittedAt of [NOW, NOW, NOW, new Date(NOW.getTime() - 2 * 86_400_000)])
      await seedApplication(tdb.pool, { userId: who.user, state: 'submitted', submittedAt });
    expect(await place(who)).toEqual({ status: 'placed', reserved: 2, refused: 0 });
    expect(await place(who)).toEqual({ status: 'placed', reserved: 0, refused: 0 });
    expect(await reserved(who.user)).toHaveLength(2);
  });

  it('W2 on #939: a match that first asks the person something never takes a send’s place', async () => {
    const who = await person();
    // The better fit has an unanswered eligibility question; the other can go as it is.
    const asks = await match(who, { score: 99, reasons: ['knockout'] });
    const sends = await match(who, { score: 70 });
    await approve(who, { dailyLimit: 1 });
    expect(await place(who)).toEqual({ status: 'placed', reserved: 1, refused: 0 });
    expect((await reserved(who.user)).map((r) => r.match_id)).toEqual([sends.id]);
    // With room left the asking match is reserved too: the person answers once and it goes on.
    const roomy = await person();
    const ask2 = await match(roomy, { score: 99, reasons: ['knockout'] });
    const send2 = await match(roomy, { score: 70 });
    await approve(roomy);
    expect(await place(roomy)).toEqual({ status: 'placed', reserved: 2, refused: 0 });
    expect((await reserved(roomy.user)).map((r) => r.match_id)).toEqual([send2.id, ask2.id]);
    expect(asks.id).not.toBe(ask2.id);
  });

  it('holds to the approval’s daily limit, the company cooldown, the excluded companies and an unread form', async () => {
    const who = await person();
    const first = await match(who, { score: 99 });
    // The same company again within the cooldown, an excluded company and a form not read yet.
    await match(who, { score: 98, company: first.company });
    const excluded = await match(who, { score: 97 });
    await match(who, { score: 96, form: false });
    const second = await match(who, { score: 95 });
    await match(who, { score: 94 });
    // T-894: a board nobody confirmed, although this person added it, is never taken for them.
    const own = await match(who, { score: 100, via: null });
    await q(
      'INSERT INTO user_boards (user_id, board_id) SELECT $1, board_id FROM jobs WHERE id = $2',
      [who.user, own.job],
    );
    await approve(who, { dailyLimit: 2, excludedCompanyIds: [excluded.company] });
    expect(await place(who)).toEqual({ status: 'placed', reserved: 2, refused: 2 });
    expect((await reserved(who.user)).map((r) => r.match_id)).toEqual([first.id, second.id]);
    // Today's limit is used up: the next run reserves nothing more.
    expect(await place(who)).toEqual({ status: 'placed', reserved: 0, refused: 0 });
  });

  it('T-894 D4: a same-named company of an excluded one is not reserved either', async () => {
    const who = await person();
    const excluded = await match(who, { score: 97 });
    const name = await one('SELECT normalized_name AS id FROM companies WHERE id = $1', [
      excluded.company,
    ]);
    const twin = await one(
      'INSERT INTO companies (name, normalized_name) VALUES ($1, $1) RETURNING id',
      [name],
    );
    await match(who, { score: 96, company: twin });
    const other = await match(who, { score: 95 });
    await approve(who, { excludedCompanyIds: [excluded.company] });
    expect(await place(who)).toEqual({ status: 'placed', reserved: 1, refused: 0 });
    expect((await reserved(who.user)).map((r) => r.match_id)).toEqual([other.id]);
  });

  it('two runs at once reserve a role once', async () => {
    const who = await person();
    await match(who);
    await approve(who);
    const both = await Promise.all([place(who), place(who)]);
    expect(both.map((r) => (r.status === 'placed' ? r.reserved : -1)).sort()).toEqual([0, 1]);
    expect(await reserved(who.user)).toHaveLength(1);
  });
});
