import type { UNSUBSCRIBE_KINDS } from '@autopilot/contracts';

/** The seam the unsubscribe route uses (T-717); tests inject a fake. */
export interface NotifyService {
  /** Redeem an unsubscribe link. Identical outcome whether or not the token matched. */
  unsubscribe(token: string, kind: (typeof UNSUBSCRIBE_KINDS)[number]): Promise<void>;
}
