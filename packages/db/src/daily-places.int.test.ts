/**
 * T-1010 (real Postgres 16): the automatic daily limit counts every application sent that day,
 * whoever pressed. One table over the four ways an application is sent, and the two ways a place
 * comes back or never was taken. The send check and the placer read the same rule.
 */
import { randomUUID } from 'node:crypto';
import { SEND_APPROVAL_VERSION } from '@autopilot/contracts';
import { testTraceOrigin } from '@autopilot/contracts/testing';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  createTestDatabase,
  DATABASE_URL,
  insertTestSnapshot,
  loginDatabase,
  seedApplication,
  type TestDatabase,
} from './__tests__/db.js';
import { applyTransition } from './applications.js';
import type { Database } from './client.js';
import { placesTakenToday } from './daily-places.js';
import { placerReservedToday } from './queue-reserve.js';
import { writeGrant } from './send-approval.js';
import { withUserTx } from './tx.js';

type Step = Pick<Parameters<typeof applyTransition>[1], 'event' | 'reason'> & {
  automatic?: true;
};

const AUTOMATIC: Step[] = [{ event: 'start_submit', automatic: true }];
const SEEN: Step[] = [{ event: 'mark_submitted_manually', reason: 'extension_observed' }];

describe.skipIf(DATABASE_URL === undefined)(
  'T-1010 what takes a place under the daily limit',
  () => {
    let tdb: TestDatabase;
    let app: Database;
    let profile: string;
    const user = randomUUID();
    const approvalId = randomUUID();
    const dayStart = new Date();
    dayStart.setUTCHours(0, 0, 0, 0);

    const walk = async (from: string, steps: readonly Step[]) => {
      const id = await seedApplication(tdb.pool, { userId: user, state: from, profileId: profile });
      await insertTestSnapshot(tdb.pool, user, id);
      for (const s of steps)
        await withUserTx(app, user, (tx) =>
          applyTransition(tx, {
            applicationId: id,
            event: s.event,
            actor: s.automatic ? 'worker:auto_runner' : `user:${user}`,
            trace: testTraceOrigin(),
            ...(s.reason === undefined ? {} : { reason: s.reason }),
            ...(s.automatic ? { approvalId } : {}),
          }),
        );
      return id;
    };
    const taken = (except: string | null = null) =>
      withUserTx(app, user, (tx) => placesTakenToday(tx, user, except, dayStart));
    const placerSees = async () =>
      (await withUserTx(app, user, (tx) => placerReservedToday(tx, user, profile, dayStart)))
        .person;

    beforeAll(async () => {
      tdb = await createTestDatabase();
      app = await loginDatabase(tdb, 'app');
      await tdb.pool.query('INSERT INTO users (id, workos_user_id, email) VALUES ($1, $2, $3)', [
        user,
        `w_${user}`,
        `${user}@example.test`,
      ]);
      profile =
        (
          await tdb.pool.query<{ id: string }>(
            "INSERT INTO profiles (user_id, name) VALUES ($1, 'main') RETURNING id",
            [user],
          )
        ).rows[0]?.id ?? '';
      await withUserTx(app, user, (tx) =>
        writeGrant(tx, user, {
          approvalId,
          textVersion: SEND_APPROVAL_VERSION,
          scope: {
            profileIds: [profile],
            dailyLimit: 5,
            minFit: 50,
            excludedCompanyIds: [],
            answerGroups: ['contact'],
          },
          client: 'web',
          at: new Date(),
        }),
      );
    });
    afterAll(async () => {
      await tdb.drop();
    });

    it.each<[string, string, Step[], 0 | 1]>([
      ['sent automatically', 'auto_ready', [...AUTOMATIC, { event: 'submit_succeeded' }], 1],
      ['an automatic send past its click, not yet finished', 'auto_ready', AUTOMATIC, 1],
      [
        'sent by the person’s one press in the app',
        'approved',
        [{ event: 'start_submit' }, { event: 'submit_succeeded' }],
        1,
      ],
      ['the person’s own press, not yet sent', 'approved', [{ event: 'start_submit' }], 0],
      ['seen by the extension on the employer’s page', 'awaiting_review', SEEN, 1],
      ['marked as sent by hand', 'awaiting_review', [{ event: 'mark_submitted_manually' }], 1],
      [
        'seen by the extension, then undone by the person',
        'awaiting_review',
        [...SEEN, { event: 'undo_observed_submit' }],
        0,
      ],
      ['only prepared', 'awaiting_review', [], 0],
    ])('T-1010 AC 2: %s', async (_name, from, steps, places) => {
      const before = await taken();
      const seenBefore = await placerSees();
      const id = await walk(from, steps);
      expect((await taken()) - before).toBe(places);
      // The placer leaves the same room (AC 5), and the application never counts against itself.
      expect((await placerSees()) - seenBefore).toBe(places);
      expect(await taken(id)).toBe(before);
    });

    it('T-1010 AC 2: one application is one place, however often it was tried', async () => {
      const before = await taken();
      await walk('auto_ready', [
        ...AUTOMATIC,
        { event: 'submit_failed_retryable', automatic: true },
        { event: 'retry_submit', automatic: true },
        { event: 'submit_succeeded' },
      ]);
      expect((await taken()) - before).toBe(1);
    });

    it('an application sent on an earlier day, or by someone else, takes none of today’s places', async () => {
      const before = await taken();
      await seedApplication(tdb.pool, {
        userId: user,
        state: 'submitted',
        submittedAt: new Date(dayStart.getTime() - 1),
      });
      const other = randomUUID();
      await tdb.pool.query('INSERT INTO users (id, workos_user_id, email) VALUES ($1, $2, $3)', [
        other,
        `w_${other}`,
        `${other}@example.test`,
      ]);
      await seedApplication(tdb.pool, {
        userId: other,
        state: 'submitted',
        submittedAt: new Date(),
      });
      expect(await taken()).toBe(before);
      await seedApplication(tdb.pool, { userId: user, state: 'submitted', submittedAt: dayStart });
      expect(await taken()).toBe(before + 1);
    });
  },
);
