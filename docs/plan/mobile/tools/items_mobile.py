"""Source of truth for the mobile plan (W9, T-901 onwards). Run `python3 -B gen_mobile.py` after editing.

Fields match docs/plan/tools/items.py so docs/plan/tools/lanes.py can schedule them. `phase` is M0..M5.
model: O = Opus 5.5, OS = Opus 5.5 design then Sonnet 5.5 build, S = Sonnet 5.5.
"""
I = []


def item(id, phase, model, review, size, pri, deps, hot, title, delivers, acc, tests, files, why, screen=False):
    I.append(dict(id=id, wave=9, phase=phase, lane="M", model=model, review=review, size=size, pri=pri,
                  deps=deps, dec=[], hot=hot, title=title, delivers=delivers, acc=acc, tests=tests,
                  files=files, why=why, screen=screen))


SCREEN = ["T-905", "T-906", "T-908", "T-912"]  # what every screen item waits on

# ---------------------------------------------------------------- M0 foundations
item("T-901", 0, "OS", True, "L", "CRITICAL", [], "apps/api/src/auth",
     "Mobile audience in the API: pairing, tokens and step-up",
     "The API knows two callers, `web` and `extension` (`packages/contracts/src/route.ts`). Add the reserved third, `mobile` (ADR-0029). Opus designs in docs/design/T-901.md and settles three points ADR-0029 left open or got wrong: (1) **Step-up.** ADR-0029 point 4 has the app run a WebAuthn assertion that our API checks. Passkeys are registered with WorkOS (ADR-0006), so our API holds no credential to check it against. Default design: step-up opens the system browser session, the web side re-authenticates exactly as today, and the app exchanges a one-time PKCE-bound code for a grant bound to its pairing id. Confirm against WorkOS docs before choosing anything else. (2) **Pairing strength.** Requiring a second factor to sign in would make the phone stricter than the web. Default design: pairing needs a sign-in no older than 5 minutes; second factor stays required only on step-up routes. (3) **Leftover browser session.** Whether the web session created during pairing is ended once the code is issued. Sonnet builds: `Audience` gains `mobile`; `aud` claim, issuer and token endpoints separate from the extension's (`/v1/auth/mobile/token`, `/refresh`, `/step-up`); 15-minute access tokens, rotating refresh tokens with reuse detection; pairings in the existing table with `audience='mobile'`; the resolver refuses a bearer token whose audience does not match; deny list, floors (`pnpm ops:revoke`), lockout and audit events cover mobile.",
     ["A web cookie, an extension token and a mobile token are each refused on routes that do not list their audience (matrix test over every route)",
      "A replayed pairing code revokes the pairing it created; a reused refresh token revokes the family; both are audited",
      "A step-up grant works only for the pairing that asked for it and expires after 5 minutes",
      "Revoking the phone from the web device list stops its access token within 30 seconds",
      "The refresh token is bound to the app installation, and signing in again on the same phone replaces the old pairing (ADR-0028's installation rule)",
      "Mobile token refresh has its own rate budget and session lookup uses the class T-801 adds; neither shares the 10-a-minute sign-in limit (F-26)",
      "Bulk revocation covers mobile pairings, including the revocation on account deletion that T-803 adds (F-28)",
      "Reading an S3 value needs step-up on the phone, whatever app lock is set",
      "An ADR amends ADR-0029 points 2 and 4 with what was chosen and why"],
     ["Auth integration tests mirroring apps/api/test/auth/extension.test.ts", "Authorization matrix extended to three audiences", "Expand-only migration test if the table changes"],
     ["docs/design/T-901.md", "docs/adr/*", "packages/contracts/src/route.ts", "packages/contracts/src/auth.ts", "packages/contracts/src/routes/auth.ts", "apps/api/src/auth/*", "apps/api/src/routing/*", "packages/db/src/schema/identity.ts"],
     "Authentication is the widest blast radius in the plan; Opus designs, Sonnet builds against the extension's proven pattern, Opus reviews.")

item("T-902", 0, "S", True, "M", "CRITICAL", ["T-901"], "apps/web/src/app/mobile",
     "Web hand-off pages for the app: sign-in, step-up, Gmail return and link association",
     "The app never shows a login form or an embedded web view. Build the pages it opens in the system browser session: `/mobile/pair` (sign in, name the device, issue the code), `/mobile/step-up`, and `/mobile/return` pages that carry only a one-time code and `state` back over a claimed HTTPS link. Serve `/.well-known/apple-app-site-association` and `/.well-known/assetlinks.json` per environment. Redirect targets come from an exact allowlist, as in `apps/web/src/lib/extension-pair.ts`. Chrome can refuse to hand a redirect to an app without a tap, so every return page also shows a 'Return to the app' button.",
     ["A redirect target that is not an exact allowlist entry is refused", "Codes and `state` never appear in logs, caches or the Referer header", "Association files are valid for dev, staging and prod app ids and served as JSON with no redirect", "Each page works at 390px and passes axe",
      "Two people signing in at once do not share a rate limit or lockout: these pages go through the web server, so they need T-802's client address fix first (F-27)"],
     ["Unit tests like extension-pair.test.ts", "Playwright flow with the fake provider"],
     ["apps/web/src/app/mobile/**", "apps/web/src/app/.well-known/**", "apps/web/src/lib/mobile-pair.ts", "infra/src/config.ts"],
     "Follows the extension pairing page; Opus reviews because it issues credentials.")

