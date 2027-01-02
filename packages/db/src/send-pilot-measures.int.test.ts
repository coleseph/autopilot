/**
 * T-759 AC 8: what a watched runner attempt cost, against real Postgres. The minutes come from the
 * attempt's own times and the check from the runner's report; the operator gives the image size.
 * The row names no person and no employer, and the gate that opens a route does not read it.
 */
import { randomUUID } from 'node:crypto';
import { beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { recordPilotMeasure } from './send-routes.js';
import { withUserTx } from './tx.js';
import { DATABASE_URL, loginDatabase, seedApplication } from './__tests__/db.js';
import { type Database } from './client.js';
import { sendPilotWorld } from './__tests__/send-pilot-world.js';

const IMAGE = 1_234_567_890;

describe.skipIf(DATABASE_URL === undefined)('T-759 pilot measures', () => {
  const w = sendPilotWorld();
  const {
    cole,
    other,
    staff,
    trace,
    ops,
    code,
    settledAttempt,
    setOwner,
    complete,
    open,
    route,
    allows,
  } = w;
  let db: Database;
  beforeAll(async () => {
    db = await loginDatabase(w.tdb(), 'app');
  });
  beforeEach(async () => {
    await setOwner(cole);
  });

  const measure = (attemptId: string, imageBytes = IMAGE) =>
    ops((tx) => recordPilotMeasure(tx, { attemptId, imageBytes, actor: staff, traceId: trace() }));
  /** A runner attempt of `userId` that began `minutes` before it ended, or has not ended. */
  async function attempt(o: {
    readonly minutes: number;
    readonly challenge?: string;
    readonly host?: string;
    readonly ended?: boolean;
  }): Promise<string> {
    const applicationId = await seedApplication(w.pool(), {
      userId: cole,
      state: 'queued',
      lane: 'auto',
    });
    const id = randomUUID();
    const ended = o.ended !== false;
    await w.pool().query(
      `INSERT INTO auto_attempts (id, user_id, application_id, token_hash, target_host, state, result, created_at, settled_at, expires_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7::jsonb, now() - make_interval(secs => $8), $9, now() + interval '15 minutes')`,
      [
        id,
        cole,
        applicationId,
        'c'.repeat(64),
        o.host ?? 'boards.greenhouse.io',
        ended ? 'settled' : 'issued',
        ended
          ? JSON.stringify(
              o.challenge === undefined
                ? { outcome: 'submitted', challenge: null }
                : { outcome: 'challenge', challenge: o.challenge },
            )
          : null,
        o.minutes * 60,
        ended ? new Date() : null,
      ],
    );
    return id;
  }
  const rows = async (attemptId: string) =>
    (
      await w
        .pool()
        .query('SELECT * FROM send_pilot_run_measures WHERE attempt_id = $1', [attemptId])
    ).rows as Record<string, unknown>[];

  it('T-759 AC 8: the pilot record holds minutes, image size and the check met per attempt, without personal data', async () => {
    const clean = await attempt({ minutes: 3.5 });
    const stopped = await attempt({
      minutes: 1.25,
      challenge: 'email_code',
      host: 'jobs.lever.co',
    });
    expect(await measure(clean)).toBe(3.5);
    expect(await measure(stopped, IMAGE + 1)).toBe(1.25);

    const [a] = await rows(clean);
    const [b] = await rows(stopped);
    expect(a).toMatchObject({
      ats: 'greenhouse',
      route: 'runner',
      runner_minutes: '3.50',
      image_bytes: String(IMAGE),
      check_met: 'none',
      recorded_by: staff,
    });
    expect(b).toMatchObject({
      ats: 'lever',
      runner_minutes: '1.25',
      image_bytes: String(IMAGE + 1),
      check_met: 'email_code',
    });
    // No column for a person, an application, an employer, a page or an answer, and no value of one.
    expect(Object.keys(a ?? {}).sort()).toEqual(
      [
        'ats',
        'attempt_id',
        'check_met',
        'id',
        'image_bytes',
        'recorded_at',
        'recorded_by',
        'route',
        'runner_minutes',
        'trace_id',
      ].sort(),
    );
    const blob = JSON.stringify([a, b]);
    for (const personal of [cole, 'cole@example.test', 'boards.greenhouse.io', 'jobs.lever.co'])
      expect(blob).not.toContain(personal);
    const audit = await w
      .pool()
      .query<{ user_id: string | null; actor: string }>(
        "SELECT user_id, actor FROM audit_events WHERE action = 'send_pilot.measure_recorded' AND target_id = $1",
        [clean],
      );
    expect(audit.rows).toEqual([{ user_id: null, actor: staff }]);
  });

  it('T-759 AC 8: one row an attempt, only for an ended runner attempt of the pilot owner, and only from an operator', async () => {
    const id = await settledAttempt(cole);
    await measure(id);
    // A second measure of the same attempt, and any change or removal, is refused.
    expect(await code(measure(id))).toBe('23505');
    expect(await code(w.pool().query('UPDATE send_pilot_run_measures SET image_bytes = 1'))).toBe(
      '23000',
    );
    expect(await code(w.pool().query('DELETE FROM send_pilot_run_measures'))).toBe('23000');

    expect(await code(measure(await settledAttempt(other)))).toBe('23514');
    const open = await attempt({ minutes: 1, ended: false });
    expect(await code(measure(open))).toBe('23514');
    const browser = await settledAttempt(cole, 'boards.greenhouse.io', true, { permit: 'none' });
    expect(await code(measure(browser))).toBe('23514');
    for (const bad of [0, -1, 1.5, 21 * 1024 ** 3])
      expect(await code(measure(await settledAttempt(cole), bad))).not.toBe('ok');

    // The signed-in person's own connection can neither write nor read the record.
    const fresh = await settledAttempt(cole);
    expect(
      await code(
        withUserTx(db, cole, (tx) =>
          recordPilotMeasure(tx, {
            attemptId: fresh,
            imageBytes: IMAGE,
            actor: staff,
            traceId: trace(),
          }),
        ),
      ),
    ).toBe('42501');
    expect(
      await code(withUserTx(db, cole, (tx) => tx.execute('SELECT 1 FROM send_pilot_run_measures'))),
    ).toBe('42501');
    expect(await rows(fresh)).toEqual([]);
  });

  it('T-759 AC 9: the runner route opens to nobody but the owner without a complete record, on each of the three systems, whatever was measured', async () => {
    for (const [ats, host] of [
      ['greenhouse', 'boards.greenhouse.io'],
      ['lever', 'jobs.lever.co'],
      ['ashby', 'jobs.ashbyhq.com'],
    ] as const) {
      expect(await code(open(ats, 'owner'))).toBe('ok');
      await measure(await attempt({ minutes: 2, host }));
      expect(await code(open(ats, 'everyone'))).not.toBe('ok');
      expect(await route(ats, 'runner')).toMatchObject({ audience: 'owner' });
      expect(await allows(other, ats)).toMatchObject({ allowed: false });
    }
  });

  it('T-759 AC 8: measures never count toward opening a route', async () => {
    for (let i = 0; i < 3; i++) await measure(await settledAttempt(cole));
    expect(await complete()).toBe(false);
  });
});
