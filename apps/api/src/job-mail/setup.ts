/**
 * Set-up of Gmail's forwarding (T-1017, docs/design/T-1013.md section 8, ADR-0043). The person starts a
 * set-up; Gmail's confirmation code, when it comes to our address, is sealed by the mail service under a
 * key of its own. Here it is opened once for the person who started the set-up and shown to them alone.
 * It is never logged, never sent to a model, never returned by any other route, and never entered by us.
 */
import { AppError, type JobMailSetup } from '@autopilot/contracts';
import type { MailSetupReader, UserKey } from '@autopilot/crypto';
import { newTestId, readReplyAddresses, testMarkHash, testMarkOfId } from '@autopilot/inbox';
import {
  enqueueOutbox,
  listMailAddresses,
  markTestSent,
  readOpenMailSetup,
  type MailSetupRow,
  startMailSetup,
  takeSetupCode,
  type Tx,
} from '@autopilot/db';
import { currentOrigin, writeAudit } from '@autopilot/observability';
import type { UserTx } from '../deps';
import type { JobMailService } from './types';

export interface SetupOptions {
  readonly keys: Pick<MailSetupReader, 'open'>;
  readonly keyring: { get(userId: string): Promise<UserKey> };
  readonly db: { withUserTx<T>(userId: string, fn: (tx: UserTx) => Promise<T>): Promise<T> };
}

const none: JobMailSetup = {
  open: false,
  expiresAt: null,
  codeReady: false,
  shown: false,
  forwardingAddress: null,
  test: 'none',
};

export function createSetupActions(
  opts: SetupOptions | undefined,
): Pick<JobMailService, 'setupGet' | 'setupStart' | 'setupShow' | 'setupTest'> {
  const need = (): SetupOptions => {
    if (opts === undefined) throw new AppError('not_found', 'Not found');
    return opts;
  };
  const view = async (tx: Tx, key: UserKey, userId: string): Promise<JobMailSetup> => {
    const now = new Date();
    const row = await readOpenMailSetup(tx, userId);
    if (row === null) return none;
    const where = await readForwardingAddress(tx, key, userId);
    return {
      open: true,
      expiresAt: row.expiresAt.toISOString(),
      codeReady: row.hasCode && !row.shown,
      shown: row.shown,
      forwardingAddress: where,
      test: testState(row, now),
    };
  };
  return {
    async setupGet(userId) {
      const o = need();
      const key = await o.keyring.get(userId);
      return o.db.withUserTx(userId, (t) => view(t as Tx, key, userId));
    },
    async setupStart(userId) {
      const o = need();
      const key = await o.keyring.get(userId);
      return o.db.withUserTx(userId, async (t) => {
        const tx = t as Tx;
        const address = (await listMailAddresses(tx, userId)).find(
          (r) => r.way === 'forwarding' && r.state === 'active' && !r.replaced,
        );
        if (address === undefined) throw new AppError('not_found', 'Not found');
        await startMailSetup(tx, userId, address.id);
        await writeAudit(tx, {
          userId,
          actor: `user:${userId}`,
          action: 'job_mail.setup_start',
          target: { type: 'user', id: userId },
          reason: 'user_request',
        });
        return view(tx, key, userId);
      });
    },
    async setupTest(userId) {
      const o = need();
      const key = await o.keyring.get(userId);
      return o.db.withUserTx(userId, async (t) => {
        const tx = t as Tx;
        const row = await readOpenMailSetup(tx, userId);
        if (row === null) throw new AppError('not_found', 'Not found');
        if (row.testSentAt !== null && Date.now() - row.testSentAt.getTime() < 60_000)
          throw new AppError('rate_limited', 'Wait a minute before sending another test.');
        const testId = newTestId();
        await markTestSent(tx, userId, testMarkHash(testMarkOfId(testId)));
        // In the same transaction: a test is marked sent only if its message is queued.
        await enqueueOutbox(tx, {
          userId,
          topic: 'notify.mail_test',
          payload: { userId, testId },
          trace: currentOrigin(),
          idempotencyKey: `mail_test:${userId}:${testId}`,
        });
        await writeAudit(tx, {
          userId,
          actor: `user:${userId}`,
          action: 'job_mail.setup_test',
          target: { type: 'user', id: userId },
          reason: 'user_request',
        });
        return view(tx, key, userId);
      });
    },
    async setupShow(userId) {
      const o = need();
      // The sealed code leaves the row in the statement that takes it, so two readers cannot both get it.
      // The audit is written in the same transaction: a failed write gives the person nothing.
      const taken = await o.db.withUserTx(userId, async (t) => {
        const tx = t as Tx;
        const row = await readOpenMailSetup(tx, userId);
        if (row === null || !row.hasCode || row.shown) return null;
        const sealed = await takeSetupCode(tx, userId, row.id);
        if (sealed === null) return null;
        await writeAudit(tx, {
          userId,
          actor: `user:${userId}`,
          action: 'job_mail.setup_show',
          target: { type: 'user', id: userId },
          reason: 'user_request',
        });
        return { id: row.id, sealed };
      });
      if (taken === null) throw new AppError('not_found', 'Not found');
      return { code: await o.keys.open(userId, taken.id, taken.sealed) };
    },
  };
}

/** "Works" once it came back; "missing" when 10 minutes passed without it (T-1017 AC 3). */
const TEST_WAIT_MS = 10 * 60_000;
function testState(row: MailSetupRow, now: Date): JobMailSetup['test'] {
  if (row.testSentAt === null) return 'none';
  if (row.testSeenAt !== null) return 'works';
  return now.getTime() - row.testSentAt.getTime() > TEST_WAIT_MS ? 'missing' : 'sent';
}

async function readForwardingAddress(tx: Tx, key: UserKey, userId: string): Promise<string | null> {
  return (await readReplyAddresses(tx, key, userId, null)).forwardingAddress;
}
