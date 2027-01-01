/** T-828 D2: which outcomes leave a row in the crawl ledger, and the row they leave. */
import type { CrawlFailReason } from '@autopilot/contracts';
import { isBoardNotFound, type RecordedOutcome } from '@autopilot/sources';

export interface LedgerKind {
  readonly outcome: 'ok' | 'failed' | 'paused';
  readonly reason: CrawlFailReason | null;
}

/**
 * A run that learned nothing writes no row: a 304 and an unchanged listing would be most of
 * 200,000 rows a day. An unchanged answer moves `read_ok_at` on the board instead.
 */
export function ledgerKind(outcome: RecordedOutcome): LedgerKind | null {
  switch (outcome.status) {
    case 'ok':
      return { outcome: 'ok', reason: null };
    case 'paused':
      return { outcome: 'paused', reason: null };
    case 'unsupported':
      return { outcome: 'failed', reason: 'no_connector' };
    case 'failed':
      return {
        outcome: 'failed',
        reason: isBoardNotFound(outcome.error)
          ? 'board_not_found'
          : (outcome.reason ?? 'unexpected'),
      };
    case 'not_modified':
      return null;
  }
}
