/**
 * Interview queue service (T-506). Items are made by the Gmail triage worker; this only lists
 * them and records what the user does. A move that does not fit the item's state is a conflict.
 */
import { AppError, type InterviewItem } from '@autopilot/contracts';
import {
  dismissInterviewItem,
  interviewItemOwned,
  listInterviewItems,
  markInterviewScheduled,
  markInterviewThankYouSent,
  type Tx,
} from '@autopilot/db';
import type { UserTx } from '../deps';
import type { InterviewResult, InterviewsService } from './types';

const db = (tx: UserTx): Tx => tx as Tx;

function done(itemId: string, ok: boolean, status: InterviewResult['status']): InterviewResult {
  if (!ok) throw new AppError('conflict', 'This interview cannot be changed that way right now');
  return { itemId, status };
}

export function createInterviewsService(opts: { now?: () => Date } = {}): InterviewsService {
  const now = opts.now ?? (() => new Date());
  return {
    owns: (tx, userId, itemId) => interviewItemOwned(db(tx), userId, itemId),

    async list(tx, userId): Promise<InterviewItem[]> {
      const rows = await listInterviewItems(db(tx), userId);
      return rows.map((r) => ({
        id: r.id,
        applicationId: r.applicationId,
        schedulingUrl: r.schedulingUrl,
        provider: r.provider,
        senderVerified: r.senderVerified,
        replyBy: r.replyBy?.toISOString() ?? null,
        scheduledAt: r.scheduledAt?.toISOString() ?? null,
        thankYouSentAt: r.thankYouSentAt?.toISOString() ?? null,
        status: r.status,
        createdAt: r.createdAt.toISOString(),
      }));
    },

    async schedule(tx, userId, itemId, scheduledAt) {
      return done(
        itemId,
        await markInterviewScheduled(db(tx), userId, itemId, scheduledAt),
        'scheduled',
      );
    },

    async thankYou(tx, userId, itemId) {
      return done(itemId, await markInterviewThankYouSent(db(tx), userId, itemId, now()), 'done');
    },

    async dismiss(tx, userId, itemId) {
      return done(itemId, await dismissInterviewItem(db(tx), userId, itemId), 'dismissed');
    },
  };
}
