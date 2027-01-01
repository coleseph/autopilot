/**
 * Tests only (T-969 part 3): a job an employer wrote and the listing worker listed, and one candidate
 * with a drafted application to it. The organisation has been verified for 60 days, accepted the terms,
 * and receives as in prod; the candidate's approval covers the send. A test changes what it is about.
 */
import { randomUUID } from 'node:crypto';
import { SEND_APPROVAL_VERSION, type SendScope } from '@autopilot/contracts';
import { testTraceOrigin } from '@autopilot/contracts/testing';
import {
  applyTransition,
  closeSendRoute,
  saveApplicationAnswer,
  setDeployEnv,
  writeGrant,
  writeWithdraw,
  type DataAccessHandle,
  type Tx,
} from '@autopilot/db';
import { loginDataAccess } from '@autopilot/db/testing';
import type { NativeFormDraft } from '@autopilot/intents';
import { beforeEach } from 'vitest';
import {
  formOf,
  library,
  useListingRig,
  type ListingRig,
} from '../../employer-listing/listing-rig.js';

const trace = testTraceOrigin();

export interface InAppRig {
  readonly org: ListingRig;
  /** The worker's own login. */
  readonly data: DataAccessHandle;
  readonly user: string;
  readonly profile: string;
  readonly q: <T extends object>(text: string, args?: unknown[]) => Promise<T[]>;
  /** `app_set_send_route` wants evidence; a test sets the row itself. */
  readonly route: (audience: 'nobody' | 'owner' | 'everyone') => Promise<unknown>;
  /** Closes the switch as the health monitor does. */
  readonly closeRoute: () => Promise<void>;
  /** Runs `fn` as the worker, for this candidate. */
  readonly asWorker: <T>(fn: (tx: Tx) => Promise<T>) => Promise<T>;
  readonly grant: (over?: Partial<SendScope>) => Promise<unknown>;
  /** The person takes the approval back on the site. */
  readonly takeBackApproval: () => Promise<unknown>;
  /** A listed job, and this candidate's application to it, walked to `drafted`. */
  readonly drafted: (
    form?: NativeFormDraft,
  ) => Promise<{ id: string; job: string; public: string }>;
  readonly head: (id: string) => Promise<{ state: string; lane: string; reasons: string[] | null }>;
}

type Q = InAppRig['q'];

async function seedCandidate(q: Q): Promise<{ user: string; profile: string }> {
  const user = randomUUID();
  await q('INSERT INTO users (id, workos_user_id, email) VALUES ($1, $2, $3)', [
    user,
    `w_${user}`,
    `${user}@c.test`,
  ]);
  // Nobody they work for now (T-998): without an answer nothing is sent by itself.
  await q("INSERT INTO employer_answers (user_id, kind) VALUES ($1, 'none')", [user]);
  const [p] = await q<{ id: string }>(
    `INSERT INTO profiles (user_id, name, autonomy, daily_cap, fit_threshold)
       VALUES ($1, 'Backend', 'auto', 20, 50) RETURNING id`,
    [user],
  );
  return { user, profile: p?.id ?? '' };
}

/** The steps to `drafted`, and the one answer the form asks for. */
async function walkToDrafted(
  rig: Pick<InAppRig, 'data' | 'user'>,
  id: string,
  signature: string,
): Promise<void> {
  const { user } = rig;
  await rig.data.withUserTx(user, async (tx) => {
    const walk = [
      ['queue', 'worker:placer'],
      ['start_draft', 'system'],
      ['draft_ready', 'system'],
    ] as const;
    for (const [event, actor] of walk)
      await applyTransition(tx, {
        applicationId: id,
        event,
        actor,
        ...(event === 'queue' ? { reason: 'lane_policy' as const } : {}),
        trace,
      });
    await saveApplicationAnswer(tx, {
      trace,
      userId: user,
      applicationId: id,
      fieldSignature: signature,
      intentKey: 'email',
      decision: 'stored',
      status: 'ready',
      answerRef: 'account:email',
      value: null,
      factIds: [],
      validatorReport: { source: 'account' },
      promptVersion: null,
    });
  });
}