item("T-903", 0, "S", True, "M", "CRITICAL", [], "apps/mobile",
     "Expo app scaffold, repo rules and CI",
     "Create `apps/mobile` (React Native, Expo, TypeScript strict, Expo Router) on the npm `latest` Expo SDK on the day of the build; 58 on 2026-12-24, with 59 in beta. Three build variants (dev, staging, prod) with separate app ids and API origins; the prod variant cannot be pointed at another origin at run time. Minimum iOS 17.4 and Android 10 (docs/plan/mobile/02_DECISIONS.md MD-05). Work out Metro with pnpm workspaces and exactly one React per app (web and the template pin different 19.3.x). Extend dependency-cruiser: `apps/mobile` may import `packages/contracts`, `packages/core`, `packages/app-client` and nothing else from the workspace. Add to CI: typecheck, lint, jest-expo unit tests, licence allowlist, osv, Semgrep, an unsigned Android build on Ubuntu, an unsigned iOS simulator build on macOS. `pnpm verify` runs the mobile typecheck and unit tests; native builds run only in CI.",
     ["`pnpm verify` passes in a cloud session with no Android SDK, Xcode or Expo account", "CI produces an installable Android debug APK and an iOS simulator app as artifacts", "A planted import of `packages/db` or a second React copy fails CI", "Mobile jobs run only when `apps/mobile` or a package it imports changes, and `ci-ok` still requires them when they run", "An ADR-0029 style guard keeps `apps/mobile` dependencies on an allowlist"],
     ["Boundary self-test with planted violations", "Smoke unit test rendering the root layout"],
     ["apps/mobile/**", ".dependency-cruiser.cjs", ".github/workflows/ci.yml", "pnpm-workspace.yaml", "turbo.json", "CLAUDE.md"],
     "Known tooling with a clear target; Opus reviews the supply-chain and CI changes.")

item("T-904", 0, "OS", True, "M", "CRITICAL", [], "packages/app-client",
     "Shared client package: typed calls, outcomes and view models for web and mobile",
     "Web keeps its data calls in `apps/web/src/lib/*-api.ts` and its wording, grouping and form parsing in about 2,000 lines of `*-view.ts`. A second app would copy all of it and drift. Opus designs `packages/app-client`: a `Transport` port (web forwards cookies and CSRF, mobile sends a bearer token), one `Outcome` and failure-reason type (today in `support-api.ts`), step-up and rate-limit outcomes, a `traceparent` header on every call (the API already accepts one, F-42), file upload and scan-wait, and the rule for what counts as a view model (pure, no React, no platform API). Sonnet builds the core and moves two sections, Insights and Jobs, as the worked example. Web keeps its import paths through re-exports.",
     ["The package imports only `packages/contracts` and `packages/core` (boundary rule)",
      "The package holds no secrets, no cookie handling and no server-only code", "The web Insights and Jobs screens run on it with no change in behaviour (existing tests stay green, unedited except import paths)", "The same view-model tests run under Vitest and Hermes-compatible settings (no Node or DOM globals; a lint rule proves it)", "ADR-0029's web boundary guard is updated with a reason"],
     ["Moved unit tests", "Transport contract test run against both transports"],
     ["docs/design/T-904.md", "packages/app-client/**", "apps/web/src/lib/**", ".dependency-cruiser.cjs"],
     "One good interface here decides whether parity stays cheap; Opus designs, Sonnet moves code.")

item("T-905", 0, "S", False, "L", "HIGH", ["T-904"], "packages/app-client",
     "Move the remaining web calls and view models into the shared client",
     "Move every other section from `apps/web/src/lib`, `review`, `pipeline`, `today`, `practice` and `interviews` into `packages/app-client`, following T-904's two examples. One PR per section, smallest first, so web work in flight is not blocked: needs-you and Today, applications, review, copy sheet, onboarding, profiles and preferences, experience and resume import, answers and self-ID, interviews and prep, practice, inbox, agents, contacts, notifications, security, support, privacy, billing. Screen items may start as soon as their own section has moved.",
     ["No `*-view.ts` with display logic remains in `apps/web/src` except web-only ones listed with a reason", "Web e2e passes unchanged after each PR", "Every moved function keeps its unit tests; package branch coverage is at least 90%"],
     ["Moved unit tests", "Existing web e2e"],
     ["packages/app-client/**", "apps/web/src/**"],
     "Mechanical move against a written pattern.")

item("T-906", 0, "S", True, "M", "CRITICAL", ["T-901"], "packages/contracts",
     "Open the API routes the app needs to the mobile audience",
     "Almost every route allows only `web`. Add `mobile` explicitly, route by route, for the routes in docs/plan/mobile/03_PARITY.md marked for mobile; leave public, extension, Web Push, VAPID and web-session routes alone. Change rule 8 in `apps/api/src/routing/defineRoute.ts` and the step-up contract test from 'web only' to 'web, or web and mobile'. Regenerate OpenAPI. `auth.me` returns `mobile`. Session-list routes keep meaning web sessions; device routes list phones with their kind.",
     ["The set of mobile routes in the contracts equals the set in the parity file (test, both directions)", "CSRF stays required for web and is not asked of bearer callers", "Owner checks and rate limits are unchanged for each opened route", "The extension still cannot reach a step-up route"],
     ["Authorization matrix over every route and audience", "Parity-to-contract test"],
     ["packages/contracts/src/routes/*", "packages/contracts/src/openapi.json", "apps/api/src/routing/defineRoute.ts", "apps/api/src/routing/authz.ts", "apps/api/test/**"],
     "Mechanical but security-relevant; Opus reviews the diff.")

