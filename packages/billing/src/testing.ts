/**
 * In-memory Stripe for tests (design section 12). It keeps subscriptions per customer and records
 * every write, with idempotency keys honored the way Stripe honors them: a repeated key repeats
 * nothing.
 */
import type {
  CheckoutInput,
  MeterEventInput,
  RefundOutcome,
  StripePort,
  StripeSubscriptionSnapshot,
} from './port.js';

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
  /** Customers by idempotency key, and every checkout and portal request, for assertions. */
  readonly customers = new Map<string, { id: string; userId: string }>();
  readonly checkouts: CheckoutInput[] = [];
  readonly portals: { customerId: string; returnUrl: string; configurationId?: string }[] = [];
  /** Meter events Stripe accepted (deduped by identifier, as Stripe does). */
  readonly meterEvents: MeterEventInput[] = [];
  /** Highest number of meter calls in flight for one customer at once. */
  maxMeterInFlight = 0;
  private readonly meterInFlight = new Map<string, number>();
  /** Extra customers that carry a user's metadata (orphans from an expired idempotency key). */
  readonly extraCustomers: { id: string; userId: string }[] = [];
  /** Lookup keys with an active price. */
  prices = new Set(['autopilot_pro_monthly']);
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

  createCustomer(userId: string, idempotencyKey: string): Promise<string> {
    if (this.failWith !== null) return Promise.reject(this.failWith);
    const seen = this.customers.get(idempotencyKey);
    if (seen !== undefined) return Promise.resolve(seen.id);
    const id = `cus_fake${String(this.customers.size + 1)}`;
    this.customers.set(idempotencyKey, { id, userId });
    return Promise.resolve(id);
  }

  createCheckoutSession(input: CheckoutInput): Promise<string> {
    if (this.failWith !== null) return Promise.reject(this.failWith);
    if (!this.prices.has(input.priceLookupKey)) {
      return Promise.reject(new Error('no active price for the lookup key'));
    }
    this.checkouts.push(input);
    return Promise.resolve(
      `https://checkout.stripe.com/c/pay/cs_test_${String(this.checkouts.length)}`,
    );
  }

  createPortalSession(
    customerId: string,
    returnUrl: string,
    configurationId?: string,
  ): Promise<string> {
    if (this.failWith !== null) return Promise.reject(this.failWith);
    this.portals.push({
      customerId,
      returnUrl,
      ...(configurationId === undefined ? {} : { configurationId }),
    });
    return Promise.resolve(
      `https://billing.stripe.com/p/session/test_${String(this.portals.length)}`,
    );
  }

  async reportMeterEvent(event: MeterEventInput): Promise<void> {
    if (this.failWith !== null) throw this.failWith;
    const n = (this.meterInFlight.get(event.customerId) ?? 0) + 1;
    this.meterInFlight.set(event.customerId, n);
    this.maxMeterInFlight = Math.max(this.maxMeterInFlight, n);
    try {
      // One macrotask, with no clock (T-814): enough for concurrent sends to overlap here.
      await new Promise<void>((r) => setImmediate(r));
      if (!this.meterEvents.some((e) => e.identifier === event.identifier))
        this.meterEvents.push(event);
    } finally {
      this.meterInFlight.set(event.customerId, (this.meterInFlight.get(event.customerId) ?? 1) - 1);
    }
  }

  customersForUser(userId: string): Promise<readonly string[]> {
    if (this.failWith !== null) return Promise.reject(this.failWith);
    const all = [...this.customers.values(), ...this.extraCustomers];
    return Promise.resolve(all.filter((c) => c.userId === userId).map((c) => c.id));
  }
}
