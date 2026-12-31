/**
 * Visitors without an account (T-863, docs/design/T-863.md D6): a second kind of caller beside the
 * user. A guest route accepts only a visitor and a visitor reaches only a guest route, so neither side
 * can spend the other's budget. Every refusal here comes before the cache, the user budgets and the
 * transport, and leaves as an LlmGatewayError that the route answers with rules only.
 */
import type { BudgetHold } from './budget.js';
import { LlmGatewayError } from './errors.js';
import { startModelRefused } from './metrics.js';
import type { Limiter, RetryPolicy } from './resilience.js';

/** What a guest route reads: words picked from a message, or the visitor's one resume. */
export type GuestCallKind = 'message' | 'resume';

export interface GuestSubject {
  /** The guest id: never written to the ledger, a log or a trace. */
  readonly id: string;
  /** The bucket of the signed client address (T-802); null when there is none, and then no model call. */
  readonly address: string | null;
}

export interface GuestNoticePort {
  /** True when the current notice for this kind of call is recorded for the visitor. Throws when unreadable. */
  allows(guestId: string, kind: GuestCallKind): Promise<boolean>;
}

export type GuestBudgetDecision =
  | { readonly ok: true; readonly hold: BudgetHold }
  | { readonly ok: false; readonly denied: 'guest' | 'address' | 'pot' };

export interface GuestBudgetPort {
  reserve(req: {
    readonly guest: GuestSubject;
    readonly kind: GuestCallKind;
    readonly worstMicros: number;
  }): Promise<GuestBudgetDecision>;
  settle(hold: BudgetHold, actualMicros: number): Promise<void>;
  release(hold: BudgetHold): Promise<void>;
}

export interface GuestPorts {
  readonly notice: GuestNoticePort;
  readonly budget: GuestBudgetPort;
  /** Their own places, so a crowd of visitors never holds a user's. */
  readonly limiter: Limiter;
}

/** Somebody is looking at the page: one retry, and no long wait. */
export const GUEST_RETRY: RetryPolicy = {
  maxAttempts: 2,
  baseDelayMs: 300,
  maxDelayMs: 1_000,
  maxRetryAfterMs: 1_000,
};

interface GuestRoute {
  readonly name: string;
  readonly guest: GuestCallKind | undefined;
}

/** The visitor's ports, null for a user's call; throws when the caller and the route do not match. */
export function guestPortsFor(
  ports: GuestPorts | undefined,
  route: GuestRoute,
  ctx: { readonly guest?: GuestSubject | undefined; readonly userId?: string | null | undefined },
): GuestPorts | null {
  const refuse = (message: string) => new LlmGatewayError('input_invalid', message, route.name);
  if (ctx.guest === undefined) {
    if (route.guest !== undefined) throw refuse('this route serves only visitors');
    return null;
  }
  if (ctx.userId !== undefined) throw refuse('a call has a user or a visitor, not both');
  if (route.guest === undefined) throw refuse('this route does not serve visitors');
  if (ports === undefined) throw refuse('this process does not serve visitors');
  return ports;
}

export async function requireNotice(
  port: GuestNoticePort,
  route: GuestRoute,
  guest: GuestSubject,
): Promise<void> {
  let allowed: boolean;
  try {
    allowed = await port.allows(guest.id, route.guest ?? 'message');
  } catch (cause) {
    startModelRefused.add(1, { outcome: 'unavailable' });
    throw new LlmGatewayError('consent_unavailable', 'could not read the notice', route.name, {
      cause,
    });
  }
  if (allowed) return;
  startModelRefused.add(1, { outcome: 'notice' });
  throw new LlmGatewayError(
    'consent_required',
    'the visitor has not seen the current notice',
    route.name,
  );
}

/** Takes the hold or throws. A refusal is counted, not written to the ledger: anybody can cause one. */
export async function reserveGuest(
  port: GuestBudgetPort,
  route: GuestRoute,
  guest: GuestSubject,
  worstMicros: number,
): Promise<BudgetHold> {
  let decision: GuestBudgetDecision;
  try {
    decision = await port.reserve({ guest, kind: route.guest ?? 'message', worstMicros });
  } catch (cause) {
    startModelRefused.add(1, { outcome: 'unavailable' });
    throw new LlmGatewayError(
      'budget_unavailable',
      'visitor budget unreadable; refusing call',
      route.name,
      { cause },
    );
  }
  if (decision.ok) return decision.hold;
  startModelRefused.add(1, { outcome: decision.denied });
  throw new LlmGatewayError('over_budget', 'visitor limit reached', route.name);
}
