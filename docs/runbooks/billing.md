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

## Checkout and the Customer Portal

- `POST /v1/billing/checkout` (body `{ product: 'pro_monthly' }`) creates the Stripe customer on first use (idempotency key `autopilot:customer:<userId>`, metadata `user_id` only), links it in `billing_customers` under `billing_sync`, and returns a Checkout Session URL. Success, cancel and return URLs come from `WEB_ORIGIN` only. A second click in the same minute reuses `autopilot:checkout:<userId>:<minute>`, so Stripe returns the same session.
- An account with a paid plan gets 409. The plan never changes here: it changes only when the webhook's sync reads the new subscription from Stripe.
- `POST /v1/billing/portal` needs step-up and an existing customer (409 otherwise), and is audited as `billing.portal_opened`.
- Any Stripe failure answers 503 `unavailable`. The log line `billing.stripe_failed` carries only the operation and the Stripe error type and code, never the message (it can echo ids). A burst of these means Stripe is down or the restricted key lacks a permission (see the key scopes in docs/design/T-508.md section 9).

## Account deletion

The `stripe.cancel` deletion hook (`stripeDeletionHook` in apps/workers/src/billing) runs before the database delete. It cancels every subscription that has not ended, keyed `autopilot:delete:cancel:<sub>`, so a retry repeats nothing. It keeps the Stripe customer, because invoices are financial records. If Stripe is down the hook throws and the deletion retries later with the account still intact.

## Usage metering

- Every submitted application writes one `usage_ledger` row (`applications_submitted`, `source_id` = the application) in the same transaction as the transition, so an application is never counted twice.
- `reportMeterUsage` (apps/workers/src/billing/meter.ts) runs every 10 minutes. It sends pending rows to the Stripe Meter `autopilot_applications`, using `identifier` = the row id, so Stripe drops any resend. Each customer's calls run one at a time.
- Rows of a user with no Stripe customer (the free plan) and rows of other meters become `local` and are never sent.
- A row still unsent after 30 days becomes `expired` and calls `onExpired`, because Stripe refuses events older than 35 days. On that alert, find out why the reporter stopped (Stripe errors in `failedUsers`, or the job not running). Expired rows are not re-sent automatically. If the usage must be billed, add it by hand as an invoice item in the Stripe dashboard.
- An undone submit (`undo_observed_submit`) moves its still-pending row to `voided`, which is never sent. A re-submit of the same application brings the row back to `pending`. If Stripe already had the row, the undo writes the audit event `billing.usage_credit_needed` with the application as target. Credit one application to that customer by hand, as a negative invoice item or a credit note.
- **First run.** Rows recorded before the reporter first runs are all `pending`. The first run marks anything older than 30 days `expired`, so the alarm fires once. That is expected.
- **Scopes.** `billing_meter` only lists user ids, through `app_billing_meter_users`. Each user's rows and Stripe customer are then read and marked under `billing_sync` for that user, because `billing_customers` is visible only there.
- **Stripe setup.** Create a Meter with event name `autopilot_applications`, sum aggregation, and customer mapping `stripe_customer_id`. The restricted key needs write access to Billing Meter Events.

## Duplicate Stripe customers

The nightly reconcile, when given the Stripe port, searches customers by `metadata.user_id` and calls `onDuplicateCustomers` when an account owns more than one. This happens only when a checkout's link to `billing_customers` failed and was retried more than 24 hours later (after Stripe's idempotency window).

The database still links exactly one customer. To clean up:

1. In Stripe, open the customer that is not in `billing_customers` for that user.
2. Check that it has no subscription or payment.
3. Delete it. If it has a subscription, handle it as a support case instead.

## Stripe account setup (once per mode)

Do this in test mode first, then repeat it in live mode.

1. **Product and price.** Create the product "Autopilot Pro" with a recurring monthly price whose lookup key is `autopilot_pro_monthly`. The amount is cole's pricing decision (D-20); see the COGS report below.
2. **Meter.** Create the Meter described under Usage metering.
3. **Customer Portal.** Turn on cancel and payment-method update, and turn off plan switching (only one plan exists).
4. **Restricted key.** Create a restricted key with these permissions:
   - write: Customers, Checkout Sessions, Customer Portal, Subscriptions, Refunds, Billing Meter Events;
   - read: Payment Methods, Invoices, Invoice Payments, Prices.

   Store it as `autopilot/<env>/stripe-secret-key`.

5. **Webhook endpoint.** Point it at `https://<api>/v1/webhooks/stripe` with the events listed in the design (section 4). Store its signing secret as `stripe-webhook-secret`.
6. **K_billing.** Generate a 32-byte random value and store it as `stripe-billing-hmac-key`. See "K_billing rotation".
7. **Live suite.** Add the test-mode restricted key as the repository secret `STRIPE_TEST_SECRET_KEY`. The nightly `stripe-live` job in scheduled-security.yml then runs packages/billing/src/stripe.live.test.ts. The suite refuses any key that is not a test-mode key.

Which service may read which secret is fixed by `SECRETS_BY_SERVICE` (infra/src/constructs/compute.ts, ADR-0026). The privacy workers hold the Stripe key only to cancel subscriptions at account deletion.

## COGS report (pricing input, D-20)

`DATABASE_URL=<analytics login> pnpm billing:cogs --from=2026-11-01 --to=2026-12-01 [--csv]`

The report runs as `autopilot_analytics` in a read-only transaction. It prints Markdown by default, or CSV with `--csv`, and contains:

- the model cost per submitted application (p50, p90 and mean, by lane and ATS);
- the cost per active user per month (model, embeddings, and voice at the Transcribe list price in `TRANSCRIBE_USD_PER_MINUTE`);
- the shared enrichment cost.

Groups with fewer than 10 users are dropped. The output contains no ids.

Run it after a month of real use, and before setting the price. Check the Transcribe constant against the AWS price page first.

## Usage credits after an undo

`billing.usage_credit_needed` means Stripe already counted a submit that the user then undid, so credit one application by hand. If the user submits the same application again, `billing.usage_credit_cancelled` is written for it. Skip the credit when an application has an equal number of both events.

## The app's purchase links (T-933)

- `billing.get` reports `purchaseLinks: { ios, android }`. Each is false while that platform's switch (`billing.links.off.ios`, `billing.links.off.android`) is on or unreadable. The app also needs the store's own answer (US storefront) before it shows a link; web ignores the field.
- `POST /v1/billing/checkout` from the app must carry `client` (`ios` with `storefront: 'USA'`, or `android` with a one-use `playToken`); web must not. While the platform's switch is on the API answers 403 `purchase_links_off`. An app checkout is audited as `billing.link_out` (target `<client>:<product>`, never a token) and returns to `/settings/billing?checkout=success&from=app`.
- `POST /v1/billing/portal` from the app must carry `?client=ios|android` (web must not). It needs step-up and that platform's purchase links on (403 `purchase_links_off` while its switch is on or unreadable, because Manage payment is a link too). An app session always uses the portal configuration named by `STRIPE_PORTAL_CONFIG_MOBILE` (payment methods, invoices and cancel on, plan switching off); if that is unset the app's portal answers 503 and never falls back to the web configuration. Web sessions keep the account's default configuration.
- Turn links off in an incident: `pnpm ops:switch on billing.links.off.ios --staff <id>` (see incident-response.md).