item("T-907", 0, "OS", False, "L", "HIGH", ["T-903"], "apps/mobile/src/ui",
     "Native design system: tokens and components",
     "Give the app the same look as web without copying values. Generate a typed token file from `packages/ui/src/css/tokens.css` (colour in both themes, space, type, radius) with a check that fails when it is stale. Opus writes docs/design/T-907.md: component list matched one to one with `packages/ui` exports, native patterns where web's do not fit (bottom sheet for dialogs, segmented control for link tabs, column pager for the board, cards for tables), touch targets of at least 44pt on iOS and 48dp on Android, Dynamic Type, reduced motion and haptics. Sonnet builds the components.",
     ["Every `packages/ui` export has a native equivalent or a written reason in the design", "Token check fails when CSS changes and the native file does not", "Each component has light, dark and 200% text screenshots", "Every control exposes a role, a label and a state to screen readers", "The `mobile-ios` workflow (split out of ci.yml by T-903 because of macOS runner capacity) has been green for ten consecutive nightly runs, and is then added back to `ci-ok`'s needs in ci.yml (with its skip rule in the ci-ok step and tools/ci/ci-gate.test.ts)"],
     ["React Native Testing Library", "Screenshot tests through react-native-web in Playwright", "Contrast test reused from tokens.test.ts"],
     ["docs/design/T-907.md", "apps/mobile/src/ui/**", "tools/mobile/gen-tokens.ts"],
     "One coherent design pass, then bounded component work.")

item("T-908", 0, "OS", True, "L", "CRITICAL", ["T-903", "T-904"], "tools/mobile-test",
     "Mobile test harness: fake API, screenshots and device flows",
     "Cloud sessions have no Android SDK, Xcode or emulator, so runners need a way to see their screens. Opus designs four layers: (1) jest-expo and React Native Testing Library for logic; (2) a contract-true fake API that serves seeded fixtures and validates every request and response with the Zod contracts, reused from the web e2e fixtures; (3) screenshots of each screen exported through react-native-web and driven by Playwright at 390 and 430 wide, light and dark, used for tests only and never shipped; (4) Maestro flows on an Android emulator (every PR) and an iOS simulator (main and nightly) in GitHub Actions. An egress guard fails any test that reaches a host other than loopback. Sonnet builds it with one example screen.",
     ["`pnpm --filter @autopilot/mobile screens` writes screenshots in a cloud session with no emulator", "The fake API rejects a request or a fixture that breaks its contract", "A planted call to an outside host fails the run", "The Android flow runs in CI in under 15 minutes and stores video and logs on failure", "Flaky tests are fixed, never retried into green: retries are zero and a rerun is reported"],
     ["Self-tests for the fake API and the egress guard", "Example screen covered by all four layers"],
     ["docs/design/T-908.md", "tools/mobile-test/**", "apps/mobile/e2e/**", ".github/workflows/mobile.yml"],
     "The harness decides what 'tested' means for every later item; Opus designs it, Sonnet builds.")

item("T-909", 0, "S", False, "S", "CRITICAL", ["T-903"], "docs/plan/mobile",
     "Parity gate: CI fails when web and mobile drift",
     "Turn docs/plan/mobile/tools/parity.py into a CI check. It lists every web page, server action and API route web calls. A new web page, action or route with no entry fails CI with a message naming the missing row. An entry marked done must name a mobile screen file and a test that exist. A row may be `planned` (with a T-9xx id), `done`, or `web-only` (with a reason). Add a one-line rule to CLAUDE.md. Print parity as a percentage.",
     ["Adding a web server action without a row fails CI", "A `done` row whose screen or test file is missing fails CI", "`python3 tools/plan/parity.py` prints totals and the open rows"],
     ["Pytest with planted violations for each rule"],
     ["tools/plan/parity.py", "tools/plan/test_parity.py", "docs/plan/mobile/tools/parity.py", "CLAUDE.md"],
     "Small script with exact rules.")

# ---------------------------------------------------------------- M1 shell and session
item("T-910", 1, "O", False, "M", "CRITICAL", ["T-902", "T-903", "T-904"], "apps/mobile/src/session",
     "Session on the phone: sign-in, token storage, refresh and sign-out",
     "The only module that touches tokens. PKCE verifier and `state` made with the platform random source; system browser session with HTTPS universal-link return; code exchange; refresh token in Keychain (`AfterFirstUnlockThisDeviceOnly`, no iCloud sync) or Keystore; access token in memory only. One refresh at a time however many calls are waiting, because a double refresh looks like token theft and revokes the pairing. A lost refresh response (network drop after rotation) needs a designed recovery that does not weaken reuse detection. Sign-out revokes on the server first, then clears the device even when offline. Handles pending account links, revoked devices and first-run after reinstall (Keychain survives an uninstall).",
     ["100 concurrent calls with an expired token cause exactly one refresh", "Tokens never appear in logs, crash reports, navigation state or persisted storage outside Keychain and Keystore (test scans all of them)", "A revoked pairing returns the person to sign-in with a plain explanation", "Sign-in works for a new account created on the phone and for an existing one", "After a reinstall the old token is not reused",
      "A 429 or a network error during refresh or session lookup waits and retries; only a definite refusal signs the person out"],
     ["State-machine unit tests including crash points", "Integration against the real API auth module with the fake provider", "Maestro sign-in flow on both platforms"],
     ["apps/mobile/src/session/**"],
     "Token custody and concurrency; mistakes are silent or lock people out. Opus builds it.")

