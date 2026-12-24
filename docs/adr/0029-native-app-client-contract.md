# ADR-0029 — A native app is one more API client: reserved audience, pairing, push and the no-logic-in-web rule

- **Status:** Accepted
- **Date:** 2026-12-20
- **Deciders:** lane O3 (T-733), from the mobile readiness review that cole approved (PR #286); no build now
- **Source:** T-733 (mobile readiness review, 2026-12-20)
- **Amended:** points 2 and 4 by [ADR-0032](0032-mobile-step-up-pairing-session.md) (T-901, 2026-12-24): step-up runs through the system browser and ends in a pairing-bound grant, and pairing needs a fresh sign-in, not step-up.

## Context

There is no native app, and none is planned for launch. Applying runs in the desktop extension (ADR-0002), and phones use the web app. A native app later should cost one client, not a second backend. Today:

- The API is already a typed contract. Every route is a Zod `defineRoute` in `packages/contracts`, with a generated `openapi.json` and a typed client (`callRoute`). A native client can be generated from the same OpenAPI file.
- Route auth names audiences (`Audience = 'web' | 'extension'` in `packages/contracts/src/route.ts`). Nearly every route allows only `web`. Rule 8 in `apps/api/src/routing/defineRoute.ts` makes every step-up route web-only, because the extension cannot step up.
- The extension shows how a non-cookie client gets a token: PKCE pairing through a browser auth session, then a bearer token bound to its own audience (ADR-0023, ADR-0028).
- `push_subscriptions` holds Web Push endpoints only (T-717).
- `apps/web` server actions call the API through `lib/*-api.ts` modules and `callRoute`. Nothing stops a later change from writing data from web some other way, and anything web decides on its own is something a native app would have to copy.

## Options

1. Do nothing now, and design the native contract when an app is funded.
2. Reserve the contract now in an ADR, change no runtime code, and add one guard test that keeps `apps/web` a thin client.
3. Build the `mobile` audience and pairing now.

## Decision

Option 2. Nothing below is built until a native-app item exists. Each point is binding on that item and on any change that would make it harder.

1. **Audience.** `mobile` is reserved as the third `Audience`. A route opts in to it explicitly, like `extension` does today. The default stays web-only. `mobile` tokens are a separate audience, so the API rejects them on routes that don't list `mobile`, and a web cookie or an extension token is never accepted where only `mobile` is listed.
2. **Pairing.** The app pairs through the web pairing page on the extension's model (ADR-0023): PKCE verifier and `state` made on the device, the page opened in `ASWebAuthenticationSession` (iOS) or Android Custom Tabs, never an embedded web view. The web app redirects only to a redirect URI listed exactly in an allowlist (claimed HTTPS app links, not custom schemes). The device exchanges the code with its verifier at a `mobile` token endpoint. Pairing requires step-up on the web side, as it does for the extension.
3. **Tokens.** Short-lived access tokens. A refresh token is allowed for `mobile` (unlike the extension, ADR-0028), because the OS keeps it in hardware-backed storage: iOS Keychain with `kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly`, Android Keystore. Refresh tokens rotate on each use, and reuse of an old one revokes the pairing. Pairings appear in the existing device list with revoke, and the session floors (`pnpm ops:revoke`) cover them.
4. **Step-up.** Rule 8 changes from "web only" to "web or mobile" only when the `mobile` audience ships with passkey step-up: the app runs a WebAuthn assertion through the platform passkey API, and the API checks it the same way as a web step-up (fresh auth time within 5 minutes). The extension stays unable to step up.
5. **Push.** Native push (APNs, FCM) arrives as a `provider` column on `push_subscriptions` through expand/contract: add the column with default `webpush`, backfill, then make it required. Device tokens are encrypted like Web Push endpoints under the T-717 notify key, and payloads stay as small as T-717 requires (no job or company text, only an id the app fetches with its token).
6. **No business logic in web.** `apps/web` renders and forwards. Every action that changes data is an API route in `packages/contracts`, so a native app gets it for free. Web code may:
   - call the API through the typed client or through a `fetch` whose URL starts at the API origin (`/v1/...`);
   - call its own same-origin route handlers, which then call the API;
   - send a body to a URL the API issued for it, such as the presigned upload URL from the files upload route, listed by file in the guard;
   - import constants, types, and pure display helpers from `@autopilot/core`.
     Web code may not import a database, cache, queue, model, cloud SDK, crypto or ATS package, and may not call any other origin. A validator that web runs early for a better form error (today `validateTailoredResume` in the review edit view) is only a pre-check. The API runs the same validator again and is the authority: T-708's edit route must re-run provenance validation before it saves.
7. **Guard.** `apps/web/src/lib/web-boundary.test.ts` enforces point 6: an allowlist of `apps/web` dependencies, an allowlist of bare imports in web source, an allowlist of `@autopilot/core` names with the reason for each, and a check that every `fetch` goes to the API origin, to a same-origin path, or to an API-issued URL listed by file with a reason. Each check is also run on a planted violation, so the test proves it can fail.

## Consequences

- A native app needs a generated client, the pairing screens, the token endpoint and the `mobile` opt-ins. It needs no new business logic, because there is none in web to port.
- Adding a dependency to `apps/web`, a new bare import, or a new `@autopilot/core` name now fails the guard until the allowlist is edited with a reason. That review step is the point.
- T-708 carries a new condition: the API re-validates edits with the provenance validator.
- Refresh tokens on phones are a wider exposure than the extension's session-only tokens. Rotation with reuse detection, hardware-backed storage and revoke in the device list are the controls. The threat model gets a `mobile` row when the item is built.
- Native push adds two providers to the notify pipeline; the T-717 SSRF allowlist gains the APNs and FCM hosts at that time and no others.

## Unblocks

T-733. Any later native-app item, and T-732 (it reuses the rule that web forwards to the API).