/** The application as the placer reserves it, with its draft and the answer to the email question. */
async function draftedOf(
  rig: Pick<InAppRig, 'q' | 'data' | 'user' | 'profile'>,
  publicJob: string,
): Promise<string> {
  const { q, user } = rig;
  const [m] = await q<{ id: string }>(
    `INSERT INTO matches (user_id, profile_id, job_id, score, lane, policy_version, status)
       VALUES ($1, $2, $3, 90, 'auto', 'lane-v2', 'scored') RETURNING id`,
    [user, rig.profile, publicJob],
  );
  const [a] = await q<{ id: string }>(
    `INSERT INTO applications (user_id, state, lane, ats, job_id, profile_id, match_id)
       VALUES ($1, 'matched', 'auto', 'autopilot', $2, $3, $4) RETURNING id`,
    [user, publicJob, rig.profile, m?.id],
  );
  const id = a?.id ?? '';
  const [f] = await q<{ signature: string }>(
    `SELECT f.schema -> 'fields' -> 0 ->> 'signature' AS signature
       FROM jobs j JOIN form_schemas f ON f.id = j.form_schema_id WHERE j.id = $1`,
    [publicJob],
  );
  await walkToDrafted(rig, id, f?.signature ?? '');
  const [fact] = await q<{ id: string }>(
    `INSERT INTO experience_facts (user_id, text) VALUES ($1, 'Built things') RETURNING id`,
    [user],
  );
  await q(
    `INSERT INTO application_drafts (user_id, application_id, resume, cited_fact_ids)
       VALUES ($1, $2, '{}'::jsonb, ARRAY[$3]::uuid[])`,
    [user, id, fact?.id],
  );
  return id;
}

interface Logins {
  readonly data: DataAccessHandle;
  readonly web: DataAccessHandle;
}

/** The organisation as one that receives in prod: verified for 60 days, its terms accepted. */
async function readyOrg(org: ListingRig, q: Q): Promise<void> {
  await setDeployEnv(org.tdb.pool, 'prod');
  await q(
    `UPDATE employer_orgs SET terms_version = 1, terms_accepted_at = now(), terms_accepted_by = created_by WHERE id = $1`,
    [org.org],
  );
  await q(
    `UPDATE employer_domain_claims SET verified_at = now() - interval '60 days' WHERE org_id = $1`,
    [org.org],
  );
}

const granter =
  (web: DataAccessHandle, who: { user: string; profile: string }): InAppRig['grant'] =>
  (over = {}) =>
    web.withUserTx(who.user, (tx) =>
      writeGrant(tx, who.user, {
        approvalId: randomUUID(),
        textVersion: SEND_APPROVAL_VERSION,
        scope: {
          profileIds: [who.profile],
          dailyLimit: 20,
          minFit: 50,
          excludedCompanyIds: [],
          answerGroups: ['contact'],
          ...over,
        },
        client: 'web',
        at: new Date(),
      }),
    );

const routeSwitch = (q: Q, data: DataAccessHandle): Pick<InAppRig, 'route' | 'closeRoute'> => ({
  route: (audience) =>
    q(`UPDATE send_routes SET audience = $1, changed_at = now() WHERE ats = 'autopilot'`, [
      audience,
    ]),
  closeRoute: () =>
    data.withSystemTx({ scope: 'send_health', reason: 'test close', trace }, (tx) =>
      closeSendRoute(tx, {
        ats: 'autopilot',
        route: 'in_app',
        reason: 'operator',
        actor: 'system:send_pilot',
        traceId: trace.traceId,
      }),
    ),
});

async function buildRig(org: ListingRig, { data, web }: Logins): Promise<InAppRig> {
  const q: Q = async <T extends object>(text: string, args: unknown[] = []) =>
    (await org.tdb.pool.query<T>(text, args)).rows;
  await readyOrg(org, q);
  const who = await seedCandidate(q);
  return {
    org,
    data,
    ...who,
    q,
    ...routeSwitch(q, data),
    grant: granter(web, who),
    takeBackApproval: () =>
      web.withUserTx(who.user, (tx) => writeWithdraw(tx, who.user, new Date())),
    asWorker: (fn) => data.withUserTx(who.user, fn),
    drafted: async (form = formOf(library('email'))) => {
      const job = await org.publish({}, form);
      await org.tick();
      const { job_id } = await org.job(job);
      if (job_id === null) throw new Error('the job was not listed');
      return { id: await draftedOf({ q, data, ...who }, job_id), job, public: job_id };
    },
    head: async (id) => {
      const [r] = await q<{ state: string; lane: string; reasons: string[] | null }>(
        'SELECT state, lane, placement_reasons AS reasons FROM applications WHERE id = $1',
        [id],
      );
      if (r === undefined) throw new Error('no application');
      return r;
    },
  };
}

/** Registers the suite's hooks; the returned getter gives the current test's rig. */
export function useInAppRig(): () => Promise<InAppRig> {
  const listing = useListingRig();
  let logins: Logins | undefined;
  let current: InAppRig;
  beforeEach(async () => {
    const org = await listing();
    logins ??= {
      data: await loginDataAccess(org.tdb, 'worker'),
      web: await loginDataAccess(org.tdb, 'app'),
    };
    current = await buildRig(org, logins);
    await current.route('everyone');
    await current.grant();
  });
  return () => Promise.resolve(current);
}
