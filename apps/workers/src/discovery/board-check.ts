/** The record a board's outcome leaves on the board (T-950 §D3, T-828 D2), apart from the crawl tick. */
import type { BoardCheck, RunStats } from '@autopilot/db';
import { isBoardNotFound, type RecordedOutcome } from '@autopilot/sources';

export function toBoardCheck(outcome: RecordedOutcome, stats: RunStats): BoardCheck {
  switch (outcome.status) {
    case 'ok':
      return {
        status: 'ok',
        etag: outcome.etag,
        lastModified: outcome.lastModified,
        listingHash: outcome.listingHash,
        changed: outcome.changed,
        swept: outcome.swept,
        next: outcome.next,
        listing: {
          listed: stats.listed,
          elsewhere: stats.elsewhere,
          complete: stats.complete,
          markedMissing: stats.markedMissing,
        },
      };
    case 'not_modified':
      return {
        status: 'not_modified',
        next: outcome.next,
        ...(outcome.etag === undefined ? {} : { etag: outcome.etag }),
        ...(outcome.lastModified === undefined ? {} : { lastModified: outcome.lastModified }),
      };
    case 'paused':
      return { status: 'paused', reason: outcome.reason, hostWide: outcome.hostWide };
    case 'unsupported':
      return { status: 'unsupported' };
    // T-829: a 404 or 410 counts towards retiring the board; any other failure is just a failure.
    case 'failed':
      return isBoardNotFound(outcome.error)
        ? { status: 'gone' }
        : { status: 'failed', reason: outcome.reason ?? 'unexpected' };
  }
}
