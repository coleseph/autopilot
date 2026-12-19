# ADR-0025 — Billing with Stripe: Checkout, a billing sync, and a plan row our database owns

- **Status:** Accepted
- **Date:** 2026-12-19
- **Deciders:** the T-508 design pass (Opus 5.5), under D-20 (free tier plus one paid plan, price set after cost data). Stripe was already on the subprocessor list in doc 05 section 6; this ADR records the choice and its data terms. Open to cole's veto in the T-508 PRs. Implemented by T-508 parts 1 and 2a (#148, #150); first drafted in #153.
- **Source:** D-20

## Context

D-20 (ADR-0018) wants a small free tier and one paid plan, with the price set once real cost data exists. That needs a payment processor, subscription state we can trust, and caps that follow the plan. Criteria: card data never touches our systems, no way for a client or a forged webhook to grant a plan, one paid account per card, and a cost report that lets cole pick a price. Every vendor must fit ADR-0001 (AWS trust boundary) and ADR-0016 (US only).

Checked 2026-12-19 (docs.stripe.com):

- Webhooks carry `Stripe-Signature: t=<unix>,v1=<hex>`, an HMAC-SHA256 over `${t}.${rawBody}` with the endpoint secret. Events can arrive more than once and out of order.
- Meter events go to `POST /v1/billing/meter_events` with an optional `identifier` that dedupes them; the timestamp must be within 35 days.
- `card.fingerprint` on a PaymentMethod is stable per card number within a Stripe account.
- Hosted Checkout and the Customer Portal keep card entry on Stripe's pages.

## Options

1. Stripe Checkout, Customer Portal and Billing, with our own sync of subscription state.
2. A merchant-of-record reseller (Paddle or Lemon Squeezy): fewer tax duties for us, a larger revenue share, and less control over metering and the portal.
3. Build on a raw card API with our own subscription logic: rejected, because it would put card data in scope.

## Decision

Option 1. Stripe is the source of truth for who has paid. Our database is the source of truth for what that buys.

- **Webhooks only trigger a re-fetch.** A verified, deduped event enqueues a sync that re-reads the customer's subscriptions from the Stripe API. Nothing is granted from a payload, so replays and out-of-order delivery cannot grant anything.
- **Entitlements are one row per user** (`entitlements`), computed by a pure function from re-read Stripe state, failing closed to the free plan. Only the billing worker writes it or `subscriptions` (under the `billing_sync` system scope); the app role can only read them (TM-BIL-02, migration 0032). Cross-user billing lookups go through narrow SECURITY DEFINER functions, never row policies.
- **Plans only lower the hard ceilings** in `packages/core/src/profiles/limits.ts`. Prices are named by lookup key, never id, so the price can change without a deploy.
- **One active subscription per card** (S1, AB-06): the card fingerprint is stored only as a keyed HMAC, with a partial unique index on the active one.
- **Only `packages/billing` imports the Stripe SDK**, behind a port, so tests use a fake and no Stripe call runs inside a database transaction.
- **Data sent to Stripe:** a customer record with our user id as metadata, and the email address Stripe needs to send receipts. Nothing from the experience bank, applications, mail or answers.
- Subprocessor terms: Stripe is a US processor already named in doc 05 section 6, which satisfies ADR-0016. Its processing of card data is outside our systems (Checkout and the Portal).

## Consequences

- No new place stores card data. Our PCI scope stays at the hosted-page level.
- A webhook outage delays plan changes but cannot grant or revoke wrongly; a nightly reconcile re-syncs customers and alerts on stale syncs.
- Billing rows are kept per the retention register; the tax-period pseudonymous copy is handled by T-210's deletion step (T-508 part 3).
- The price is not chosen here. T-508 ships a COGS report from the LLM ledger, and cole sets the price in a later ADR (ADR-0018).
- A Stripe account, test and live keys, and the product, prices and meter set up per `docs/runbooks/billing.md` are needed before anything is charged.

## Unblocks

T-508, T-510.
