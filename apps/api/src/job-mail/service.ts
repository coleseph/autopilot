/**
 * Employers' replies in the app (T-1015, docs/design/T-1013.md 3.5 and 5). Reads what the sorter
 * recorded and groups it: what needs the person first, the rest, rejections together and quiet, and
 * sign-in mail apart. It shows no text, code or link, because none is stored in these rows.
 */
import type { JobMailGroup, JobMailItem } from '@autopilot/contracts';
import { listJobMail, type JobMailRow, type Tx } from '@autopilot/db';
import type { UserTx } from '../deps';
import type { JobMailService } from './types';

/** A mail of any category that is held needs the person; a sign-in code and a rejection stay apart. */
export function groupOf(row: Pick<JobMailRow, 'category' | 'state'>): JobMailGroup {
  if (row.category === 'verification_code') return 'sign_in';
  if (row.state === 'held') return 'needs_you';
  switch (row.category) {
    case 'rejection':
      return 'rejections';
    case 'auto_ack':
      return 'other';
    case 'other':
      return 'other';
    default:
      // An interview, an assessment, a recruiter, and a message that was never sorted.
      return 'needs_you';
  }
}

export function toItem(r: JobMailRow): JobMailItem {
  return {
    id: r.id,
    group: groupOf(r),
    category: r.category,
    senderDomain: r.senderDomain,
    receivedAt: r.receivedAt.toISOString(),
    state: r.state,
    heldReason: r.heldReason,
    way: r.way,
    applicationId: r.applicationId,
    toldAt: r.toldAt === null ? null : r.toldAt.toISOString(),
  };
}

export function createJobMailService(): JobMailService {
  return {
    async list(tx: unknown, userId, page) {
      const rows = await listJobMail(tx as UserTx as Tx, userId, page.limit + 1, page.offset);
      return rows.map(toItem);
    },
  };
}
