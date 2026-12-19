# Billing (T-508)

Stripe is the source of truth for who has paid. The `billing.sync` worker re-reads a customer's
subscriptions from Stripe after every verified webhook and every night, and writes the only
`entitlements` row the API reads (docs/design/T-508.md). Part 3 adds the Stripe account setup,
checkout, portal and metering sections to this runbook.

## Duplicate-card block (S1, AB-06)

Each card can pay for one account. When a second account subscribes with a card that already pays
for another account, the sync:

1. marks the new subscription `blocked_reason = duplicate_payment_method` and keeps that account on
   the free plan;
2. cancels it in Stripe (prorated) and refunds its latest invoice, once (idempotency keys name the
   subscription);
3. writes the `billing.duplicate_blocked` audit event and emails the user once ("contact support
   from Billing settings"). The email names no card and no other account.

### Lifting a block (support path)

Use this only when the ticket shows the card may legitimately pay for more than one account, for
example a shared household card, and never on the word of the second account alone when it looks
like a free-trial or cap workaround.

1. Ask the user to create a support access grant for the **Account** scope (Settings > Support
   access). Without it the console refuses.
2. In the support console, open **Allow a blocked card**. Enter the user id, the grant id and the
   ticket reference (letters, digits and dashes, up to 40).
3. The console runs `support_billing_allow_card`. It records a card exception for this account,
   clears the block on its subscriptions, and writes `support.billing.allow_card` (reason
   `support_ticket`) to the user's audit log, which the user sees in their support history.
4. Tell the user to subscribe again with the same card. The next sync treats that card as allowed
   for this account. The other account keeps the card as well.

There is no undo in the console yet. To revoke an exception, open an incident ticket. A database
operator deletes the `billing_card_exceptions` row as a reviewed, two-person change, and the next
sync blocks the card again for that account.

## K_billing rotation

`stripe-billing-hmac-key` holds the key that hashes card fingerprints (`payment_fingerprints`,
`billing_card_exceptions`). The worker is given every retained version. The highest version hashes
new rows, and duplicate checks match a card under every version, so rotating never lets a duplicate
through.

1. Add the new key (32 random bytes, base64) as the next version and deploy the workers with both.
2. Keep the old version until a reconcile has re-synced every paid account, so every active row is
   stored under the new version. Check that with
   `SELECT key_version, count(*) FROM payment_fingerprints WHERE active GROUP BY 1`.
3. Remove the old version only after that, and never while any active row still uses it.

## Nightly reconcile

`reconcileBilling` re-syncs every account on a paid plan, plus every account whose subscription
changed in the last 40 days. It covers missed webhooks. Each account gets one run per UTC day
(`billing.reconcile:<date>:<user>`). An account whose last sync is older than 26 hours is counted
as stale and reported through `onStale`. Alarm on any stale count. It means Stripe calls are failing
or the job is not running.
