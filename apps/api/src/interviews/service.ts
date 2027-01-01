/**
 * Interview queue service (T-506). Items are made by the Gmail triage worker; this only lists
 * them and records what the user does. A move that does not fit the item's state is a conflict.
 */
import { AppError, type InterviewItem } from '@autopilot/contracts';
import {
  listInvitationDetails,
  setInterviewKind,
  type InvitationDetails,
  dismissInterviewItem,
  interviewItemOwned,
  linkInterviewItem,
  userTimeZone,
  listInterviewItems,
  markInterviewScheduled,
  markInterviewThankYouSent,
  storyOwned,
  type StoryEdit,
  type Tx,
} from '@autopilot/db';
import { currentOrigin } from '@autopilot/observability';
import type { UserTx } from '../deps';
import { editOwnStory, hideOwnStory, readPrepPack, regeneratePrepPack } from './prep';
import type { InterviewResult, InterviewsService, StoryEditBody } from './types';

const db = (tx: UserTx): Tx => tx as Tx;

/** Keeps only the parts the request named (an absent key is unchanged, null clears it). */
function storyEdit(body: StoryEditBody): StoryEdit {
  const out: Record<string, string | null> = {};
  for (const k of ['title', 'situation', 'task', 'action', 'result'] as const)
    if (body[k] !== undefined) out[k] = body[k];
  return out;
}

function done(itemId: string, ok: boolean, status: InterviewResult['status']): InterviewResult {
  if (!ok) throw new AppError('conflict', 'This interview cannot be changed that way right now');
  return { itemId, status };
}

type ItemRow = Awaited<ReturnType<typeof listInterviewItems>>[number];

function itemView(
  r: ItemRow,
  timeZone: string | null,
  details: InvitationDetails | undefined,
): InterviewItem {
  return {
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
    timeZone,
    cancelledAt: r.cancelledAt?.toISOString() ?? null,
    kind: r.kind,
    kindSource: r.kindSource,
    invitation:
      details === undefined
        ? null
        : {
            endsAt: details.endsAt?.toISOString() ?? null,
            timeZone: details.timeZone,
            location: details.location,
            meetingUrl: details.meetingUrl,
            format: details.format,
            interviewers: [...details.interviewers],
          },
  };
}

async function setKindFor(
  tx: UserTx,
  userId: string,
  itemId: string,
  kind: NonNullable<InterviewItem['kind']>,
): Promise<InterviewResult> {
  const outcome = await setInterviewKind(db(tx), userId, itemId, kind);
  if (outcome === 'not_found') throw new AppError('not_found', 'Not found');
  if (outcome === 'closed')
    throw new AppError('conflict', 'This interview cannot be changed that way right now');
  const status = (await listInterviewItems(db(tx), userId)).find((r) => r.id === itemId)?.status;
  return { itemId, status: status ?? 'to_schedule' };
}

export function createInterviewsService(opts: { now?: () => Date } = {}): InterviewsService {
  const now = opts.now ?? (() => new Date());
  return {
    owns: (tx, userId, itemId) => interviewItemOwned(db(tx), userId, itemId),

    async list(tx, userId, page): Promise<InterviewItem[]> {
      const timeZone = await userTimeZone(db(tx), userId);
      const rows = await listInterviewItems(db(tx), userId, {
        limit: page.limit + 1,
        offset: page.offset,
      });
      const details = await listInvitationDetails(
        db(tx),
        userId,
        rows.map((r) => r.id),
      );
      return rows.map((r) => itemView(r, timeZone, details.get(r.id)));
    },

    async schedule(tx, userId, itemId, scheduledAt) {
      return done(
        itemId,
        await markInterviewScheduled(db(tx), userId, itemId, scheduledAt),
        'scheduled',
      );
    },

    async link(tx, userId, itemId, applicationId) {
      const outcome = await linkInterviewItem(
        db(tx),
        userId,
        itemId,
        applicationId,
        currentOrigin(),
      );
      if (outcome === 'not_found') throw new AppError('not_found', 'Not found');
      if (outcome === 'closed')
        throw new AppError('conflict', 'This interview cannot be changed that way right now');
      const status = (await listInterviewItems(db(tx), userId)).find(
        (r) => r.id === itemId,
      )?.status;
      return { itemId, status: status ?? 'to_schedule' };
    },

    setKind: (tx, userId, itemId, kind) => setKindFor(tx, userId, itemId, kind),

    async thankYou(tx, userId, itemId) {
      return done(itemId, await markInterviewThankYouSent(db(tx), userId, itemId, now()), 'done');
    },

    async dismiss(tx, userId, itemId) {
      return done(itemId, await dismissInterviewItem(db(tx), userId, itemId), 'dismissed');
    },

    prepPack: (tx, userId, itemId) => readPrepPack(db(tx), userId, itemId),
    regeneratePrepPack: (tx, userId, itemId, stage) =>
      regeneratePrepPack(db(tx), userId, itemId, stage),
    ownsStory: (tx, userId, storyId) => storyOwned(db(tx), userId, storyId),
    editStory: (tx, userId, storyId, body) =>
      editOwnStory(db(tx), userId, storyId, storyEdit(body)),
    hideStory: (tx, userId, storyId) => hideOwnStory(db(tx), userId, storyId),
  };
}
