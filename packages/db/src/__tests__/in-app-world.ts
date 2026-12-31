/**
 * T-969 test world, on top of the T-968 one (employer-jobs-world.ts): a listed job in organisation A,
 * one candidate with an approved application to it, and the environment recorded as production.
 */
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { beforeAll, beforeEach } from 'vitest';
import { testTraceOrigin } from '@autopilot/contracts/testing';
import { applyTransition } from '../applications.js';
import type { Database } from '../client.js';
import { employerApplicationList, employerApplicationRead } from '../employer-applications.js';
import { deliverInApp, DeliveryRefusedError, type InAppDelivery } from '../in-app-delivery.js';
import { setDeployEnv, type DeployEnv } from '../send-routes.js';
import { withEmployerTx, withUserTx, type Tx } from '../tx.js';
import { insertTestSnapshot, loginDatabase, seedApplication, TEST_TERMS_FLAGS } from './db.js';
import { publish, useJobsWorld } from './employer-jobs-world.js';
import { ids, TRACE } from './employer-world.js';

export const digest = (text: string) => createHash('sha256').update(text).digest('hex');
export const today = () => new Date().toISOString().slice(0, 10);

type JobsWorld = ReturnType<typeof useJobsWorld>;

const blank = (world: JobsWorld) => ({
  world,
  app: undefined as unknown as Database,
  user: '',
  application: '',
  version: '',
  publicJob: '',
});
type Ids = ReturnType<typeof blank>;

/** What the candidate's side does. */
function steps(w: Ids) {
  return {
    env: (env: DeployEnv | null) => setDeployEnv(w.world.admin, env),
    /** Runs `fn` as any user, through the app's own login. */
    as: <T>(user: string, fn: (tx: Tx) => Promise<T>): Promise<T> => withUserTx(w.app, user, fn),
    /** Runs `fn` as the candidate, in one transaction. */
    asUser: <T>(fn: (tx: Tx) => Promise<T>): Promise<T> => withUserTx(w.app, w.user, fn),
    step: (
      tx: Tx,
      event: Parameters<typeof applyTransition>[1]['event'],
      applicationId: string = w.application,
    ) =>
      applyTransition(tx, {
        applicationId,
        event,
        actor: `user:${w.user}`,
        trace: testTraceOrigin(),
      }),
    delivery: (over: Partial<InAppDelivery> = {}): InAppDelivery => {
      const copyId = over.copyId ?? randomUUID();
      return {
        userId: w.user,
        applicationId: w.application,
        copyId,
        formVersionId: w.version,
        candidateName: 'Sam Candidate',
        encPayload: randomBytes(64),
        payloadDigest: digest('payload'),
        wrappedKey: randomBytes(48),
        fileKeys: [`shared/${ids.orgA}/${copyId}/resume.pdf`],
        sharedFields: ['Work authorization', 'resume.pdf'],
        draftVersion: 1,
        validatorVersion: 'v1',
        actor: 'worker',
        traceId: testTraceOrigin().traceId,
        ...over,
      };
    },
  };
}

/** The whole send, as part 3 will run it, and one more application. */
function sends(w: Ids & ReturnType<typeof steps>) {
  return {
    send: (over: Partial<InAppDelivery> = {}): Promise<string> =>
      w.asUser(async (tx) => {
        await w.step(tx, 'start_submit', over.applicationId);
        const id = await deliverInApp(tx, w.delivery(over));
        await w.step(tx, 'submit_succeeded', over.applicationId);
        return id;
      }),
    /** One more approved application of the same candidate to the same job. */
    another: async (): Promise<string> => {
      const id = await seedApplication(w.world.admin, { userId: w.user, state: 'approved' });
      await w.world.admin.query('UPDATE applications SET job_id = $2 WHERE id = $1', [
        id,
        w.publicJob,
      ]);
      await insertTestSnapshot(w.world.admin, w.user, id);
      return id;
    },
  };
}

/** What is stored, and what the employer sees. */
function reads(w: Ids) {
  const { world } = w;
  return {
    state: async () =>
      (
        await world.admin.query<{ state: string }>('SELECT state FROM applications WHERE id = $1', [
          w.application,
        ])
      ).rows[0]?.state,
    counts: async () =>
      (
        await world.admin.query<{ copies: number; receipts: number; audits: number }>(
          `SELECT (SELECT count(*)::int FROM shared_applications) AS copies,
                  (SELECT count(*)::int FROM application_receipts WHERE user_id = $1) AS receipts,
                  (SELECT count(*)::int FROM audit_events WHERE user_id = $1 AND action = 'application.delivered') AS audits`,
          [w.user],
        )
      ).rows[0],
    read: (copyId: string, who = { employerUserId: ids.a1, orgId: ids.orgA }) =>
      withEmployerTx(world.db, who, (tx) =>
        employerApplicationRead(tx, { copyId, traceId: TRACE }),
      ),
    list: () =>
      withEmployerTx(world.db, { employerUserId: ids.a1, orgId: ids.orgA }, (tx) =>
        employerApplicationList(tx, { jobId: world.jobA, after: null, limit: 20, traceId: TRACE }),
      ),
    orgAudit: async () =>
      (
        await world.admin.query<{ action: string }>(
          `SELECT action FROM employer_audit_events
            WHERE org_id = $1 AND created_at >= $2 AND action LIKE 'application.%' ORDER BY created_at, id`,
          [ids.orgA, world.mark],
        )
      ).rows.map((r) => r.action),
  };
}

/** A published form, a listed job and one approved application of a new candidate. */
async function seed(w: Ids & ReturnType<typeof steps> & ReturnType<typeof sends>) {
  const { world } = w;
  const { admin } = world;
  const v = await world.asA1((tx) => publish(tx, world.jobA, 'v1'));
  w.version = v.version_id;
  const source = await admin.query<{ id: string }>(
    `INSERT INTO job_sources (key, name, terms_flags) VALUES ($1, 'Autopilot', $2) RETURNING id`,
    [`autopilot_${randomUUID()}`, TEST_TERMS_FLAGS],
  );
  const job = await admin.query<{ id: string }>(
    `INSERT INTO jobs (source_id, external_id, title, terms_flags, first_seen_at, last_seen_at)
     VALUES ($1, $2, 'Backend engineer', $3, now(), now()) RETURNING id`,
    [source.rows[0]?.id, world.jobA, TEST_TERMS_FLAGS],
  );
  w.publicJob = job.rows[0]?.id ?? '';
  await admin.query(`UPDATE employer_jobs SET status = 'listed', job_id = $2 WHERE id = $1`, [
    world.jobA,
    w.publicJob,
  ]);
  w.user = randomUUID();
  await admin.query('INSERT INTO users (id, workos_user_id, email) VALUES ($1, $2, $3)', [
    w.user,
    `w_${w.user}`,
    `${w.user}@c.test`,
  ]);
  w.application = await w.another();
  await admin.query('DELETE FROM send_pilot_owner');
  await w.env('prod');
}

/** The employer world of T-968 with one listed job, one candidate and one approved application. */
export function useDeliveryWorld() {
  const base = blank(useJobsWorld());
  const acting = Object.assign(base, steps(base));
  const w = Object.assign(acting, sends(acting), reads(base));
  beforeAll(async () => {
    w.app = await loginDatabase(w.world.tdb, 'app');
  });
  beforeEach(() => seed(w));
  return w;
}

/** The rule a send was refused with, or `delivered`. */
export const refusal = async (p: Promise<unknown>) => {
  try {
    await p;
    return 'delivered';
  } catch (err) {
    return err instanceof DeliveryRefusedError ? err.refusal : `other: ${String(err)}`;
  }
};
