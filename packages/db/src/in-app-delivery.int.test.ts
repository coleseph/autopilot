/**
 * T-969 part 2 at the database (docs/design/T-969.md section 8): one copy and one receipt per
 * application, only after `start_submit` in the same transaction, only to a verified organisation the
 * environment allows, and closed to the employer from the moment the candidate withdraws or deletes.
 */
import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { testTraceOrigin } from '@autopilot/contracts/testing';
import { deliverInApp, employerOpenedOn, setOrgTest } from './in-app-delivery.js';
import { withOpsTx, withUserTx } from './tx.js';
import { asRole, DATABASE_URL, loginDatabase } from './__tests__/db.js';
import { ids } from './__tests__/employer-world.js';
import { digest, refusal, today, useDeliveryWorld } from './__tests__/in-app-world.js';

describe.skipIf(DATABASE_URL === undefined)('T-969 delivery to an employer', () => {
  const w = useDeliveryWorld();

  it('one send gives one copy, one receipt and one audit row, and a retry changes nothing', async () => {
    const first = await w.send();
    expect(await w.state()).toBe('submitted');
    // The step ran again after the commit: another copy id and other ciphertext, the same payload.
    expect(await w.asUser((tx) => deliverInApp(tx, w.delivery()))).toBe(first);
    expect(
      await refusal(
        w.asUser((tx) => deliverInApp(tx, w.delivery({ payloadDigest: digest('other') }))),
      ),
    ).toBe('already_delivered');
    expect(await w.counts()).toEqual({ copies: 1, receipts: 1, audits: 1 });
  });

  it('two sends of one application at once give one copy', async () => {
    const both = await Promise.allSettled([w.send(), w.send()]);
    expect(both.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    expect(await w.counts()).toEqual({ copies: 1, receipts: 1, audits: 1 });
  });

  it('T-969 AC 3: refuses unless start_submit was applied in this transaction, whatever is set by hand', async () => {
    expect(await refusal(w.asUser((tx) => deliverInApp(tx, w.delivery())))).toBe(
      'send_not_started',
    );
    // Started in an earlier transaction.
    await w.asUser((tx) => w.step(tx, 'start_submit'));
    expect(
      await refusal(
        w.asUser(async (tx) => {
          await tx.execute(`SELECT set_config('app.state_transition', '${w.application}', true)`);
          return deliverInApp(tx, w.delivery());
        }),
      ),
    ).toBe('send_not_started');
    expect(await w.state()).toBe('submitting');
    expect(await w.counts()).toEqual({ copies: 0, receipts: 0, audits: 0 });
  });

  it('T-969 AC 3: the employer role can neither read nor write an application', async () => {
    const held = await w.world.admin.query<{ t: string }>(
      `SELECT t FROM unnest(ARRAY['applications', 'application_events', 'application_receipts', 'shared_applications']) t
        WHERE has_any_column_privilege('autopilot_employer', t, 'SELECT, INSERT, UPDATE')
           OR has_table_privilege('autopilot_employer', t, 'DELETE')`,
    );
    expect(held.rows).toEqual([]);
    const writers = await w.world.admin.query<{ fn: string }>(
      `SELECT p.proname AS fn FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
        WHERE n.nspname = 'public' AND p.prosecdef AND has_function_privilege('autopilot_employer', p.oid, 'EXECUTE')
          AND p.prosrc ~* '(update|insert into|delete from)\\s+"?applications'`,
    );
    expect(writers.rows).toEqual([]);
  });

  it('another user cannot deliver, withdraw or see this application', async () => {
    const copy = await w.send();
    const stranger = randomUUID();
    await w.world.admin.query('INSERT INTO users (id, workos_user_id, email) VALUES ($1, $2, $3)', [
      stranger,
      `w_${stranger}`,
      `${stranger}@c.test`,
    ]);
    await withUserTx(w.app, stranger, async (tx) => {
      expect(await employerOpenedOn(tx, w.application)).toEqual([]);
      const r = await tx.execute<{ closed: boolean; n: number }>(
        `SELECT app_withdraw_shared('${w.application}', 't') AS closed,
                (SELECT count(*)::int FROM application_receipts) AS n`,
      );
      expect(r.rows[0]).toEqual({ closed: false, n: 0 });
    });
    expect(await refusal(withUserTx(w.app, stranger, (tx) => deliverInApp(tx, w.delivery())))).toBe(
      'application_not_found',
    );
    expect(await w.read(copy)).not.toBeNull();
  });
});

describe.skipIf(DATABASE_URL === undefined)('T-969 who may receive', () => {
  const w = useDeliveryWorld();
  const set = (sql: string, args: unknown[] = []) => w.world.admin.query(sql, args);

  it('T-969 D10: refuses an unverified organisation, a job that is not listed, and an old form', async () => {
    for (const status of ['unverified', 'pending', 'rejected', 'lapsed']) {
      await set('UPDATE employer_orgs SET verification_status = $1', [status]);
      expect(await refusal(w.send()), status).toBe('org_not_verified');
    }
    await set(`UPDATE employer_orgs SET verification_status = 'verified'`);
    await set(`UPDATE employer_jobs SET closing_at = now() - interval '1 second' WHERE id = $1`, [
      w.world.jobA,
    ]);
    expect(await refusal(w.send())).toBe('job_not_listed');
    await set(`UPDATE employer_jobs SET closing_at = NULL WHERE id = $1`, [w.world.jobA]);
    expect(await refusal(w.send({ formVersionId: randomUUID() }))).toBe('form_changed');
    await set(`UPDATE employer_jobs SET status = 'closed', closed_at = now() WHERE id = $1`, [
      w.world.jobA,
    ]);
    expect(await refusal(w.send())).toBe('job_not_listed');
    // Every refusal rolled the whole send back.
    expect(await w.state()).toBe('approved');
    expect(await w.counts()).toEqual({ copies: 0, receipts: 0, audits: 0 });
  });

  it('T-969 AC 5: outside production only a test organisation receives, also when no environment was recorded', async () => {
    for (const env of ['staging', 'dev', null] as const) {
      await w.env(env);
      expect(await refusal(w.send()), String(env)).toBe('org_not_test_outside_prod');
    }
    await set('UPDATE employer_orgs SET is_test = true WHERE id = $1', [ids.orgA]);
    expect(await refusal(w.send())).toBe('delivered');
  });

  it('T-969 AC 5: in production a test organisation receives only from the owner account', async () => {
    await set('UPDATE employer_orgs SET is_test = true WHERE id = $1', [ids.orgA]);
    expect(await refusal(w.send())).toBe('test_org_needs_owner');
    await set(`INSERT INTO send_pilot_owner (pilot_user_id, set_by) VALUES ($1, 'test')`, [w.user]);
    expect(await refusal(w.send())).toBe('delivered');
  });

  it('a copy names only its own files and its id is random', async () => {
    const other = `shared/${ids.orgB}/${randomUUID()}/resume.pdf`;
    expect(await refusal(w.send({ fileKeys: [other] }))).toBe('file_key_not_of_this_copy');
    const copyId = randomUUID();
    const up = `shared/${ids.orgA}/${copyId}/../x/resume.pdf`;
    expect(await refusal(w.send({ copyId, fileKeys: [up] }))).toBe('file_key_not_of_this_copy');
    const v7 = '01934d5e-8f00-7000-8000-000000000000';
    expect(await refusal(w.send({ copyId: v7, fileKeys: [] }))).toMatch(/^other/);
  });

  it('only staff set the test mark, and the change is audited', async () => {
    const ops = await loginDatabase(w.world.tdb, 'ops');
    const staffId = randomUUID();
    const change = { orgId: ids.orgA, isTest: true, staffId, traceId: testTraceOrigin().traceId };
    const run = () =>
      withOpsTx(ops, { reason: 'test organisation', trace: testTraceOrigin() }, (tx) =>
        setOrgTest(tx, change),
      );
    expect(await run()).toBe(true);
    expect(await run()).toBe(false);
    const audit = await w.world.admin.query(
      `SELECT actor, target_id FROM audit_events WHERE action = 'employer_org.test_changed'`,
    );
    expect(audit.rows).toEqual([{ actor: `support:${staffId}`, target_id: `${ids.orgA}=test` }]);
    await expect(w.asUser((tx) => setOrgTest(tx, change))).rejects.toThrow();
  });
});

describe.skipIf(DATABASE_URL === undefined)('T-969 what the employer reads', () => {
  const w = useDeliveryWorld();

  it('reads the open copy, with a date and no time, and the candidate sees the day it was opened', async () => {
    const copyId = await w.send();
    expect(await w.asUser((tx) => employerOpenedOn(tx, w.application))).toEqual([]);
    const copy = await w.read(copyId);
    expect(copy).toMatchObject({ copyId, formVersionId: w.version, receivedOn: today() });
    expect(Object.keys(copy ?? {})).not.toContain('applicationId');
    expect(await w.list()).toEqual([
      {
        copyId,
        candidateName: 'Sam Candidate',
        receivedOn: today(),
        state: 'shared',
        withdrawnOn: null,
      },
    ]);
    expect(await w.orgAudit()).toEqual(['application.read', 'application.list']);
    expect(await w.asUser((tx) => employerOpenedOn(tx, w.application))).toEqual([today()]);
  });

  it('another organisation and a lapsed one read nothing', async () => {
    const copyId = await w.send();
    expect(await w.read(copyId, { employerUserId: ids.b1, orgId: ids.orgB })).toBeNull();
    await w.world.admin.query(`UPDATE employer_orgs SET verification_status = 'lapsed'`);
    expect(await w.read(copyId)).toBeNull();
    expect(await w.list()).toEqual([]);
    expect(await w.orgAudit()).toEqual(['application.read_refused', 'application.list_refused']);
  });

  it('T-969 AC 4: after withdrawal the next read is refused and only the line stays', async () => {
    const copyId = await w.send();
    expect(await w.read(copyId)).not.toBeNull();
    await w.asUser((tx) => w.step(tx, 'withdraw'));
    expect(await w.read(copyId)).toBeNull();
    expect(await w.list()).toMatchObject([
      { copyId, candidateName: 'Sam Candidate', state: 'withdrawn', withdrawnOn: today() },
    ]);
    expect(await w.orgAudit()).toEqual([
      'application.read',
      'application.withdrawn',
      'application.read_refused',
      'application.list',
    ]);
    const mine = await w.world.admin.query(
      `SELECT action FROM audit_events WHERE user_id = $1 AND action LIKE 'application.copy%'`,
      [w.user],
    );
    expect(mine.rows).toEqual([{ action: 'application.copy_withdrawn' }]);
  });

  it('T-969 AC 4: deleting the account closes the copy too', async () => {
    const copyId = await w.send();
    // As the deletion workflow does it: the worker deletes the users row and everything cascades.
    await asRole(w.world.admin, 'autopilot_worker', w.user, async (c) => {
      expect((await c.query('DELETE FROM users WHERE id = $1', [w.user])).rowCount).toBe(1);
      // asRole ends in a rollback.
      await c.query('COMMIT');
    });
    expect(await w.read(copyId)).toBeNull();
    expect(await w.orgAudit()).toEqual(['application.withdrawn', 'application.read_refused']);
  });

  it('what was sent cannot be changed, and a closed copy never opens again', async () => {
    const copyId = await w.send();
    const run = (sql: string) =>
      w.world.admin.query(sql, [copyId]).then(
        () => 'changed',
        (e: unknown) => (e as { code?: string }).code,
      );
    const by = 'WHERE id = $1';
    expect(await run(`UPDATE shared_applications SET candidate_name = 'X' ${by}`)).toBe('23514');
    expect(await run(`UPDATE shared_applications SET share_state = 'shredded' ${by}`)).toBe(
      '23514',
    );
    expect(await run(`UPDATE application_receipts SET org_name = 'X' WHERE copy_id = $1`)).toBe(
      '23514',
    );
    await w.asUser((tx) => w.step(tx, 'withdraw'));
    expect(
      await run(`UPDATE shared_applications SET share_state = 'shared', withdrawn_at = NULL ${by}`),
    ).toBe('23514');
  });
});
