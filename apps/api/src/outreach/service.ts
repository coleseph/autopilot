/**
 * Outreach contacts and the recipient opt-out (T-604 sections 6 and 10). The opt-out is public:
 * it answers the same for any address, is capped globally per day (an alarm, then 429), and runs
 * under the subjectless `contact_optout` scope, which touches no table and records no address.
 */
import { AppError } from '@autopilot/contracts';
import {
  addUserContact,
  contactEmailHash,
  listContacts,
  normalizeEmail,
  type DataAccess,
  type Tx,
} from '@autopilot/db';
import {
  createContactSuppression,
  markContactSuppressed,
  recordOptOut,
  type ContactKey,
} from '@autopilot/agents';
import { randomUUID } from 'node:crypto';
import type { KvStore } from '../auth/types';
import type { Logger, UserTx } from '../deps';
import type { OutreachService } from './types';

/** Global opt-out requests per UTC day before further ones are refused (alarmed). */
export const OPTOUT_DAILY_CAP = 1000;

export interface OutreachServiceOptions {
  data: DataAccess;
  kv: Pick<KvStore, 'incr'>;
  /** Platform contact keys from Secrets Manager, every retained version; the newest hashes. */
  keys: readonly ContactKey[];
  logger: Logger;
  now?: () => Date;
}

const db = (tx: UserTx): Tx => tx as Tx;

export function createOutreachService(opts: OutreachServiceOptions): OutreachService {
  const { data, kv, keys, logger } = opts;
  const suppressed = createContactSuppression(keys);
  const newest = [...keys].sort((a, b) => b.version - a.version)[0];
  if (newest === undefined) throw new Error('no contact key configured');
  const now = () => opts.now?.() ?? new Date();

  return {
    list: (tx) => listContacts(db(tx)),

    async add(tx, userId, body) {
      const t = db(tx);
      if (await suppressed(t, body.email)) return 'suppressed';
      return addUserContact(t, userId, {
        companyId: null,
        jobId: body.jobId ?? null,
        name: body.name,
        roleTitle: body.roleTitle ?? null,
        email: normalizeEmail(body.email),
        emailHash: contactEmailHash(newest.key, body.email),
        roleBucket: body.roleBucket ?? null,
        source: 'user',
        sourceUrl: null,
      });
    },

    async markSuppressed(tx, contactId) {
      const r = await markContactSuppressed(db(tx), keys, contactId);
      if (r === 'not_found') throw new AppError('not_found', 'Not found');
      if (r === 'no_address')
        throw new AppError('invalid_request', 'This contact has no address to suppress');
    },

    async optOut(email) {
      const day = now().toISOString().slice(0, 10);
      const n = await kv.incr(`optout:day:${day}`, 86_400);
      if (n > OPTOUT_DAILY_CAP) {
        // No address in the log line.
        logger.error(
          { alarm: 'optout_daily_cap', count: n },
          'recipient opt-out daily cap reached',
        );
        throw new AppError('rate_limited', 'Too many requests; try again tomorrow');
      }
      await data.withSystemTx(
        {
          scope: 'contact_optout',
          reason: 'recipient opt-out from outreach',
          traceId: `optout:${randomUUID()}`,
        },
        (tx) => recordOptOut(tx, keys, email, 'recipient_link'),
      );
    },
  };
}