item("T-911", 1, "OS", True, "M", "HIGH", ["T-903"], "apps/mobile/src/security",
     "Protect data on the device",
     "Opus writes the rules in docs/design/T-911.md, mapped to OWASP MASVS; Sonnet builds them as small helpers every screen uses. Server data is cached in memory only: nothing S2 or S3 is written to disk. Cover the screen in the app switcher; block screenshots on Android while an S3 value is shown, and hide it on iOS while the screen is captured. Copied S3 values expire from the clipboard after 2 minutes and do not sync to other devices. Backups exclude app data. HTTPS only on both platforms. Optional app lock with Face ID, Touch ID or fingerprint. A redacting logger; no `console` in release builds. Certificate pinning and root detection are out (MD-11); record the remaining risk in the security register, and it must rate Low.",
     ["An S3 fixture value never appears on disk, in logs or in a crash payload after a full self-ID flow (test greps the app container on the emulator)", "An S3 value shown on screen clears after 2 minutes or when the app goes to the background", "Release builds refuse cleartext HTTP", "A lint rule stops screens from importing storage or clipboard modules directly"],
     ["Unit tests per helper", "Emulator test that inspects app storage", "Lint rule self-test"],
     ["docs/design/T-911.md", "apps/mobile/src/security/**", "eslint.config.mjs"],
     "Security rules need judgement; the helpers are bounded.")

item("T-912", 1, "S", False, "M", "CRITICAL", ["T-904", "T-907"], "apps/mobile/src/app",
     "App shell: navigation, data loading and shared states",
     "Tab bar with Today, Jobs, Applications, Interviews and More; More lists the other web sections from the same `NAV_SECTIONS` data. Each section owns its own route folder so parallel sessions do not touch one file. One query layer over `packages/app-client` with in-memory cache, pull to refresh, cancel on leave, and no automatic retry of writes. Shared states: loading, empty, error with the server's trace id to quote to support, offline, rate limited, and 'update needed'. Account menu and sign-out.",
     ["Every web section is reachable in at most two taps (test reads `NAV_SECTIONS`)", "Going offline shows cached data marked as old and disables writes with an explanation", "A failed write is never repeated without a tap", "Android back and iOS swipe-back behave correctly from a deep link"],
     ["React Native Testing Library for each state", "Navigation test over every section", "Screenshots"],
     ["apps/mobile/src/app/**", "apps/mobile/src/data/**", "packages/app-client/src/nav.ts"],
     "Specified shell over a finished kit.")

item("T-913", 1, "S", True, "S", "HIGH", ["T-910", "T-912"], "apps/mobile/src/session",
     "Step-up on the phone: confirm it is you, then finish the action",
     "Web asks for a recent check before sensitive actions (`apps/web/src/components/step-up-prompt.tsx`). Build the native version: any call that answers `step_up_required` opens one shared prompt, runs T-901's browser step-up, and resumes the exact action the person confirmed. If they have no second factor, explain and link to enrolment as web does.",
     ["Every route with `stepUp: true` open to mobile is covered by one parameterised test", "The resumed action is the one shown in the prompt; changing the screen in between cancels it", "Cancelling leaves everything unchanged"],
     ["Parameterised unit test over the contracts", "Maestro flow for one step-up action"],
     ["apps/mobile/src/session/step-up/**"],
     "Small and well specified; Opus reviews because it guards sensitive actions.")

item("T-914", 1, "S", True, "S", "HIGH", ["T-901", "T-912"], "packages/db/src/switches",
     "Minimum app version and forced update",
     "A bad mobile build cannot be recalled, only refused. Copy the extension's switch (`apps/api/src/auth/extension-version.ts`): `mobile.min_version` per platform, set with `pnpm ops:switch`, read through a short cache, fail closed. The app sends its version and platform on every call; a 426 shows a full-screen update page with the store link and nothing else. Add it to the incident runbook.",
     ["Raising the minimum blocks older builds within 15 seconds on every API task", "Calls with no version are refused once a minimum is set", "The flag is written only through the migrator-owned function"],
     ["Unit and integration tests mirrored from the extension gate"],
     ["apps/api/src/auth/*", "packages/db/src/switches.ts", "apps/workers/src/ops/switch.ts", "docs/runbooks/incident-response.md"],
     "Copies a proven pattern; Opus reviews packages/db.")

item("T-915", 1, "S", False, "S", "HIGH", ["T-902", "T-912"], "apps/mobile/src/app",
     "Open links from email and the web in the app",
     "Web links (`/review/<id>`, `/applications/<id>`, `/interviews/<id>/prep`, `/`, settings pages) open the same screen in the app. One table maps web paths to app screens and is checked against the parity file. Unsubscribe and opt-out links always stay in the browser. Ids are validated as UUIDs, unknown paths open Today, and a link tapped while signed out returns to its target after sign-in.",
     ["Every path in the notification kinds resolves to a screen (test reads `kinds.ts`)", "A crafted link cannot trigger a write, only open a screen", "Links work from a cold start on both platforms"],
     ["Table-driven unit tests", "Maestro deep-link flow"],
     ["apps/mobile/src/links/**"],
     "Table-driven routing.")

# ---------------------------------------------------------------- M2 core journey
item("T-916", 2, "S", False, "M", "CRITICAL", SCREEN, "apps/mobile/src/app/today",
     "Today and Needs you",
     "The action queue: items that need an answer (save to the bank or use once), applications ready to review, interviews to schedule, follow-ups due, and the weekly insight card.",
     ["Answering a needs-you item with each choice web offers has the same effect on the application", "Counts match the web Today page for the same seeded account"],
     [], ["apps/mobile/src/app/(tabs)/today/**"], "Bounded screen over existing routes.", True)

item("T-917", 2, "S", False, "M", "CRITICAL", SCREEN, "apps/mobile/src/app/jobs",
     "Jobs feed",
     "Per-profile feed in the Auto, One-tap and Manual lanes with fit score, reasons, lane reason, posting age and ghost risk. Start, skip with a reason, and report a posting. Shows what is left of the daily and weekly caps. Swipe actions are a shortcut only: each one also has a button and an undo or confirm.",
     ["Accept, skip and report give the same result as web, including when a cap is reached", "A fast double tap creates one application", "The list scrolls smoothly with 500 items on the reference Android phone (docs/plan/mobile/06_QUALITY.md)"],
     [], ["apps/mobile/src/app/(tabs)/jobs/**"], "Bounded screen over existing routes.", True)

