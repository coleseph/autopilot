# 02 — Decisions

MD-01 to MD-03 went to cole as decision cards on 2026-12-24. Until cole picks something else, work proceeds on the recommendation (D-22). MD-04 onwards are engineering choices made here; any item that finds a reason to differ writes an ADR.

## For cole

### MD-01 — How the app is built
**Proceeding with React Native and Expo.** Recorded in [ADR-0030](../../adr/0030-mobile-app-react-native-expo.md).

| Option | For | Against |
|---|---|---|
| **React Native with Expo** (recommended) | one TypeScript codebase, real native screens, reuses contracts, core rules and view models | new toolchain in the repo; Expo SDK upgrades several times a year |
| Web app in a native shell | least work | web renders on a server with cookie sessions, so the shell would load a remote site: the case Apple 4.2 rejects. Sign-in, push, recording and storage still need native code |
| Swift and Kotlin | best platform feel | every screen twice, nothing shared, about double the items |

Changing later costs every screen item. Changing before T-907 merges costs almost nothing.

### MD-02 — Paying for a plan in the app
**Proceeding with a link to Stripe Checkout, US storefronts only.** Recorded in [ADR-0031](../../adr/0031-mobile-payments-link-out.md).

| Option | For | Against |
|---|---|---|
| **Link out to Stripe, US only** (recommended) | same checkout as web, one billing system | Apple charges nothing on US links today, but [press reports](https://www.builtbyfoundry.io/blog/app-link-out-checkout-6-rates-2026) say it has asked a court to allow 5% to 15%. Google takes 10% of subscriptions. Some risk that Apple asks for in-app purchase as well (3.1.3(b)) |
| Apple and Google in-app purchase | lowest rejection risk, works in every country | two more billing systems, refunds and plan changes outside our control, store fees |
| No purchase in the app | least work | not 1:1, and Apple may still reject it |

Changing later costs T-933 and adds one L item. The fallback is designed in T-933 so a rejection doesn't start from zero.

### MD-03 — Store accounts
**Recommended: company accounts for both stores.** A personal account shows cole's legal name in the store, and Google makes new personal accounts run a 14-day test with 12 people first. A company account needs a registered company and a D-U-N-S number. Building doesn't depend on this; T-939's real signing and T-942's upload do.

## Engineering choices

| Id | Choice | Why |
|---|---|---|
| MD-04 | Shared `packages/app-client` for calls and view models, used by web and mobile | parity stays cheap when both apps run the same code; two copies drift |
| MD-05 | iOS 17.4 and Android 10 as the oldest supported versions | 17.4 is the first iOS that returns from sign-in over a claimed HTTPS link, so no weaker second path is needed. Expo itself supports iOS 16.4 and Android 7 |
| MD-06 | Online-first, memory cache only | the data is resumes, email and identity answers; a disk cache would be the easiest thing to steal from a phone |
| MD-07 | No over-the-air JavaScript updates at launch | a second release path that skips store review and our release checks. A bad build is stopped by the minimum-version switch (T-914). Revisit once releases are routine |
| MD-08 | Builds and signing on GitHub Actions, not an outside build service | keys and source stay with the provider we already trust. macOS runners are free for public repositories and cost much more than Linux ones for private ones, so repo visibility affects the bill |
| MD-09 | Direct APNs and FCM; no push relay, analytics, advertising or crash-reporting SDK | no new company receives user data |
| MD-10 | jest-expo for `apps/mobile` only; Vitest stays everywhere else | it is the supported way to run React Native component tests. `packages/app-client` stays on Vitest |
| MD-11 | No certificate pinning and no root detection at launch | pinning turns a certificate change into an outage for people who haven't updated, and detection is easy to bypass. T-911 writes down the reasoning |
| MD-12 | Start on the Expo SDK that npm marks `latest` when T-903 begins | 58 on 2026-12-24. [59 is in beta](https://expo.dev/changelog/sdk-59-beta) with a stable release expected in early January; upgrade before the first store build |

## Steps only cole can do

None of these blocks building. They block the first store upload.

1. Open the Apple Developer Program account ($99 a year) and the Google Play Console account ($25 once), after choosing MD-03. A D-U-N-S number can take weeks, so start there. [Estimate]
2. Pick the app's store name. "Autopilot" is probably taken, so have a second choice.
3. Set up the release pipeline's accounts and settings (T-939). docs/runbooks/mobile-release.md, "One-time setup", gives the exact steps; no placeholder for any of them is in the repo:
   - the Play upload key (Play App Signing on), the Apple distribution certificate and App Store profile, and the App Store Connect API key;
   - Play access through Workload Identity Federation, with the service account as "Release manager" for this app only;
   - the `mobile-release`, `mobile-promote`, `mobile-release-dev` and `mobile-release-prod` environments: cole as required reviewer, no admin bypass, deployments only from tags named `mobile-v*`;
   - on `mobile-release-dev` and `mobile-release-prod`, the variables `MOBILE_SYMBOLS_AWS_ACCOUNT` and `MOBILE_SYMBOLS_AWS_REGION`, for the symbols upload (T-936 D7; no secrets there);
   - the environment secrets and the repository variables the runbook lists, including the certificate's public half for the expiry check;
   - a tag ruleset so that only cole can create `mobile-v*` tags and nobody can move or delete one;
   - immutable releases, so the signed hashes recorded at release can't be replaced;
   - on the first release, confirm the verify job can read the environments' protection (the runbook's "First run check").
4. Create the Apple push key and put it in the protected environment T-934 names.
5. Create the Firebase project for Android push.
6. Fill in tax and banking forms, and enrol in Google's external content links program.
7. Approve store screenshots and text.
8. In the Apple Developer portal, turn on **Data Protection (Complete Protection)** for the app id `com.autopilotjobs.app`, then regenerate the App Store provisioning profile the release job uses. The app asks for it (T-911 R1a), and release signing is manual (`mobile-release.yml`), so Apple does not turn it on by itself. An iOS release fails to sign until this is done.
9. T-933 (billing in the app): in Play Console, Monetization settings, enrol the app in External content links; create a Play service account with only "Manage orders and subscriptions" for the transaction reports (part 1b names the secret); and in Stripe create the mobile Customer Portal configuration (payment methods, invoices and cancel on, plan switching off) and set `STRIPE_PORTAL_CONFIG_MOBILE` to its id.
