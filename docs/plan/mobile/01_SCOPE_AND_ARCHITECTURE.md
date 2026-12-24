# 01 — Scope and architecture

## 1. What 1:1 means

Every feature a signed-in person has on web works in the app with the same rules, limits, wording and results. Doc 03 lists all of it, and the list is checked against the web code, not written from memory. The layout can differ where a phone needs it: the board becomes a pager, hover becomes tap, dialogs become sheets.

**The one thing a phone can't do is the same on web today.** The desktop browser extension fills application forms, and the person presses Submit there (ADR-0002). A phone has no such extension. So on a phone, in the browser or in the app, a person can find, review, edit and approve, then submit from their computer, or copy the prepared answers into the employer's own page. The app keeps exactly that (T-920).

**Not in this plan**

| Left out | Why |
|---|---|
| Filling or submitting employer forms inside the app | It would be new behaviour, not parity. It needs employer pages loaded in our app, which brings bot checks, store review risk and the "never submit" safety rules. Worth its own decision after launch. |
| Saving a job from another app's share sheet, home-screen widgets, a watch app | Web has none of them. Good first additions after parity. |
| Tablet layouts | The app runs on tablets in phone layout at launch. |
| The staff admin app | Staff only, on desktop. |
| Pairing the extension, email unsubscribe, recipient opt-out | They belong to the browser. Reasons are in doc 03. |

## 2. What exists already, and what is missing

| Already there | Evidence |
|---|---|
| All rules live in the API; web only displays and forwards | ADR-0029 point 6, `apps/web/src/lib/web-boundary.test.ts` |
| Every route is a typed contract with a client that runs anywhere `fetch` does | `packages/contracts/src/client-runtime.ts` |
| A caller that isn't a cookie session, with PKCE pairing and rotating tokens | `apps/api/src/auth/extension-tokens.ts` |
| Resume upload and practice audio through presigned URLs, with a virus scan | `apps/web/src/lib/file-scan.ts`, `practice-api.ts` |
| The phone-to-computer handoff | T-732 |

| Missing | Item |
|---|---|
| Only 10 signed-in routes accept anything but `web`; step-up is fixed to web | T-901, T-906 |
| ADR-0029's step-up design doesn't fit: WorkOS holds the passkeys, so our API can't check a passkey answer from the app itself | T-901 |
| About 2,000 lines of wording, grouping and form logic sit inside `apps/web` and would have to be copied | T-904, T-905 |
| The Gmail return page needs a web session | T-926 |
| Push reaches browsers only | T-934 |
| Nobody asks for consent before personal data goes to an AI provider, which Apple requires | T-924 (fixes web too) |

## 3. Shape

```
apps/mobile (React Native, Expo)            apps/web (Next.js)
  src/app        screens, one folder each     server components and actions
  src/ui         native components            packages/ui
  src/session    tokens, step-up              cookies, CSRF
  src/security   storage, clipboard, capture
        \                                     /
         packages/app-client  calls, outcomes, view models   (new, T-904)
                     |
         packages/contracts   routes, schemas, typed client
                     |
                 apps/api     audience: web | extension | mobile
```

- **Imports.** `apps/mobile` may import `contracts`, `core` and `app-client` only. A boundary rule enforces it.
- **One folder per section**, so several runners can build screens at once without touching the same file.
- **Data on the phone.** Memory cache only. The app is online-first: offline it shows what it last loaded, marked as old, and turns writes off. Nothing S2 or S3 is stored on disk.
- **Environments.** Separate dev, staging and prod apps with fixed API addresses.

## 4. Sign-in and step-up

```
App                       System browser session              API
 | make verifier + state         |                             |
 |------ open /mobile/pair ----->|  WorkOS sign-in (as web)    |
 |                               |---- issue one-time code --->|
 |<-- https app link: code+state-|                             |
 |---------------- code + verifier ---------------------------->|
 |<--------------- access (15 min) + refresh (rotating) --------|
```

- The app never shows a login form, never uses an embedded web view, and never sees a WorkOS or Google token.
- Return links are claimed HTTPS links, not custom schemes, so another app can't take them. On iPhone that needs iOS 17.4 ([Expo WebBrowser docs](https://docs.expo.dev/versions/latest/sdk/webbrowser/), `preferUniversalLinks`).
- Step-up uses the same browser session to re-check the person, then gives this phone a 5-minute grant (T-901 confirms the detail).
- The refresh token lives in Keychain or Keystore. The access token stays in memory.

## 5. Push

APNs and FCM are called directly from our workers, with no relay company in between. A push says what kind of thing happened and carries an id. It never names a job, company or person. Revoking a phone removes its push token.

## 6. Store rules that shaped the plan

Checked against [Apple's review guidelines](https://developer.apple.com/app-store/review/guidelines/) and Google's help pages on 2026-12-24.

| Rule | Effect | Item |
|---|---|---|
| Apple 4.2: must be more than a repackaged website | real native screens, not a web wrapper | MD-01 |
| Apple 3.1.1(a): US storefront apps may link to outside payment with no entitlement | Stripe link, US only | T-933 |
| Apple 3.1.3(b): features bought elsewhere must also be offered as in-app purchase | the main rejection risk of the link-only choice; fallback designed in T-933 | T-933 |
| Apple 5.1.1(v): account deletion must be offered in the app | already on web, native here | T-932 |
| Apple 5.1.2(i): disclose and get permission before sharing personal data with third-party AI | new consent step on both clients | T-924 |
| Apple 4.8: apps with Google sign-in must also offer a privacy-friendly option | email code and passkey sign-in through WorkOS look like enough; T-942 confirms and adds Sign in with Apple in WorkOS if not | T-942 |
| [Google: target Android 16 (API 36)](https://support.google.com/googleplay/android-developer/answer/11926878) | Expo SDK 58 targets 36 already | T-903 |
| [Google: outside payment links](https://support.google.com/googleplay/android-developer/answer/16470497): enrol, use the API, report each payment, 10% on subscriptions bought within 24 hours of the tap | reporting job | T-933 |
| [Google: 12 testers for 14 days](https://support.google.com/googleplay/android-developer/answer/14151465), personal accounts only | favours a company account | MD-03 |