item("T-918", 2, "S", False, "M", "CRITICAL", SCREEN, "apps/mobile/src/app/applications",
     "Applications: board, list and detail",
     "Web's board becomes a column pager and its table a sortable, filterable list (profile, column, sort by company, strength, updated). Detail shows status, strength parts, timeline with actors, linked emails, and the right next step for the state.",
     ["Every filter and sort on web exists here and gives the same order for the same data", "Every application state renders with web's label and next action (test over the state enum)"],
     [], ["apps/mobile/src/app/(tabs)/applications/**"], "Bounded screen over existing routes.", True)

item("T-919", 2, "S", True, "L", "CRITICAL", SCREEN + ["T-918"], "apps/mobile/src/app/review",
     "Review an application: edit, approve, skip",
     "The posting with highlighted requirements, the tailored resume with source facts per bullet (tap instead of hover), the cover letter and its one-time template approval, and every form answer with its source. Edit a bullet, approve, skip, download the resume PDF to the share sheet. After approving a One-tap job, say it is ready to submit on the computer.",
     ["Approve sends the fingerprint of exactly what was on screen; if the draft changed, the app shows the new version and asks again", "An edit the API's provenance validator refuses shows the same message as web", "Nothing on this screen submits to an employer", "Source facts can be reached with VoiceOver and TalkBack"],
     [], ["apps/mobile/src/app/review/**"], "Largest screen and the approval point; Opus reviews.", True)

item("T-920", 2, "S", True, "M", "HIGH", ["T-918", "T-911", "T-913"], "apps/mobile/src/app/applications",
     "Ready on your computer, and the copy sheet for manual jobs",
     "The T-732 handoff in the app: approved One-tap applications listed first with 'open on your computer', and for Manual jobs the posting link plus every prepared answer with a copy button. S3 answers stay hidden until the person taps Show and passes step-up, then clear after 2 minutes. The posting opens in the system browser. The app never fills a form or submits.",
     ["The sheet response and screen contain no S3 value until Show is tapped (raw JSON test)", "Copy, clear and capture rules from T-911 apply to every S3 field", "The app has no code path that loads an employer page inside itself (lint rule: no WebView)"],
     [], ["apps/mobile/src/app/applications/**"], "Specified by T-732; Opus reviews S3 handling.", True)

item("T-921", 2, "S", False, "L", "HIGH", SCREEN, "apps/mobile/src/app/profiles",
     "Profiles, targets and preferences",
     "List, create, duplicate, archive and make default; titles with catalog search; preferences (pay, locations, work mode, company size, exclusions); per-profile answer overrides; autonomy, daily and weekly caps, and fit threshold.",
     ["Every field on web's profile and preference forms can be read and changed here (test compares form schemas)", "Field errors from the API show next to the field", "Leaving a changed form asks before discarding"],
     [], ["apps/mobile/src/app/profiles/**"], "Bounded forms over existing routes.", True)

item("T-922", 2, "S", False, "L", "HIGH", SCREEN + ["T-911"], "apps/mobile/src/app/experience",
     "Experience bank and resume import",
     "Roles, facts, projects and skills: add, edit, delete, verify, never-use, and view a fact's source. Import a PDF or DOCX from Files, iCloud Drive or Google Drive through the system picker, straight to the presigned upload with progress, scan wait and fact review. The app deletes its temporary copy.",
     ["Import works from the picker on both platforms and rejects wrong types and sizes before upload", "Putting the app in the background during an upload or scan does not lose the import", "No copy of the resume is left on the device afterwards (test)"],
     [], ["apps/mobile/src/app/experience/**"], "Bounded screens; the upload path is shared.", True)

item("T-923", 2, "S", True, "M", "HIGH", SCREEN + ["T-911", "T-913"], "apps/mobile/src/app/answers",
     "Answers, self-identification and voice profile",
     "The answers bank (list, edit), self-identification with each answer chosen on purpose and 'I don't wish to answer' offered, reveal behind step-up, writing samples and banned phrases.",
     ["No self-ID option is ever preselected", "Self-ID values never reach navigation parameters, logs, the query cache or disk (test)", "Keyboard suggestions and autofill learning are off for S3 fields"],
     [], ["apps/mobile/src/app/answers/**"], "Rules already set by T-206; Opus reviews S3 handling.", True)

item("T-924", 2, "OS", True, "S", "HIGH", [], "apps/web/src/app/onboarding",
     "Consent to AI data use, on web and mobile",
     "Apple guideline 5.1.2(i) requires an app to say where personal data goes to third parties, 'including third-party AI', and to get explicit permission first. Today no web screen asks. Opus designs a short, versioned disclosure (which data, which providers, what never goes: S3 answers), where it is asked, what still works if the person declines, how consent is withdrawn, and how the LLM gateway refuses calls without it. Sonnet builds the API, the storage with RLS, the web step and settings entry, and the shared view model the app will use. The wording goes to counsel with the other legal drafts.",
     ["With no consent recorded, no model call is made for that user (gateway test)", "The check lives in the API and gateway, never only in a client", "Withdrawing consent stops new calls at once and says what stops working", "Consent text version, time and client are audited", "Existing accounts are asked once at next sign-in"],
     ["Gateway and API integration tests", "Web e2e"],
     ["docs/design/T-924.md", "packages/contracts/src/routes/*", "packages/llm-gateway/src/*", "packages/db/src/schema/*", "apps/web/src/app/(app)/onboarding/**"],
     "Legal and gateway behaviour need one careful design; the build is small.")

