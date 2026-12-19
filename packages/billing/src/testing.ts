/**
 * In-memory Stripe for tests (design section 12). It keeps subscriptions per customer and records
 * every write, with idempotency keys honored the way Stripe honors them: a repeated key repeats
 * nothing.
 */
import type { RefundOutcome, StripePort, StripeSubscriptionSnapshot } from './port.js';

export interface FakeStripeCall {
  readonly op: 'cancel' | 'refund';
  readonly subscriptionId: string;
  readonly idempotencyKey: string;
}

export class FakeStripe implements StripePort {
  private readonly subs = new Map<string, StripeSubscriptionSnapshot>();
  private readonly paid = new Set<string>();
  private readonly seenKeys = new Set<string>();
  readonly calls: FakeStripeCall[] = [];
  /** Number of list calls, so tests can check a sync read Stripe. */
  listCount = 0;
  /** When set, every call rejects with this error (Stripe down). */
  failWith: Error | null = null;

  /** Put (or replace) a subscription; `paid` marks its latest invoice as refundable. */
  put(sub: StripeSubscriptionSnapshot, options: { paid?: boolean } = {}): void {
    this.subs.set(sub.id, sub);
    if (options.paid === true) this.paid.add(sub.id);
  }

  get(id: string): StripeSubscriptionSnapshot | undefined {
    return this.subs.get(id);
  }

  listSubscriptions(customerId: string): Promise<readonly StripeSubscriptionSnapshot[]> {
    this.listCount += 1;
    if (this.failWith !== null) return Promise.reject(this.failWith);
    return Promise.resolve([...this.subs.values()].filter((s) => s.customerId === customerId));
  }

  cancelSubscription(subscriptionId: string, idempotencyKey: string): Promise<void> {
    if (this.failWith !== null) return Promise.reject(this.failWith);
    const sub = this.subs.get(subscriptionId);
    if (sub === undefined)
      return Promise.reject(new Error(`no such subscription ${subscriptionId}`));
    if (this.seenKeys.has(`cancel:${idempotencyKey}`) || sub.status === 'canceled') {
      return Promise.resolve();
    }
    this.seenKeys.add(`cancel:${idempotencyKey}`);
    this.calls.push({ op: 'cancel', subscriptionId, idempotencyKey });
    this.subs.set(subscriptionId, { ...sub, status: 'canceled', cancelAtPeriodEnd: false });
    return Promise.resolve();
  }

  refundLatestInvoice(subscriptionId: string, idempotencyKey: string): Promise<RefundOutcome> {
    if (this.failWith !== null) return Promise.reject(this.failWith);
    if (this.seenKeys.has(`refund:${idempotencyKey}`)) return Promise.resolve('refunded');
    if (!this.paid.has(subscriptionId)) return Promise.resolve('nothing_to_refund');
    this.seenKeys.add(`refund:${idempotencyKey}`);
    this.paid.delete(subscriptionId);
    this.calls.push({ op: 'refund', subscriptionId, idempotencyKey });
    return Promise.resolve('refunded');
  }
}
