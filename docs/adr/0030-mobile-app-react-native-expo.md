# ADR-0030 — The mobile app is React Native with Expo, sharing a client package with web

- **Status:** Accepted
- **Date:** 2026-12-24
- **Deciders:** mobile planning session, on its recommendation under D-22; card sent to cole, who can change it
- **Source:** MD-01, MD-04 to MD-12 in docs/plan/mobile/02_DECISIONS.md

## Context

cole asked for a mobile app with the same features as web. ADR-0029 reserved the API contract for one but chose no client technology. All product rules live in the API. The web app is rendered on a server with cookie sessions, and about 2,000 lines of its display logic sit in `apps/web/src`.

## Options

1. React Native with Expo, one codebase for iOS and Android.
2. The web app inside a native shell.
3. Separate Swift and Kotlin apps.

## Decision

Option 1, in `apps/mobile`.

- Web and mobile share `packages/app-client`: API calls, outcomes and view models with no React and no platform code.
- Oldest supported systems are iOS 17.4 and Android 10. iOS 17.4 is the first version that returns from a browser sign-in over a claimed HTTPS link.
- The app caches in memory only and stores nothing S2 or S3 on disk.
- Releases go through the stores only. There are no over-the-air JavaScript updates at launch; a minimum-version switch stops a bad build.
- Builds and signing run on GitHub Actions. Push goes directly to APNs and FCM. No analytics, advertising or crash SDK.

Option 2 fails Apple guideline 4.2 and still needs native code for sign-in, push and recording. Option 3 builds every screen twice.

## Consequences

- A new toolchain (Metro, Gradle, Xcode in CI) and Expo SDK upgrades to keep up with.
- Cloud sessions can't run emulators, so the test harness must show screens without one (T-908).
- ADR-0029 still holds, except that its points 2 (pairing needs step-up) and 4 (passkey checked by our API) are reopened. WorkOS holds the passkeys, so the API has nothing to check an app's passkey answer against. T-901 settles both in its own ADR before any code.
- Web code moves into a shared package, which touches many files in `apps/web/src/lib` (T-905).

## Unblocks

T-903, T-904, T-907.
