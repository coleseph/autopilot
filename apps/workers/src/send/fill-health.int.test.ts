/**
 * T-754 D16 (W2's build condition 6): the `send.fill_health` job closes a fill switch at the first
 * block page and at the owner's second visible check, leaves a quiet or closed switch alone, writes
 * the audit event as `system:fill_monitor`, and logs the event the alarm counts. Real Postgres; the
 * switch is opened through the test-only helper and no page is opened anywhere.
 */
import { randomUUID } from 'node:crypto';
import type { FillTermsEntry } from '@autopilot/contracts';
import type { DataAccess } from '@autopilot/db';
import {
  createTestDatabase,
  DATABASE_URL,
  loginDataAccess,
  openFillSwitchForOwnerForTest,
  type TestDatabase,
} from '@autopilot/db/testing';
import { createLogger } from '@autopilot/observability';
import { captureLogs, originIt } from '@autopilot/observability/testing';
import { afterAll, beforeAll, describe, expect, it as vitestIt } from 'vitest';
import { runFillHealth } from './fill-health.js';

const it = originIt(vitestIt);
const logger = (logs: ReturnType<typeof captureLogs>) =>
  createLogger({ service: 'workers', env: 'test', version: 't', destination: logs.stream });
const entry = (system: FillTermsEntry['system']): FillTermsEntry => ({
  system,
  verdict: 'fill_allowed',
  termsUrl: `https://www.${system}.example/terms`,
  readOn: '2027-01-02',
  readBy: 'cole',
  rereadBy: '2027-06-30',
  needs: 'owner',
});

describe.skipIf(DATABASE_URL === undefined)('T-754 fill health job', () => {
  let tdb: TestDatabase;
  let data: DataAccess;
  const owner = randomUUID();
  const q = async <T extends object>(text: string, values: unknown[] = []) =>
    (await tdb.pool.query<T>(text, values)).rows;
  const audience = async (system: string) =>
    (
      await q<{ audience: string; closed_reason: string | null }>(
        'SELECT audience, closed_reason FROM fill_switches WHERE system = $1',
        [system],
      )
    )[0];

  /** A session of the owner's with one fill, ended for `reason`. */
  async function session(system: string, reason: 'check' | 'blocked' | 'stopped') {
    const app =
      (
        await q<{ id: string }>(
          "INSERT INTO applications (user_id, lane, ats, state) VALUES ($1, 'manual', $2, 'queued') RETURNING id",
          [owner, system],
        )
      )[0]?.id ?? '';
    const id =
      (
        await q<{ id: string }>(
          `INSERT INTO step_fill_sessions (user_id, application_id, system, tenant, job_ref, last_press_at, ended_at, ended_reason, trace_id)
           VALUES ($1, $2, $3, 'exampleco', 'JOB', now(), now(), $4, $5) RETURNING id`,
          [owner, app, system, reason, '0af7651916cd43dd8448eb211c80319c'],
        )
      )[0]?.id ?? '';
    await q(
      `INSERT INTO step_fills (user_id, session_id, step_no, filled, had_value, yours, never_filled, trace_id)
       VALUES ($1, $2, 1, 2, 0, 0, 0, $3)`,
      [owner, id, '0af7651916cd43dd8448eb211c80319c'],
    );
    if (reason !== 'stopped')
      await q('INSERT INTO step_fill_checks (application_id, user_id, kind) VALUES ($1, $2, $3)', [
        app,
        owner,
        reason,
      ]);
  }

  beforeAll(async () => {
    tdb = await createTestDatabase();
    data = await loginDataAccess(tdb, 'worker', { max: 2 });
    await q("INSERT INTO users (id, workos_user_id, email) VALUES ($1, 'w_o', 'o@x.test')", [
      owner,
    ]);
    for (const system of ['workable', 'smartrecruiters', 'paylocity'] as const)
      await openFillSwitchForOwnerForTest(tdb, {
        entry: entry(system),
        registerVersion: 'fill-terms-v1',
        owner,
      });
  });
  afterAll(async () => {
    await data.close();
    await tdb.drop();
  });

  it('T-754 AC 5: a block page closes the switch; one check and a quiet system do not', async () => {
    await session('workable', 'blocked');
    await session('smartrecruiters', 'check');
    await session('paylocity', 'stopped');
    const logs = captureLogs();
    const log = logger(logs);
    const summary = await runFillHealth({ data, log });
    expect(summary).toMatchObject({
      workable: 'close',
      smartrecruiters: 'keep',
      paylocity: 'keep',
      workday: 'keep',
    });
    expect(await audience('workable')).toEqual({ audience: 'nobody', closed_reason: 'block_page' });
    expect((await audience('smartrecruiters'))?.audience).toBe('owner');
    const closed = logs.lines().filter((e) => e['event'] === 'fill.switch_closed');
    expect(closed).toHaveLength(1);
    expect(closed[0]).toMatchObject({ route: 'fill:workable', outcome: 'block_page' });
    const audit = await q<{ actor: string }>(
      "SELECT actor FROM audit_events WHERE action = 'fill.switch_closed'",
    );
    expect(audit).toEqual([{ actor: 'system:fill_monitor' }]);
  });

  it("T-754 AC 5: the owner's second visible check closes, and a closed switch is left alone", async () => {
    await session('smartrecruiters', 'check');
    const logs = captureLogs();
    const log = logger(logs);
    const summary = await runFillHealth({ data, log });
    expect(summary).toMatchObject({
      workable: 'keep',
      smartrecruiters: 'close',
      paylocity: 'keep',
    });
    expect(await audience('smartrecruiters')).toEqual({
      audience: 'nobody',
      closed_reason: 'checks_owner',
    });
    // Nothing reopens: a third run changes nothing and logs no close.
    const again = captureLogs();
    await runFillHealth({
      data,
      log: logger(again),
    });
    expect(again.lines().filter((e) => e['event'] === 'fill.switch_closed')).toEqual([]);
    expect((await audience('paylocity'))?.audience).toBe('owner');
  });
});
