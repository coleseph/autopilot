/**
 * T-969 part 3a (docs/design/T-969.md D4, conditions 2 and 15): a job an employer wrote in the app is
 * placed like any other job, with its own switch, its employer's terms and no adapter.
 */
import { randomUUID } from 'node:crypto';
import { testTraceOrigin } from '@autopilot/contracts/testing';
import {
  anySendRouteOpen,
  extensionMayClaim,
  loadLaneContext,
  loadMatchJobFacts,
  loadQueueMatch,
  sendRouteAllows,
} from '@autopilot/db';
import { DATABASE_URL } from '@autopilot/db/testing';
import { installTestTracer, originIt } from '@autopilot/observability/testing';
import { describe, expect, it as vitestIt } from 'vitest';
import { useInAppRig, type InAppRig } from '../in-app/__tests__/in-app-rig.js';
import { sendRouteClosedHandler } from '../send/route-closed.js';
import { placeDrafted, sendRouteOpen } from './place.js';

const it = originIt(vitestIt);
installTestTracer();
const trace = testTraceOrigin();

describe.skipIf(DATABASE_URL === undefined)('T-969 placing an in-app application', () => {
  const rig = useInAppRig();
  const place = async (r: InAppRig, id: string) => {
    await placeDrafted(
      { data: r.data, routeOpen: sendRouteOpen },
      { userId: r.user, applicationId: id, trace },
    );
    return r.head(id);
  };

  it('goes to automatic when the approval covers it and the employer accepted the terms', async () => {
    const r = await rig();
    const app = await r.drafted();
    expect(await place(r, app.id)).toEqual({ state: 'auto_ready', lane: 'auto', reasons: [] });
  });

  it('needs one click when the switch is closed, and says so', async () => {
    const r = await rig();
    await r.route('nobody');
    const app = await r.drafted();
    expect(await place(r, app.id)).toEqual({
      state: 'awaiting_review',
      lane: 'one_tap',
      reasons: ['system_not_open'],
    });
  });

  it('needs one click when the employer has not accepted the terms (condition 15)', async () => {
    const r = await rig();
    await r.q(
      'UPDATE employer_orgs SET terms_version = NULL, terms_accepted_at = NULL, terms_accepted_by = NULL WHERE id = $1',
      [r.org.org],
    );
    const app = await r.drafted();
    expect((await place(r, app.id)).reasons).toEqual(['terms_need_person']);
  });

  it('needs one click for an organisation in its first 30 days (condition 2)', async () => {
    const r = await rig();
    await r.q('UPDATE employer_domain_claims SET verified_at = now() WHERE org_id = $1', [
      r.org.org,
    ]);
    const app = await r.drafted();
    expect((await place(r, app.id)).reasons).toEqual(['org_new']);
  });

  it('never goes to a paired browser: a job written in the app is not on a site', async () => {
    const r = await rig();
    await r.route('nobody');
    await r.q(
      `INSERT INTO extension_pairings (user_id, token_hash, pairing_id, audience, expires_at)
       VALUES ($1, $2, gen_random_uuid(), 'extension', now() + interval '1 day')`,
      [r.user, randomUUID().replaceAll('-', '').repeat(2)],
    );
    const app = await r.drafted();
    expect(await r.asWorker((tx) => anySendRouteOpen(tx, r.user, 'autopilot'))).toBe(false);
    expect(
      await r.asWorker((tx) => extensionMayClaim(tx, { userId: r.user, applicationId: app.id })),
    ).toEqual({ allowed: false, reason: 'not_available' });
  });

  it('the match stage and the queue know the system and the terms', async () => {
    const r = await rig();
    const app = await r.drafted();
    const [match] = await r.q<{ id: string }>('SELECT id FROM matches WHERE job_id = $1', [
      app.public,
    ]);
    await r.asWorker(async (tx) => {
      const ctx = await loadLaneContext(tx, r.user, r.profile, [app.public], {
        now: new Date(),
        autoAvailable: true,
        readyAdapters: new Set(),
      });
      expect(ctx?.jobs.get(app.public)).toMatchObject({ ats: 'autopilot', adapterReady: true });
      const facts = await loadMatchJobFacts(tx, r.user, r.profile, [app.public]);
      expect(facts.get(app.public)?.employerTermsVersion).toBe(1);
      expect((await loadQueueMatch(tx, r.user, match?.id ?? ''))?.ats).toBe('autopilot');
    });
  });

  it('a closed switch moves the queued sends to one click with a notice', async () => {
    const r = await rig();
    const app = await r.drafted();
    await place(r, app.id);
    // The close queues one row per person with a send waiting, in its own transaction.
    await r.closeRoute();
    const [row] = await r.q<{ payload: { userId: string; ats: 'autopilot' }; key: string }>(
      `SELECT payload, idempotency_key AS key FROM outbox WHERE user_id = $1 AND topic = 'send_route.closed'`,
      [r.user],
    );
    expect(row?.payload).toMatchObject({ userId: r.user, ats: 'autopilot' });
    await sendRouteClosedHandler(r.data)({
      id: 'm',
      topic: 'send_route.closed',
      payload: row?.payload ?? { userId: r.user, ats: 'autopilot' },
      idempotencyKey: row?.key ?? '',
    } as never);
    expect(await r.head(app.id)).toMatchObject({ state: 'awaiting_review', lane: 'one_tap' });
    expect(await r.asWorker((tx) => sendRouteAllows(tx, 'autopilot', 'in_app'))).toEqual({
      allowed: false,
      passiveChecks: false,
    });
  });
});
