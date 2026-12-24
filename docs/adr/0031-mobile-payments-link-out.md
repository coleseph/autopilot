# ADR-0031 — The mobile app sells plans through a link to Stripe, on US storefronts only

- **Status:** Accepted
- **Date:** 2026-12-24
- **Deciders:** mobile planning session, on its recommendation under D-22; card sent to cole, who can change it
- **Source:** MD-02 in docs/plan/mobile/02_DECISIONS.md

## Context

Web sells plans with Stripe Checkout (ADR-0025). The launch market is the US (ADR-0014). Apple guideline 3.1.1(a) lets US storefront apps link to outside payment with no entitlement; elsewhere it doesn't. Guideline 3.1.3(b) lets an app unlock things bought on the web provided they are also sold as in-app purchases. Google's external content links program allows such links for US users, takes 10% of subscriptions bought within 24 hours of the tap, and needs each payment reported. Whether Apple may charge for US links is still before the courts.

## Options

1. Link to Stripe Checkout in the system browser, US storefronts only.
2. Apple and Google in-app purchase.
3. No purchase in the app.

## Decision

Option 1. The app reads the storefront from the store, not from the phone's language. Outside the US, or when the storefront can't be read, it shows the plan and usage with no link. A switch turns the links off per platform without a release.

T-933 also designs option 2 without building it. We build it if a store rejects the app over payment, or if a ruling makes link fees higher than in-app purchase fees.

## Consequences

- One billing system and the same plans on both clients.
- A reporting job for Google, with refunds.
- Some risk of a first rejection under 3.1.3(b). The review notes (T-942) cite 3.1.1(a).
- Selling outside the US needs a new decision.

## Unblocks

T-933.
