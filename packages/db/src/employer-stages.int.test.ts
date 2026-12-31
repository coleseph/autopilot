/** T-969 part 3d at the database: who may give a stage, and what it does to the candidate's application. */
import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import type { EmployerStage } from '@autopilot/contracts';
import { testTraceOrigin } from '@autopilot/contracts/testing';
import { applyEmployerStage, employerSetStage } from './employer-stages.js';
import { withEmployerTx } from './tx.js';
import { DATABASE_URL } from './__tests__/db.js';
import { ids } from './__tests__/employer-world.js';
import { useDeliveryWorld } from './__tests__/in-app-world.js';

const trace = testTraceOrigin();
const OWNER = { employerUserId: ids.a1, orgId: ids.orgA };

describe.skipIf(DATABASE_URL === undefined)('T-969 hiring stages', () => {
  const w = useDeliveryWorld();
  const set = (copyId: string, stage: EmployerStage, who = OWNER) =>
    withEmployerTx(w.world.db, who, (tx) =>
      employerSetStage(tx, { copyId, stage, traceId: trace.traceId }),
    );
  const queued = async () =>
    (
      await w.world.admin.query<{ user_id: string; payload: unknown }>(
        `SELECT user_id, payload FROM outbox WHERE topic = 'employer_stage.changed' AND user_id = $1
          ORDER BY created_at, id`,
        [w.user],
      )
    ).rows;
  /** What the worker does with one message. */
  const apply = (copyId: string, stage: EmployerStage, userId = w.user) =>
    w.as(userId, (tx) => applyEmployerStage(tx, { userId, copyId, stage, trace }));
  const moves = async () =>
    (
      await w.world.admin.query<{ event: string; actor: string }>(
        `SELECT event, actor FROM application_events WHERE application_id = $1 AND actor = 'worker:employer_stage'
          ORDER BY created_at, id`,
        [w.application],
      )
    ).rows.map((r) => r.event);
  const audits = async () =>
    (
      await w.world.admin.query<{ action: string }>(
        `SELECT action FROM audit_events WHERE user_id = $1 AND actor = 'system:employer_stage' ORDER BY created_at, id`,
        [w.user],
      )
    ).rows.map((r) => r.action);

  it('T-969 AC 3: a stage queues one message with the copy and the stage, and the application moves only through transition()', async () => {
    const copy = await w.send();
    expect(await set(copy, 'interview')).toBe('changed');
    expect(await set(copy, 'interview')).toBe('unchanged');
    expect(await queued()).toEqual([
      { user_id: w.user, payload: { copyId: copy, stage: 'interview' } },
    ]);
    expect(await w.state()).toBe('submitted'); // the employer's own transaction moved nothing
    expect(await apply(copy, 'interview')).toBe('moved');
    expect(await w.state()).toBe('interview_requested');
    // Delivered again.
    expect(await apply(copy, 'interview')).toBe('repeated');
    expect(await moves()).toEqual(['interview_requested']);
    expect(await audits()).toEqual(['application.employer_stage']);
    expect(await w.orgAudit()).toContain('application.stage.interview');
  });

  it('a stage never moves an application backwards; it is audited once and dropped', async () => {
    const copy = await w.send();
    await apply(copy, 'offer');
    expect(await apply(copy, 'reviewing')).toBe('ignored');
    expect(await apply(copy, 'interview')).toBe('ignored');
    expect(await w.state()).toBe('offer');
    expect(await audits()).toEqual([
      'application.employer_stage',
      'employer_stage.ignored',
      'employer_stage.ignored',
    ]);
  });

  it('a withdrawn application takes no stage, on either side', async () => {
    const copy = await w.send();
    await w.asUser((tx) => w.step(tx, 'withdraw'));
    expect(await set(copy, 'interview')).toBe('not_found');
    expect(await queued()).toEqual([]);
    // Queued just before the withdrawal.
    expect(await apply(copy, 'interview')).toBe('ignored');
    expect(await w.state()).toBe('withdrawn');
  });

  it('only an owner or recruiter of the verified organisation that holds the copy may give a stage', async () => {
    const copy = await w.send();
    expect(await set(copy, 'offer', { employerUserId: ids.b1, orgId: ids.orgB })).toBe('not_found');
    expect(await set(randomUUID(), 'offer')).toBe('not_found');
    await w.world.admin.query(
      `UPDATE employer_memberships SET role = 'viewer' WHERE org_id = $1 AND employer_user_id = $2`,
      [ids.orgA, ids.a2],
    );
    await expect(
      set(copy, 'offer', { employerUserId: ids.a2, orgId: ids.orgA }),
    ).rejects.toMatchObject({ cause: { code: '42501' } });
    await w.world.admin.query(
      `UPDATE employer_orgs SET verification_status = 'lapsed' WHERE id = $1`,
      [ids.orgA],
    );
    expect(await set(copy, 'offer')).toBe('not_found');
    expect(await queued()).toEqual([]);
  });

  it('another user never reaches the application behind a copy, and a deleted one is gone', async () => {
    const copy = await w.send();
    const stranger = randomUUID();
    await w.world.admin.query('INSERT INTO users (id, workos_user_id, email) VALUES ($1, $2, $3)', [
      stranger,
      `w_${stranger}`,
      `${stranger}@c.test`,
    ]);
    expect(await apply(copy, 'rejected', stranger)).toBe('gone');
    expect(await w.state()).toBe('submitted');
  });

  it('an organisation reads the stages of its own copies only', async () => {
    const copy = await w.send();
    await set(copy, 'reviewing');
    const seen = (who: typeof OWNER) =>
      withEmployerTx(w.world.db, who, async (tx) => {
        const r = await tx.execute<{ stage: string }>(
          `SELECT stage FROM employer_application_stages WHERE copy_id = '${copy}'`,
        );
        return r.rows.map((x) => x.stage);
      });
    expect(await seen(OWNER)).toEqual(['reviewing']);
    expect(await seen({ employerUserId: ids.b1, orgId: ids.orgB })).toEqual([]);
  });
});
