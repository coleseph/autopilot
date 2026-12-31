/**
 * T-969 part 3e: the T-959 pilot record for sends to employers in the app. `ok` is computed from the
 * receipt, the stored copy and the employer's own opening of it; nobody can claim it.
 */
import { randomUUID } from 'node:crypto';
import { beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { testTraceOrigin } from '@autopilot/contracts/testing';
import type { Database } from './client.js';
import { setOrgTest } from './in-app-delivery.js';
import {
  closeSendRoute,
  isRouteRecordComplete,
  recordInAppPilotRun,
  recordPilotReview,
  sendRouteAllows,
  setSendPilotOwner,
  setSendRoute,
} from './send-routes.js';
import { withOpsTx } from './tx.js';
import { DATABASE_URL, loginDatabase } from './__tests__/db.js';
import { ids } from './__tests__/employer-world.js';
import { useDeliveryWorld } from './__tests__/in-app-world.js';

const COMMIT = 'c'.repeat(40);
const actor = `support:${randomUUID()}`;
const NATIVE = { ats: 'autopilot', route: 'in_app' } as const;

function usePilotWorld() {
  const w = useDeliveryWorld();
  const state = { odb: undefined as unknown as Database };
  const traceId = () => testTraceOrigin().traceId;
  const ops = <T>(fn: Parameters<typeof withOpsTx<T>>[2]) =>
    withOpsTx(state.odb, { reason: 'pilot', trace: testTraceOrigin() }, fn);
  const setTest = (isTest: boolean) =>
    ops((tx) =>
      setOrgTest(tx, {
        orgId: ids.orgA,
        isTest,
        staffId: actor.slice('support:'.length),
        traceId: traceId(),
      }),
    );
  const record = (applicationId: string, verdict: 'wrong_submit' | 'unclear' | null = null) =>
    ops((tx) => recordInAppPilotRun(tx, { applicationId, verdict, actor, traceId: traceId() }));
  const open = (audience: 'owner' | 'everyone', passiveChecks = false) =>
    ops((tx) =>
      setSendRoute(tx, { ...NATIVE, audience, passiveChecks, actor, traceId: traceId() }),
    );
  /** One more application of the pilot owner, sent by the worker and, unless told not to, opened. */
  const sent = async (opened = true, by: 'worker' | 'user' = 'worker') => {
    const applicationId = await w.another();
    const copy = await w.send({ applicationId, actor: by });
    if (opened) await w.read(copy);
    return { applicationId, copy };
  };
  beforeAll(async () => {
    state.odb = await loginDatabase(w.world.tdb, 'ops');
  });
  beforeEach(async () => {
    await ops((tx) => setSendPilotOwner(tx, { userId: w.user, actor, traceId: traceId() }));
    await w.world.admin.query('SELECT app_set_deployed_commit($1)', [COMMIT]);
    await setTest(true);
  });
  return {
    w,
    ops,
    traceId,
    setTest,
    record,
    open,
    sent,
    close: () =>
      ops((tx) => closeSendRoute(tx, { ...NATIVE, reason: 'operator', actor, traceId: traceId() })),
    review: () =>
      ops((tx) =>
        recordPilotReview(tx, {
          ...NATIVE,
          commitSha: COMMIT,
          reviewedOn: new Date().toISOString().slice(0, 10),
          actor,
          traceId: traceId(),
        }),
      ),
    complete: (passive = false) =>
      ops((tx) => isRouteRecordComplete(tx, 'autopilot', 'in_app', passive)),
    runs: async (applicationId: string) =>
      (
        await w.world.admin.query<{ verdict: string }>(
          'SELECT verdict FROM send_pilot_runs WHERE attempt_id = $1 ORDER BY recorded_at',
          [applicationId],
        )
      ).rows.map((r) => r.verdict),
  };
}

const why = async (p: Promise<unknown>): Promise<string> => {
  try {
    return String(await p);
  } catch (err) {
    const e = err as { message: string; cause?: { message?: string } };
    return e.cause?.message ?? e.message;
  }
};

describe.skipIf(DATABASE_URL === undefined)('T-969 the pilot record of in-app sends', () => {
  const p = usePilotWorld();

  it('counts a send as good only once the employer has opened the copy', async () => {
    const { applicationId, copy } = await p.sent(false);
    expect(await why(p.record(applicationId))).toContain('not confirmed by the stored copy');
    expect(await p.runs(applicationId)).toEqual([]);
    await p.w.read(copy);
    expect(await p.record(applicationId)).toBe('ok');
    // The same send never counts twice.
    expect(await why(p.record(applicationId))).toContain('send_pilot_runs_ok_once');
  });

  it('refuses a send the person made, a company that is not a test one, and anybody else’s', async () => {
    const byHand = await p.sent(true, 'user');
    expect(await why(p.record(byHand.applicationId))).toContain('not sent automatically');
    const good = await p.sent();
    await p.setTest(false);
    expect(await why(p.record(good.applicationId))).toContain('a pilot send goes to a test');
    await p.setTest(true);
    await p.ops((tx) =>
      setSendPilotOwner(tx, { userId: randomUUID(), actor, traceId: p.traceId() }),
    );
    expect(await why(p.record(good.applicationId))).toContain('not an in-app application of');
    expect(await why(p.record(randomUUID()))).toContain('not an in-app application of');
  });

  it('refuses a send made before the last close, and records a bad one whenever it is seen', async () => {
    const { applicationId } = await p.sent();
    await p.close();
    expect(await why(p.record(applicationId))).toContain('before the last close');
    expect(await p.record(applicationId, 'unclear')).toBe('unclear');
    const wrong = "SELECT app_record_in_app_pilot_run($1::uuid, 'ok', gen_random_uuid(), 't')";
    expect(await why(p.w.world.admin.query(wrong, [applicationId]))).not.toBe('ok');
    expect(await p.runs(applicationId)).toEqual(['unclear']);
  });

  it('opens to everyone after 20 good sends and a review, with no census, and never with checks', async () => {
    await p.close();
    await p.open('owner');
    for (let i = 0; i < 19; i++) await p.record((await p.sent()).applicationId);
    await p.review();
    expect(await p.complete()).toBe(false);
    expect(await why(p.open('everyone'))).toContain('is not complete');
    await p.record((await p.sent()).applicationId);
    expect(await p.complete()).toBe(false); // the review came before the 20th send
    await p.review();
    expect(await p.complete()).toBe(true);
    expect(await p.complete(true)).toBe(false);
    expect(await why(p.open('everyone', true))).toContain('is not complete');
    await p.open('everyone');
    const allowed = await p.w.as(randomUUID(), (tx) => sendRouteAllows(tx, 'autopilot', 'in_app'));
    expect(allowed).toEqual({ allowed: true, passiveChecks: false });
    // One bad send takes it all away again.
    await p.close();
    await p.record((await p.sent()).applicationId, 'wrong_submit');
    expect(await p.complete()).toBe(false);
  });
});