item("T-925", 2, "S", False, "M", "HIGH", ["T-921", "T-922", "T-923", "T-924"], "apps/mobile/src/app/onboarding",
     "First-run onboarding on the phone",
     "The resumable stepper from web, with each step opening its native screen and returning. Someone can start on the phone and finish on the web, or the other way round. The Gmail step opens Inbox; the extension step explains that submitting needs Chrome on a computer and offers to email the link. Asks for AI consent (T-924). Notification permission is asked in context, not here. T-873 later puts the landing page chat in front of these screens; the split is in doc 21 section 9.",
     ["Stopping at any step and reopening on either client continues at the same step", "A new account can be completed on the phone alone up to its first matched jobs"],
     [], ["apps/mobile/src/app/onboarding/**"], "Specified stepper over finished screens.", True)

# ---------------------------------------------------------------- M3 the rest of parity
item("T-926", 3, "OS", True, "M", "HIGH", SCREEN + ["T-902"], "apps/mobile/src/app/inbox",
     "Inbox and Gmail connection",
     "Status, mode, recent activity with undo, disconnect, and connect with the consent disclosure. Opus designs the connect flow: Google refuses consent inside embedded web views, and today's callback page needs a web session. Default design: the app opens Google's consent in the system browser session, Google returns to the existing verified web origin, and the API completes the connection against a single-use `state` bound to the user and client that started it. The app never holds a Google token. No new Google scope or OAuth project.",
     ["A callback finished by a different user or client than the one that started it is refused", "Declining consent returns cleanly with nothing stored", "Undo reports whether the application moved back, as on web", "docs/security/casa is updated for the mobile entry point"],
     [], ["docs/design/T-926.md", "apps/mobile/src/app/inbox/**", "apps/api/src/inbox/*", "apps/web/src/app/(app)/inbox/callback/route.ts"],
     "Restricted-scope OAuth across two clients needs Opus; the screen is bounded.", True)

item("T-927", 3, "S", False, "M", "HIGH", SCREEN, "apps/mobile/src/app/interviews",
     "Interviews, prep packs and story bank",
     "The interview queue (schedule, thank-you, dismiss), prep pack with questions, gaps, questions to ask and company brief with sources, regenerate, and edit or hide stories.",
     ["Every interview action on web exists here with the same result", "Interview times show in the phone's time zone, with the zone named", "Source links open in the system browser"],
     [], ["apps/mobile/src/app/(tabs)/interviews/**"], "Bounded screens over existing routes.", True)

item("T-928", 3, "OS", True, "M", "HIGH", ["T-927", "T-911"], "apps/mobile/src/app/practice",
     "Interview practice with voice",
     "Start a session, answer by voice or text, see STAR feedback, review and delete sessions, and give or withdraw voice consent. Opus designs recording: phone calls and other audio, headphones changing, the app going to the background, screen lock, storage running out, the 180-second and 8 MB limits, and a format Transcribe takes on both platforms. The file is uploaded with the API's own headers (24-hour retention tag) and deleted from the phone when the upload finishes or fails for good.",
     ["Recording never starts without voice consent and microphone permission, and an indicator always shows", "Each interruption in the design ends in a usable answer or a clear message (test per case)", "No audio file remains on the device after a session, a crash or a sign-out", "Refusing the microphone still allows typed answers"],
     [], ["docs/design/T-928.md", "apps/mobile/src/app/practice/**", "packages/app-client/src/practice/**"],
     "Native audio has many failure cases; Opus lists them, Sonnet builds.", True)

item("T-929", 3, "S", False, "S", "MEDIUM", SCREEN, "apps/mobile/src/app/insights",
     "Insights",
     "Insight cards with evidence, ranges and sample sizes; apply or dismiss a recommendation.",
     ["Sample size and range show on every card, as on web", "Applying asks for confirmation and names what changes"],
     [], ["apps/mobile/src/app/insights/**"], "Small screen over three routes.", True)

item("T-930", 3, "S", False, "M", "MEDIUM", SCREEN + ["T-913"], "apps/mobile/src/app/agents",
     "Agents and contacts",
     "Drafts with their sources: approve (behind step-up), reject, get the message, history. Hand-over opens the phone's own mail app or copies the text. Contacts: list, add, mark as do-not-contact.",
     ["Nothing can be handed over without an explicit approve on this draft's current text", "The app never sends a message itself", "Phone contacts are never read (no contacts permission in either manifest)"],
     [], ["apps/mobile/src/app/agents/**", "apps/mobile/src/app/contacts/**"], "Bounded screens over existing routes.", True)

item("T-931", 3, "S", False, "M", "HIGH", SCREEN + ["T-913"], "apps/mobile/src/app/settings",
     "Settings: security and support access",
     "Web sessions and paired devices (this phone marked), revoke one or all others, app lock setting, and support access: grant, scope, duration, revoke and activity log.",
     ["Revoking this phone signs it out here at once", "Web's device list shows phones with platform and last use", "Support scopes and durations match web's (test reads the shared contract)"],
     [], ["apps/mobile/src/app/settings/security/**", "apps/mobile/src/app/settings/support/**", "apps/web/src/app/(app)/settings/security/page.tsx"],
     "Bounded screens over existing routes.", True)

item("T-932", 3, "S", True, "M", "CRITICAL", SCREEN + ["T-911", "T-913"], "apps/mobile/src/app/settings",
     "Settings: export and delete my data",
     "Request an export, see its status, download it to Files or the share sheet, request account deletion with the 7-day grace, and cancel it. Apple guideline 5.1.1(v) requires deletion to start inside the app.",
     ["Deletion can be started and cancelled without leaving the app, apart from the step-up check", "The export streams to a location the person picks and leaves no copy in the app", "The deletion date is shown everywhere web shows it"],
     [], ["apps/mobile/src/app/settings/data/**"], "Specified by T-210; Opus reviews because it exports everything.", True)

