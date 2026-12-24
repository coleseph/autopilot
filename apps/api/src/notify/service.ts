/**
 * The public unsubscribe redeem (T-717 section 5). The token is the only credential: the service
 * hashes it under every retained K_notify version (a rotation never strands links already sent) and
 * calls the notify_unsubscribe definer, which resolves the user itself and always answers true. The
 * subjectless scope `notification_unsubscribe` writes the audit trail of the use; the token and its
 * hash are never logged or audited.
 */
import { redeemUnsubscribe, unsubscribeTokenHash, type DataAccess } from '@autopilot/db';
import type { NotifyService } from './types';

import { currentOrigin } from '@autopilot/observability';
export interface NotifyKey {
  readonly version: number;
  readonly key: Uint8Array;
}

export interface NotifyServiceOptions {
  readonly data: DataAccess;
  /** K_notify, every retained version (at most eight are tried). */
  readonly keys: readonly NotifyKey[];
}

export function createNotifyService(opts: NotifyServiceOptions): NotifyService {
  const keys = [...opts.keys].sort((a, b) => b.version - a.version).slice(0, 8);
  if (keys.length === 0) throw new Error('no notify key configured');
  return {
    async unsubscribe(token, kind) {
      await opts.data.withSystemTx(
        {
          scope: 'notification_unsubscribe',
          reason: 'unsubscribe link from an email',
          trace: currentOrigin(),
        },
        async (tx) => {
          for (const k of keys)
            await redeemUnsubscribe(tx, unsubscribeTokenHash(k.key, token), kind);
        },
      );
    },
  };
}
