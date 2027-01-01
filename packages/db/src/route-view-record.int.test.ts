/**
 * T-959 part 3, W3's conditions on #1015 (real Postgres 16). The admin view repeats two things the
 * switch decides elsewhere, so they are held together here:
 *  1. the hold: the view says held exactly when `app_send_route_allows` refuses for want of a
 *     health row;
 *  2. the pilot record: the parts the page shows (census, runs, review) add up to the verdict of
 *     `send_route_record_complete`, at every step of building a record and of losing it again.
 */
import { randomUUID } from 'node:crypto';
import { beforeAll, describe, expect, it } from 'vitest';
import { testTraceOrigin } from '@autopilot/contracts/testing';
import { DATABASE_URL, loginDatabase } from './__tests__/db.js';
import { routeHealthWorld } from './__tests__/route-health-world.js';
import { OTHER_COMMIT, sendPilotWorld } from './__tests__/send-pilot-world.js';
import { setSendRouteAgeForTest } from './__tests__/send-route-hold.js';
import type { Database } from './client.js';
import { PILOT_RECORD, ROUTE_HOLD_HOURS, type SendRouteView } from './support-send-routes.js';
import { withSupportTx } from './support.js';

type Query = (text: string, values?: unknown[]) => Promise<unknown>;

async function adminOf(q: Query): Promise<string> {
  const id = randomUUID();
  await q("INSERT INTO staff_users (id, auth_subject, email, role) VALUES ($1, $2, $3, 'admin')", [
    id,
    `sub-${id}`,
    `${id}@corp.test`,
  ]);
  return id;
}
async function runnerRow(support: Database, staffId: string): Promise<SendRouteView> {
  const rows = await withSupportTx(support, { staffId, traceId: testTraceOrigin().traceId }, (tx) =>
    tx.listSendRoutes(),
  );
  const row = rows.find((r) => r.ats === 'greenhouse' && r.route === 'runner');
  if (row === undefined) throw new Error('no greenhouse runner row');
  return row;
}

describe.skipIf(DATABASE_URL === undefined)('the view’s hold agrees with the switch', () => {
  const world = routeHealthWorld();

  it.each([ROUTE_HOLD_HOURS - 1, ROUTE_HOLD_HOURS + 1])(
    'after %i hours without a health row, held on the page means refused on the send path',
    async (hours) => {
      await world.openToOwner();
      const admin = await adminOf(world.q);
      await setSendRouteAgeForTest(
        { query: world.q },
        { ats: 'greenhouse', route: 'runner', audience: 'owner', changedHoursAgo: hours },
      );
      const held = (await runnerRow(world.support, admin)).heldSince !== null;
      const { allowed } = await world.allows(world.owner);
      expect(held).toBe(hours > ROUTE_HOLD_HOURS);
      expect(allowed).toBe(!held);
    },
  );
});

describe.skipIf(DATABASE_URL === undefined)(
  'the view’s record parts agree with the verdict',
  () => {
    const w = sendPilotWorld();
    let support: Database;
    let admin: string;
    beforeAll(async () => {
      support = await loginDatabase(w.tdb(), 'support');
      admin = await adminOf((text, values) => w.pool().query(text, values));
    });

    /** The page's parts, added up the way a reader of the page would. */
    const parts = (row: SendRouteView) => ({
      census: row.census?.ok === true,
      runs: row.runs.counted >= PILOT_RECORD.runs && row.runs.ok >= PILOT_RECORD.runs,
      review: row.reviewOk,
    });
    /** The row, after checking that its verdict is the function's and that its parts add up to it. */
    const agreed = async () => {
      const row = await runnerRow(support, admin);
      const met = parts(row);
      expect(row.recordComplete).toBe(await w.complete());
      expect(met.census && met.runs && met.review).toBe(row.recordComplete);
      return { row, met };
    };

    it('at every step of building a record, and of losing it again', async () => {
      // This file's own database: the route has never been opened or closed.
      await w.setOwner(w.cole);
      await w.deployed();
      expect((await agreed()).met).toEqual({ census: false, runs: false, review: false });

      // The census: too small does not count, large enough does.
      await w.census(PILOT_RECORD.censusSample - 1);
      expect((await agreed()).met.census).toBe(false);
      await w.census(PILOT_RECORD.censusSample);
      expect((await agreed()).met).toEqual({ census: true, runs: false, review: false });

      // The runs: one short is not enough.
      await w.okRuns(PILOT_RECORD.runs - 1);
      expect((await agreed()).met.runs).toBe(false);
      await w.okRuns(1);
      expect((await agreed()).met).toEqual({ census: true, runs: true, review: false });

      // The review of the deployed commit completes it.
      await w.review();
      const done = await agreed();
      expect(done.row.recordComplete).toBe(true);
      expect(done.met).toEqual({ census: true, runs: true, review: true });

      // Losing it: a bad run takes the runs away, and the page shows which part went.
      await w.badRun();
      const afterBadRun = await agreed();
      expect(afterBadRun.row.recordComplete).toBe(false);
      expect(afterBadRun.met.runs).toBe(false);

      // Twenty ok runs and a fresh review restore it; a new deployed commit then voids the review.
      await w.okRuns(PILOT_RECORD.runs);
      await w.review();
      expect((await agreed()).row.recordComplete).toBe(true);
      await w.deployed(OTHER_COMMIT);
      const afterDeploy = await agreed();
      expect(afterDeploy.row.recordComplete).toBe(false);
      expect(afterDeploy.met).toEqual({ census: true, runs: true, review: false });
    });
  },
);
