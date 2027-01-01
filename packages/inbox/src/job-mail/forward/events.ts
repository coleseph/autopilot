/**
 * What SES's words do to one forward (T-1016 section 4, the table). A pure function: the same event
 * twice, or out of order, gives the same row. The service reads the row, calls this, writes the result.
 */
export type SesEvent =
  | { readonly kind: 'Send'; readonly try: number; readonly at: Date }
  | { readonly kind: 'Delivery'; readonly try: number; readonly at: Date }
  | { readonly kind: 'DeliveryDelay'; readonly try: number; readonly at: Date }
  | {
      readonly kind: 'Bounce';
      readonly try: number;
      readonly at: Date;
      readonly type: 'Transient' | 'Permanent' | 'Undetermined';
      readonly subType: string;
    }
  | { readonly kind: 'Reject'; readonly try: number; readonly at: Date }
  | { readonly kind: 'Complaint'; readonly try: number; readonly at: Date };

export interface ForwardRow {
  readonly tries: number;
  readonly acceptedAt: Date | null;
  readonly deliveredAt: Date | null;
  readonly delayedAt: Date | null;
  readonly nextTryAt: Date | null;
  readonly wantsText: boolean;
}

export interface Effect {
  readonly row: ForwardRow;
  /** The message moves to `forwarded` (object deleted by the caller). */
  readonly forwarded: boolean;
  /** The message is held for this reason. */
  readonly held: 'virus' | null;
  /** A failed try: the caller counts it, and holds as `refused` after the second. */
  readonly failedTry: boolean;
  /** `refusals` goes up by one (a permanent bounce), or back to 0 (a delivery). */
  readonly refusals: 'up' | 'reset' | null;
  /** The person marked it as spam: pause now. */
  readonly complaint: boolean;
  readonly lastResult:
    | 'bounced'
    | 'soft_bounced'
    | 'complained'
    | 'rejected_form'
    | 'rejected_virus'
    | 'refused_address'
    | null;
}

/** Minutes to wait after the n-th failed try; every 6 hours after the fourth. */
export const RETRY_MINUTES = [1, 5, 30, 120] as const;
export const retryAfterMinutes = (failed: number): number => RETRY_MINUTES[failed - 1] ?? 360;

const FORM_REFUSED = new Set(['ContentRejected', 'AttachmentRejected', 'MessageTooLarge']);

const none = (row: ForwardRow): Effect => ({
  row,
  forwarded: false,
  held: null,
  failedTry: false,
  refusals: null,
  complaint: false,
  lastResult: null,
});

export function applyEvent(row: ForwardRow, e: SesEvent): Effect {
  // An event for an older try: only a delivery and a complaint count (the message did arrive).
  if (e.try < row.tries && e.kind !== 'Delivery' && e.kind !== 'Complaint') return none(row);
  switch (e.kind) {
    case 'Send':
      return none(row.acceptedAt === null ? { ...row, acceptedAt: e.at } : row);
    case 'Delivery':
      return {
        ...none({ ...row, deliveredAt: row.deliveredAt ?? e.at, nextTryAt: null }),
        forwarded: true,
        refusals: 'reset',
      };
    case 'DeliveryDelay':
      // SES goes on trying by itself: we send nothing more.
      return none(row.delayedAt === null ? { ...row, delayedAt: e.at } : row);
    case 'Reject':
      if (row.deliveredAt !== null) return none(row);
      return { ...none({ ...row, nextTryAt: null }), held: 'virus', lastResult: 'rejected_virus' };
    case 'Complaint':
      return { ...none(row), complaint: true, lastResult: 'complained' };
    case 'Bounce': {
      if (row.deliveredAt !== null) return none(row);
      if (e.type === 'Transient' && e.subType === 'AutoReply') return none(row);
      if (e.type === 'Transient' && FORM_REFUSED.has(e.subType))
        return {
          ...none({ ...row, wantsText: true, nextTryAt: e.at }),
          lastResult: 'rejected_form',
        };
      const permanent = e.type === 'Permanent';
      return {
        ...none(row),
        failedTry: true,
        refusals: permanent ? 'up' : null,
        lastResult: permanent ? 'refused_address' : 'soft_bounced',
      };
    }
  }
}
