/**
 * Outreach contacts and the recipient opt-out (T-604 sections 6 and 10). The opt-out is public:
 * it answers the same for any address, is capped globally per day (an alarm, then 429), and runs
 * under the subjectless `contact_optout` scope, which touches no table and records no address.
 */
import { AppError } from '@autopilot/contracts';
import {
  addUserContact,
  auditEvents,
  contactEmailHash,
  listContacts,
  normalizeEmail,
  requestAgentRun,
  type DataAccess,
  type Tx,
} from '@autopilot/db';
import {
  createContactSuppression,
  markContactSuppressed,
  recordOptOut,
  type ContactKey,
} from '@autopilot/agents';
import { currentOrigin } from '@autopilot/observability';
import type { KvStore } from '@autopilot/kv';
import type { Logger, UserTx } from '../deps';
import type { OutreachService } from './types';

/**
 * Global opt-out requests per UTC day that raise an alarm. Past it requests are still recorded:
 * a working opt-out is a legal requirement and a refusal would make the link a denial target.
 * The per-IP limit (5 an hour) is the brake.
 */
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

async function addContact(
  t: Tx,
  c: {
    readonly suppressed: (tx: Tx, email: string) => Promise<boolean>;
    readonly key: Parameters<typeof contactEmailHash>[0];
  },
  userId: string,
  body: Parameters<OutreachService['add']>[2],
): ReturnType<OutreachService['add']> {
  if (await c.suppressed(t, body.email)) return 'suppressed';
  const result = await addUserContact(t, userId, {
    companyId: null,
    jobId: body.jobId ?? null,
    name: body.name,
    roleTitle: body.roleTitle ?? null,
    email: normalizeEmail(body.email),
    emailHash: contactEmailHash(c.key, body.email),
    roleBucket: body.roleBucket ?? null,
    source: 'user',
    sourceUrl: null,
  });
  if (result === 'added')
    await t.insert(auditEvents).values({
      userId,
      actor: `user:${userId}`,
      action: 'contact.add',
      targetType: 'contact',
      reason: 'user_request',
    });
  return result;
}

async function recordRecipientOptOut(
  data: OutreachServiceOptions['data'],
  keys: OutreachServiceOptions['keys'],
  email: string,
): Promise<void> {
  const trace = currentOrigin();
  await data.withSystemTx(
    {
      scope: 'contact_optout',
      reason: 'recipient opt-out from outreach',
      trace,
    },
    async (tx) => {
      await recordOptOut(tx, keys, email, 'recipient_link');
      // No address, no hash: the trace id only.
      await tx.insert(auditEvents).values({
        userId: null,
        actor: 'system:outreach',
        action: 'outreach.optout',
        targetType: 'system_scope',
        targetId: 'contact_optout',
        reason: 'consent_withdrawn',
        traceId: trace.traceId,
      });
    },
  );
}

export function createOutreachService(opts: OutreachServiceOptions): OutreachService {
  const { data, kv, keys, logger } = opts;
  const suppressed = createContactSuppression(keys);
  const newest = [...keys].sort((a, b) => b.version - a.version)[0];
  if (newest === undefined) throw new Error('no contact key configured');
  const now = () => opts.now?.() ?? new Date();

  return {
    list: (tx, page) => listContacts(db(tx), page.limit + 1, page.offset),

    add: (tx, userId, body) => addContact(db(tx), { suppressed, key: newest.key }, userId, body),

    async markSuppressed(tx, userId, contactId) {
      const r = await markContactSuppressed(db(tx), keys, contactId);
      if (r === 'not_found') throw new AppError('not_found', 'Not found');
      if (r === 'no_address')
        throw new AppError('invalid_request', 'This contact has no address to suppress');
      await db(tx)
        .insert(auditEvents)
        .values({
          userId,
          actor: `user:${userId}`,
          action: 'contact.mark_suppressed',
          targetType: 'contact',
          targetId: contactId,
          reason: 'user_request',
        });
    },

    startRun: (tx, userId) =>
      requestAgentRun(db(tx), userId, {
        agentType: 'outreach',
        now: now(),
        trace: currentOrigin(),
      }),

    async optOut(email) {
      const day = now().toISOString().slice(0, 10);
      const n = await kv.incr(`optout:day:${day}`, 86_400);
      // Alarm at the cap and every 1,000 after it; never refuse, never log the address.
      if (n > OPTOUT_DAILY_CAP && (n - OPTOUT_DAILY_CAP) % 1000 === 1)
        logger.error({ alarm: 'optout_daily_cap', count: n }, 'recipient opt-out daily cap passed');
      await recordRecipientOptOut(data, keys, email);
    },
  };
}