item("T-933", 3, "OS", True, "M", "HIGH", SCREEN + ["T-913"], "apps/mobile/src/app/settings",
     "Billing in the app",
     "Plan, limits and usage, change plan and manage payment, following ADR-0031: Stripe Checkout and the customer portal open in the system browser, on US storefronts only. Opus designs the storefront check (StoreKit storefront and Play billing country, not locale), Google's external content links API and the 24-hour transaction reporting it requires, what is shown outside the US (plan and usage, no link), where the browser returns, and a switch that turns purchase links off by platform without a release. It also writes, without building, the fallback to in-app purchase: an entitlement source on the plan row next to Stripe, and the trigger for using it (a store rejection, or a fee ruling that makes links dearer).",
     ["No purchase link is shown when the storefront is not the US or cannot be read", "Turning the switch off hides links within a minute", "Google transaction reports are sent once per payment and refund, and retried (fake Google API in tests)", "After paying, the new plan shows without restarting the app"],
     [], ["docs/design/T-933.md", "apps/mobile/src/app/settings/billing/**", "packages/billing/**", "apps/workers/src/billing/*", "packages/contracts/src/routes/billing.ts"],
     "Store payment rules carry rejection and money risk; Opus designs, Sonnet builds.", True)

# ---------------------------------------------------------------- M4 native quality
item("T-934", 4, "OS", True, "L", "HIGH", ["T-901"], "apps/workers/src/notify",
     "Native push on the server: APNs and FCM",
     "Extend T-717 as ADR-0029 point 5 sets out: a `provider` column on `push_subscriptions` through expand and contract, device tokens encrypted under the notify key with the same context, tied to the pairing so revoking a phone removes its token. Senders for APNs (HTTP/2, token auth) and FCM HTTP v1, chosen in the composition root, fake transports outside staging and prod, both hosts on the egress allowlist and nothing else. No push relay service. Payloads carry the notification kind and an opaque id only. Definer functions and general-role IAM follow the existing notify rules.",
     ["One needs-you event reaches a browser and a phone once each", "An unregistered token is deleted after the provider says so", "Revoking a pairing or signing out stops pushes to that phone at once", "The body tripwire tests cover both new senders: no job, company or person named"],
     ["Sender contract tests against fake APNs and FCM", "Worker integration tests", "Migration tests on real logins"],
     ["docs/design/T-934.md", "packages/db/src/schema/platform.ts", "apps/workers/src/notify/*", "apps/api/src/notifications/*", "packages/contracts/src/notifications.ts", "infra/src/**"],
     "New providers, keys and a schema change in an invariant carrier.")

item("T-935", 4, "S", False, "M", "HIGH", SCREEN + ["T-934", "T-915"], "apps/mobile/src/app/settings",
     "Notifications on the phone",
     "Ask for permission after the first moment it helps (an approval or a needs-you item), never at launch. Register and refresh the device token, open the right screen from a tap through T-915, group by kind with Android channels, and keep the badge equal to the open needs-you count. Settings screen for channels, quiet hours, digest hour and time zone, shared with web.",
     ["A tap opens the right screen from killed, background and foreground states", "Lock-screen text never names a job, company or person", "Denied permission shows how to turn it on and never asks again by itself", "Preferences changed on web show here, and the other way round"],
     [], ["apps/mobile/src/notifications/**", "apps/mobile/src/app/settings/notifications/**"], "Specified by T-717 and T-934.", True)

item("T-936", 4, "OS", True, "M", "HIGH", ["T-906"], "apps/mobile/src/telemetry",
     "Crash and health reporting without a third party",
     "Traces stop at the API today, so nobody would see a crash loop on phones. Opus designs a small `client.events` route: allow-listed event names and numeric or enum fields only (crash with a symbolicated-later stack, start time, slow screen, failed call with the server's trace id), batched, sampled, rate limited, capped in size, no user text and no free-form strings. Source maps and symbols are kept as private CI artifacts. Dashboards and a crash-free-sessions alarm join the T-718 set. Store crash reports are the second source. No analytics or advertising SDK.",
     ["A payload with any field outside the allow-list is refused by the API", "A crash on the emulator shows up with a readable stack", "From a failed call on a phone, support can find the server trace", "No SDK in the app contacts a host other than ours, Apple's and Google's push services (network test)"],
     ["Contract and classification tests", "Emulator crash test"],
     ["docs/design/T-936.md", "packages/contracts/src/routes/client-events.ts", "apps/api/src/client-events/*", "apps/mobile/src/telemetry/**", "infra/src/constructs/observability.ts"],
     "Deciding what may leave the phone is a privacy call; the rest is bounded.")

ALL_SCREENS = [f"T-{n}" for n in (916, 917, 918, 919, 920, 921, 922, 923, 925, 926, 927, 928, 929, 930, 931, 932, 933, 935)]

item("T-937", 4, "S", False, "M", "HIGH", ALL_SCREENS, "apps/mobile/e2e",
     "Accessibility and device coverage",
     "Run the whole app with VoiceOver and TalkBack rules, 200% text, bold text, reduced motion, dark mode, landscape where supported, right-to-left smoke test, a small phone (320pt wide), a large phone and the oldest supported OS on each platform. Fix what fails.",
     ["An automated check covers every screen: label, role, target size, contrast, no clipped text at 200%", "The core journey (sign in, find a job, review, approve) can be done with a screen reader only, recorded in the PR", "Every Maestro flow passes on the oldest and newest supported OS on both platforms"],
     ["Accessibility sweep over every route", "Maestro matrix nightly"],
     ["apps/mobile/**"], "Checklist work with automated checks.")

