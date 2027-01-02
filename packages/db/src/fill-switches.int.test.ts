/**
 * T-754 part 2 (docs/design/T-754.md section 5, D14, D15): the fill switch and the fill terms in a
 * real Postgres with deployed-shaped logins. W2's build condition 5: fill_switches has a stated
 * policy (definers only) and a default-deny test.
 */
import { randomUUID } from 'node:crypto';
import { sql } from 'drizzle-orm';
import { testTraceOrigin } from '@autopilot/contracts/testing';
import { PERSON_SENDS_SYSTEMS, type FillTermsEntry } from '@autopilot/contracts';
import { entryContentHash, fillEntryContentHash, TERMS_REGISTER } from '@autopilot/core';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Database } from './client.js';
import {
  closeFillSwitch,
  fillAnswerOrClosed,
  fillSwitchAllows,
  FILL_CLOSED,
  FILL_MONITOR_ACTOR,
  listFillSwitches,
  recordFillPilot,
  setFillSwitch,
} from './fill-switches.js';
import { sendRouteAllows, setDeployedCommit, setSendPilotOwner } from './send-routes.js';
import { withStaffTx } from './support.js';
import { listActiveTermsConfirmations } from './terms-confirmations.js';
import { withGlobalReadTx, withOpsTx, withSystemTx, withUserTx } from './tx.js';
import {
  createTestDatabase,
  DATABASE_URL,
  loginDatabase,
  type TestDatabase,
} from './__tests__/db.js';

const TODAY = '2027-01-10';
const entry = (over: Partial<FillTermsEntry> = {}): FillTermsEntry => ({
  system: 'workable',
  verdict: 'fill_allowed',
  termsUrl: 'https://www.workable.com/terms',
  readOn: '2027-01-02',
  readBy: 'cole',
  rereadBy: '2027-06-30',
  needs: 'owner',
  ...over,
});
const WORKABLE = entry();
const WORKDAY = entry({
  system: 'workday',
  termsUrl: 'https://www.workday.com/terms',
  needs: 'counsel',
});
const REGISTER = { version: 'fill-terms-v1', entries: [WORKABLE, WORKDAY] };
const SOURCE = { register: REGISTER, today: TODAY, earlySavingDecided: true };

async function code(p: Promise<unknown>): Promise<string> {
  try {
    await p;
    return 'ok';
  } catch (err) {
    const e = err as { code?: string; cause?: { code?: string }; message?: string };
    return e.cause?.code ?? e.code ?? e.message ?? 'error';
  }
}