item("T-938", 4, "S", False, "M", "MEDIUM", ["T-916", "T-917", "T-918", "T-919", "T-908"], "tools/mobile-test",
     "Performance budgets",
     "Set and enforce the budgets in docs/plan/mobile/06_QUALITY.md: cold start, screen open, scroll smoothness, memory, app size and JavaScript bundle size. Measure on release builds.",
     ["CI fails when the JavaScript bundle grows more than 5% over the recorded baseline without a baseline change in the PR", "A nightly job records start time and frame drops on the emulator and alerts on a 20% regression", "Every screen makes at most the number of calls web makes for it"],
     ["Bundle-size check with a planted regression", "Nightly performance flow"],
     ["tools/mobile-test/perf/**", ".github/workflows/mobile.yml"], "Scripted measurement.")

# ---------------------------------------------------------------- M5 release
item("T-939", 5, "OS", True, "L", "HIGH", ["T-903"], "infra/mobile-release",
     "Build, signing and store release pipeline",
     "Opus designs and Sonnet builds `mobile-release.yml`: native release builds on GitHub's macOS and Ubuntu runners from a tag, no outside build service. Signing keys and store API keys live in a protected GitHub environment that needs a reviewer, never in the repo or a cloud session. Steps: verify the commit is on green main, build once, run the smoke flow on that exact build, SBOM and provenance attestation, upload to TestFlight and Play internal testing, then a separate approved step promotes the same build, with phased rollout and halt. Version and build numbers come from the tag. No over-the-air JavaScript updates at launch (MD-07). Runbook covers key loss, rotation, halt and rollback by minimum version.",
     ["A build from a branch or a dirty tree cannot be signed", "The promoted build is byte-for-byte the tested one", "Workflow passes zizmor and pinned-action checks, and pull requests from forks cannot reach secrets", "A dry run works before any store account exists"],
     ["Workflow lint", "Dry-run job in CI"],
     ["docs/design/T-939.md", ".github/workflows/mobile-release.yml", "docs/runbooks/mobile-release.md", "apps/mobile/app.config.ts"],
     "Signing keys and the supply chain; Opus designs, Sonnet writes the workflow.")

item("T-940", 5, "O", False, "M", "CRITICAL", ["T-901"], "docs/security/register",
     "Mobile threat model and MASVS register",
     "Add the phone to the security register before screens ship: assets, trust boundaries, STRIDE threats and abuse cases for a lost or shared phone, malicious app on the same phone, link hijacking, token theft, push content, clipboard, backups, screenshots, a tampered app and store account takeover. Map OWASP MASVS controls to items and evidence. Add new columns to the classification. Update the privacy policy draft and the subprocessor list with Apple and Google push. The hand-off covers `docs/security/tools/check.py`, which today only accepts items from the main plan.",
     ["Every MASVS control has an item, evidence, or a reason it does not apply", "Every new threat has a control and an owning T-9xx item, with none left High", "`check.py` and `launch_gate.py --verify` pass and accept T-9xx ids"],
     ["Register checks in CI"],
     ["docs/security/register/*", "docs/security/tools/*", "docs/legal/*"],
     "Security architecture; Opus writes it.")

item("T-941", 5, "O", False, "L", "CRITICAL", ["T-910", "T-916", "T-917", "T-919", "T-920", "T-935"], "tools/system-test",
     "Full-stack system test with the phone in the loop",
     "Extend T-728's system test to a real app build on an Android emulator against the real API, workers and database: sign up on the phone, onboard, import a resume, a matched job arrives, accept, review and approve on the phone, the extension on the 'computer' finds it first and fills the fixture form, the user submits there, and the phone gets the push and shows it submitted. Then start on web and finish on the phone, and the reverse. Runs nightly and before every release.",
     ["Passes from an empty database with no manual step and no traffic outside loopback", "Breaking any one link fails with a message naming the stuck step", "One trace id can be followed from the phone tap to the worker"],
     ["The system test itself", "Recorded mutation check"],
     ["tools/system-test/**", ".github/workflows/system.yml"],
     "Crosses every boundary; needs judgement about what to assert.")

item("T-942", 5, "S", False, "M", "HIGH", ["T-924", "T-925", "T-932", "T-933", "T-939"], "docs/runbooks/store",
     "Store listings and review package",
     "Everything the stores ask for, as files in the repo: names, descriptions, keywords, screenshots generated from the T-908 harness, support and privacy URLs, age rating answers, Apple privacy labels and Google data safety answers generated from the classification register, permission wording, review notes, and a demo account on staging with made-up data whose sign-in a reviewer can complete. A checklist maps each Apple and Google rule we rely on to where the app meets it.",
     ["Privacy answers are generated from the register and a check fails when they are stale", "The demo account shows every section with data and cannot reach a real employer or mailbox", "Every permission in the manifests has a reason and a screen that uses it (test)"],
     ["Staleness check", "Manifest permission test"],
     ["docs/store/**", "tools/mobile/store/**"], "Bounded content and generators.")

item("T-943", 5, "O", False, "M", "CRITICAL", ["T-909", "T-914", "T-936", "T-937", "T-938", "T-940", "T-941", "T-942"], "docs/security",
     "Mobile launch gate",
     "Go or no-go with evidence, like T-510: parity file at 100% with no open row, MASVS evidence checked against the built app, full regression on the release candidate on both platforms, restore of a bad release rehearsed with the minimum-version switch, store checklist complete, and the list of steps only cole can do. Fix or file what fails.",
     ["The gate is computed by a script from repo evidence and blocks promotion while NO-GO", "An independent read of auth, storage and push code finds no open High or Critical issue", "Each cole-only step has a link and an exact instruction"],
     ["Gate script tests"],
     ["docs/security/mobile-launch-gate.md", "docs/security/tools/*"],
     "Final judgement across the whole client; Opus.")