describe.skipIf(DATABASE_URL === undefined)('T-754 fill switches (database)', () => {
  let tdb: TestDatabase;
  let app: Database;
  let ops: Database;
  let support: Database;
  let worker: Database;
  const cole = randomUUID();
  const other = randomUUID();
  const staffIds: Record<string, string> = {};
  let ownerConfirmation = '';
  const staff = `support:${randomUUID()}`;
  const trace = () => testTraceOrigin().traceId;
  const asOps = <T>(fn: Parameters<typeof withOpsTx<T>>[2]) =>
    withOpsTx(ops, { reason: 'fill pilot', trace: testTraceOrigin() }, fn);
  const allows = (userId: string, system: (typeof PERSON_SENDS_SYSTEMS)[number] = 'workable') =>
    withUserTx(app, userId, (tx) => fillSwitchAllows(tx, system, SOURCE));
  const open = (
    system: (typeof PERSON_SENDS_SYSTEMS)[number],
    audience: 'nobody' | 'owner' | 'everyone',
    source: Parameters<typeof setFillSwitch>[2] = SOURCE,
  ) =>
    asOps((tx) => setFillSwitch(tx, { system, audience, actor: staff, traceId: trace() }, source));
  const pilot = (
    system: (typeof PERSON_SENDS_SYSTEMS)[number],
    result: 'passed' | 'blocked' | 'tagged' | 'unclear' = 'passed',
  ) => asOps((tx) => recordFillPilot(tx, { system, result, actor: staff, traceId: trace() }));
  const confirm = (who: string, e: FillTermsEntry, capacity: 'owner' | 'counsel') =>
    withStaffTx(support, { traceId: 'trace-t' }, (tx) =>
      tx.confirmFillTerms(staffIds[who] ?? '', {
        system: e.system,
        entryHash: fillEntryContentHash(e),
        registerVersion: 'fill-terms-v1',
        capacity,
        evidence: 'Read the page and agree.',
      }),
    );
  const row = async (system: string) =>
    (
      await tdb.pool.query<{ audience: string; closed_reason: string | null }>(
        'SELECT audience, closed_reason FROM fill_switches WHERE system = $1',
        [system],
      )
    ).rows[0];

  beforeAll(async () => {
    tdb = await createTestDatabase();
    app = await loginDatabase(tdb, 'app');
    ops = await loginDatabase(tdb, 'ops');
    support = await loginDatabase(tdb, 'support');
    worker = await loginDatabase(tdb, 'worker');
    await tdb.pool.query(
      `INSERT INTO users (id, workos_user_id, email)
       VALUES ($1, 'wos_cole', 'cole@example.test'), ($2, 'wos_other', 'other@example.test')`,
      [cole, other],
    );
    for (const name of ['owner', 'lawyer']) {
      const r = await tdb.pool.query<{ id: string }>(
        "INSERT INTO staff_users (auth_subject, email, role, terms_confirmer) VALUES ($1,$2,'admin',true) RETURNING id",
        [`sub-${name}`, `${name}@corp.test`],
      );
      staffIds[name] = r.rows[0]?.id ?? '';
      await tdb.pool.query(
        "INSERT INTO staff_security_keys (staff_user_id, credential_id, public_key, aaguid, transports) VALUES ($1,$2,'pk','00000000-0000-4000-8000-000000000001',ARRAY['usb'])",
        [staffIds[name], `cred-${name}`],
      );
    }
  });
  afterAll(async () => {
    await tdb.drop();
  });

  it('a migrated database has every switch at nobody, no result and no fill confirmation', async () => {
    const rows = await tdb.pool.query<{ system: string; audience: string }>(
      'SELECT system, audience FROM fill_switches ORDER BY system',
    );
    expect(rows.rows.map((r) => r.system)).toEqual([...PERSON_SENDS_SYSTEMS].sort());
    expect(new Set(rows.rows.map((r) => r.audience))).toEqual(new Set(['nobody']));
    const n = await tdb.pool.query<{ n: string }>('SELECT count(*) AS n FROM fill_pilot_results');
    expect(n.rows[0]?.n).toBe('0');
    const c = await tdb.pool.query<{ n: string }>(
      "SELECT count(*) AS n FROM submission_terms_confirmations WHERE subject = 'fill'",
    );
    expect(c.rows[0]?.n).toBe('0');
  });

  it('default deny (W2 condition 5): no login role reads or writes the tables directly', async () => {
    for (const db of [app, ops, support, worker])
      for (const q of [
        'SELECT * FROM fill_switches',
        "UPDATE fill_switches SET audience = 'everyone'",
        "INSERT INTO fill_pilot_results (system, result, recorded_by, trace_id) VALUES ('workable','passed','x','t')",
        'SELECT * FROM fill_pilot_results',
      ])
        expect(await code(db.execute(sql.raw(q)))).toBe('42501');
    // The policy: RLS on and forced, one policy, for the definers' owner only.
    const pol = await tdb.pool.query<{ tablename: string; roles: string }>(
      "SELECT tablename, roles::text FROM pg_policies WHERE tablename IN ('fill_switches','fill_pilot_results') ORDER BY 1",
    );
    expect(pol.rows).toEqual([
      { tablename: 'fill_pilot_results', roles: '{autopilot_migrator}' },
      { tablename: 'fill_switches', roles: '{autopilot_migrator}' },
    ]);
    const forced = await tdb.pool.query<{ n: string }>(
      "SELECT count(*) AS n FROM pg_class WHERE relname IN ('fill_switches','fill_pilot_results') AND relrowsecurity AND relforcerowsecurity",
    );
    expect(forced.rows[0]?.n).toBe('2');
  });

  it('with every switch at nobody, nobody is filled for, on any system', async () => {
    for (const system of PERSON_SENDS_SYSTEMS) {
      expect(await allows(cole, system)).toEqual(FILL_CLOSED);
      expect(await allows(other, system)).toEqual(FILL_CLOSED);
    }
  });

  it('an unreadable switch is off', async () => {
    expect(await fillAnswerOrClosed(() => Promise.reject(new Error('db down')))).toEqual(
      FILL_CLOSED,
    );
    expect(await code(allows(cole, 'greenhouse' as never))).toBe('unknown person-sends system');
  });

  it('no switch opens while the early-saving card is unanswered (the condition still holds in code)', async () => {
    // cole answered on 2027-01-01, so the shipped constant is true; the check itself stays tested.
    const shipped = { register: REGISTER, today: TODAY, earlySavingDecided: false };
    expect(await code(open('workable', 'owner', shipped))).toContain('early-saving card');
    expect(await code(open('workable', 'everyone', shipped))).toContain('early-saving card');
    expect((await row('workable'))?.audience).toBe('nobody');
  });

  it('with the shipped register, which is empty, no switch opens even after the card', async () => {
    const shippedRegister = { today: TODAY, earlySavingDecided: true };
    for (const system of PERSON_SENDS_SYSTEMS)
      expect(await code(open(system, 'owner', shippedRegister))).toContain('fill_terms_unread');
  });

  it('opening needs a confirmation, a pilot owner and a passed own-account result, each in turn', async () => {
    expect(await code(open('workable', 'owner'))).toContain('fill_terms_unconfirmed');
    ownerConfirmation = await confirm('owner', WORKABLE, 'owner');
    // The definer is the second wall: called without the code's checks it refuses on its own.
    const direct = (audience: string, hash: string | null) =>
      asOps((tx) =>
        tx.execute(
          sql`SELECT app_set_fill_switch('workable', ${audience}, ${hash}, ${staff.slice(8)}::uuid, ${trace()})`,
        ),
      );
    expect(await code(direct('owner', null))).toBe('22023');
    expect(await code(direct('owner', 'f'.repeat(64)))).toBe('23514');
    expect(await code(open('workable', 'owner'))).toBe('23514'); // no pilot owner
    await asOps((tx) => setSendPilotOwner(tx, { userId: cole, actor: staff, traceId: trace() }));
    expect(await code(open('workable', 'owner'))).toBe('23514'); // no own-account result
    await pilot('workable', 'unclear');
    expect(await code(open('workable', 'owner'))).toBe('23514');
    await pilot('workable', 'passed');
    expect(await code(open('workable', 'owner'))).toBe('ok');
    expect(await allows(cole)).toEqual({ allowed: true });
    expect(await allows(other)).toEqual(FILL_CLOSED);
    expect(await allows(cole, 'smartrecruiters')).toEqual(FILL_CLOSED);
  });

  it('an open fill switch is never permission to send', async () => {
    for (const ats of ['greenhouse', 'lever', 'ashby'] as const)
      for (const route of ['extension', 'runner'] as const)
        expect(await withUserTx(app, cole, (tx) => sendRouteAllows(tx, ats, route))).toMatchObject({
          allowed: false,
        });
    const routes = await tdb.pool.query<{ n: string }>(
      "SELECT count(*) AS n FROM send_routes WHERE audience <> 'nobody'",
    );
    expect(routes.rows[0]?.n).toBe('0');
  });

  it('a fill confirmation is not a send confirmation, and the other way round', async () => {
    const send = await withGlobalReadTx(app, (tx) => listActiveTermsConfirmations(tx));
    expect(send).toEqual([]);
    // A send confirmation of the send register's Workable entry opens nothing here.
    const sendEntry = TERMS_REGISTER.find((e) => e.system === 'workable');
    if (sendEntry === undefined) throw new Error('no send entry');
    await withStaffTx(support, { traceId: 'trace-t' }, (tx) =>
      tx.confirmTerms(staffIds['lawyer'] ?? '', {
        system: 'workable',
        employer: null,
        entryHash: entryContentHash(sendEntry),
        registerVersion: 'terms-v1',
        capacity: 'counsel',
        evidence: 'About sending.',
      }),
    );
    expect(await code(open('workable', 'everyone'))).toContain('fill_terms_need_counsel');
    expect(await withGlobalReadTx(app, (tx) => listActiveTermsConfirmations(tx))).toHaveLength(1);
  });

  it('everyone needs counsel and a deployed commit', async () => {
    // One live confirmation per entry: counsel's takes the place of the owner's, and serves both.
    expect(await code(confirm('lawyer', WORKABLE, 'counsel'))).toBe('23505');
    await withStaffTx(support, { traceId: 'trace-t' }, (tx) =>
      tx.withdrawTerms(staffIds['owner'] ?? '', ownerConfirmation),
    );
    expect(await allows(cole)).toEqual({ allowed: false, refusal: 'fill_terms_unconfirmed' });
    await confirm('lawyer', WORKABLE, 'counsel');
    expect(await allows(cole)).toEqual({ allowed: true });
    expect(await code(open('workable', 'everyone'))).toBe('23514'); // no deployed commit
    await setDeployedCommit(tdb.pool, 'a'.repeat(40));
    expect(await code(open('workable', 'everyone'))).toBe('ok');
    expect(await allows(other)).toEqual({ allowed: true });
  });

  it("Workday is not opened by the owner's confirmation, for any audience", async () => {
    await pilot('workday');
    const ownerOnly = { ...SOURCE, register: { ...REGISTER, entries: [WORKABLE, WORKDAY] } };
    await confirm('owner', WORKDAY, 'owner');
    expect(await code(open('workday', 'owner', ownerOnly))).toContain('fill_terms_need_counsel');
    // The definer refuses too when the code's check is skipped.
    const direct = asOps((tx) =>
      tx.execute(
        sql`SELECT app_set_fill_switch('workday', 'owner', ${fillEntryContentHash(WORKDAY)}, ${staff.slice(8)}::uuid, ${trace()})`,
      ),
    );
    expect(await code(direct)).toBe('23514');
    expect((await row('workday'))?.audience).toBe('nobody');
  });

  it('an entry edited after the switch opened, or past its re-read date, stops filling at once', async () => {
    const edited = { ...SOURCE, register: { ...REGISTER, entries: [entry({ needs: 'counsel' })] } };
    expect(await withUserTx(app, cole, (tx) => fillSwitchAllows(tx, 'workable', edited))).toEqual({
      allowed: false,
      refusal: 'fill_terms_unconfirmed',
    });
    const late = { ...SOURCE, today: '2027-07-01' };
    expect(await withUserTx(app, cole, (tx) => fillSwitchAllows(tx, 'workable', late))).toEqual({
      allowed: false,
      refusal: 'fill_terms_expired',
    });
    const barred = {
      ...SOURCE,
      register: { ...REGISTER, entries: [entry({ verdict: 'fill_barred' })] },
    };
    expect(await withUserTx(app, cole, (tx) => fillSwitchAllows(tx, 'workable', barred))).toEqual({
      allowed: false,
      refusal: 'fill_terms_barred',
    });
  });

  it('the monitor closes a switch, audited with actor system (W2 condition 6), and results before the close no longer count', async () => {
    expect(
      await code(
        withSystemTx(
          worker,
          { scope: 'send_health', reason: 'close a fill switch', trace: testTraceOrigin() },
          (tx) =>
            closeFillSwitch(tx, {
              system: 'workable',
              reason: 'block_page',
              actor: FILL_MONITOR_ACTOR,
              traceId: trace(),
            }),
        ),
      ),
    ).toBe('ok');
    expect(await row('workable')).toEqual({ audience: 'nobody', closed_reason: 'block_page' });
    expect(await allows(cole)).toEqual(FILL_CLOSED);
    const audit = await tdb.pool.query<{ actor: string; reason: string }>(
      "SELECT actor, reason FROM audit_events WHERE action = 'fill.switch_closed'",
    );
    expect(audit.rows).toEqual([{ actor: 'system:fill_monitor', reason: 'block_page' }]);
    // Reopening needs a new own-account result.
    expect(await code(open('workable', 'owner'))).toBe('23514');
    await pilot('workable', 'blocked');
    expect(await code(open('workable', 'owner'))).toBe('23514');
    await pilot('workable', 'passed');
    expect(await code(open('workable', 'owner'))).toBe('ok');
  });

  it('a change of pilot owner leaves an open switch allowing nobody', async () => {
    expect(await allows(cole)).toEqual({ allowed: true });
    await asOps((tx) => setSendPilotOwner(tx, { userId: other, actor: staff, traceId: trace() }));
    expect(await allows(cole)).toEqual(FILL_CLOSED);
    expect(await allows(other)).toEqual(FILL_CLOSED);
  });

  it('every change is audited, and the admin list is read only', async () => {
    const actions = await tdb.pool.query<{ action: string; n: string }>(
      "SELECT action, count(*) AS n FROM audit_events WHERE action LIKE 'fill.%' GROUP BY action ORDER BY action",
    );
    expect(actions.rows.map((r) => r.action)).toEqual([
      'fill.pilot_recorded',
      'fill.switch_changed',
      'fill.switch_closed',
    ]);
    const list = await asOps((tx) => listFillSwitches(tx, { actor: staff, traceId: trace() }));
    expect(list.map((s) => s.system)).toEqual([...PERSON_SENDS_SYSTEMS].sort());
    expect(list.find((s) => s.system === 'workable')).toMatchObject({
      audience: 'owner',
      closedReason: 'block_page',
      pilotPassed: true,
    });
    // The app and worker roles cannot open, record or list.
    for (const db of [app, worker, support]) {
      expect(
        await code(
          db.execute(sql`SELECT app_set_fill_switch('workable','everyone',NULL,${cole}::uuid,'t')`),
        ),
      ).toBe('42501');
      expect(
        await code(
          db.execute(sql`SELECT app_record_fill_pilot('workable','passed',${cole}::uuid,'t')`),
        ),
      ).toBe('42501');
    }
    expect(
      await code(
        app.execute(
          sql`SELECT app_close_fill_switch('workable','operator','system:fill_monitor','t')`,
        ),
      ),
    ).toBe('42501');
  });
  it('the support console reads the switches only as a confirmer or an admin, and cannot change one', async () => {
    const read = (who: string) =>
      withStaffTx(support, { traceId: 'trace-t' }, (tx) => tx.listFillSwitches(who));
    const seen = await read(staffIds['owner'] ?? '');
    expect(seen.map((s) => s.system)).toEqual([...PERSON_SENDS_SYSTEMS].sort());
    expect(await code(read(randomUUID()))).toBe('42501');
    // The support login has no path to the table itself, and no function that writes it.
    expect(await code(support.execute(sql`SELECT * FROM fill_switches`))).toBe('42501');
    expect(await code(support.execute(sql`UPDATE fill_switches SET audience = 'everyone'`))).toBe(
      '42501',
    );
    for (const db of [app, worker, ops]) {
      expect(
        await code(db.execute(sql`SELECT * FROM staff_fill_switches(${randomUUID()}::uuid)`)),
      ).toBe('42501');
    }
  });
});
