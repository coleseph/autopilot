# @autopilot/web

Next.js 16 App Router UI (T-110). No business logic: it calls the API through the typed client.

- **Shell**: auth-guarded `(app)` layout with the left navigation from docs/plan/07 section 2 (`src/lib/nav.ts` is the single list; a unit test compares it with the spec table). Each section is an empty-state page until its feature item lands. `loading.tsx`, `error.tsx`, `not-found.tsx` and `global-error.tsx` cover the other states.
- **Auth guard**: `requireSession()` forwards the app's session cookies (`__Host-ap_*` only) to the API's `GET /v1/auth/me` (`API_INTERNAL_ORIGIN`, server-only) and redirects to `/login` on any failure, so it fails closed; a pending Google account link redirects to `/login?reason=link_pending`. The browser never handles a token: the cookies are HttpOnly and set by the API. `/auth/login` asks the API for the WorkOS URL and redirects; `POST /auth/logout` (same-origin only) calls `POST /v1/auth/sign-out` with the CSRF header taken from `__Host-ap_csrf` and passes the cleared cookies through. Browser tests use a test session that needs both `AUTOPILOT_E2E_SESSION=1` and `AUTOPILOT_ENV=test|local`; the server refuses to start with the flag in any other environment.
- **CSP**: `src/proxy.ts` (Next 16's middleware) sets a per-request nonce CSP and the security headers. Production has no `'unsafe-inline'` or `'unsafe-eval'`; development adds only what the dev server needs. No third-party origins.
- **Client storage**: nothing is stored in localStorage, sessionStorage or IndexedDB (a test scans the sources). Sign-out calls `clearClientCaches` first.
- **Error reports**: `scrubReport` is the `beforeSend` for the browser error SDK. It drops request, user, breadcrumb and extra data and runs the rest through the register-driven scrubber of `@autopilot/observability/redact`. The SDK itself is wired when the project DSN exists (T-006/T-112).
- **Build**: `next build --webpack` (the repo imports TypeScript with `.js` specifiers; webpack maps them via `extensionAlias`, Turbopack does not). `images.unoptimized` and an override of `sharp` keep the LGPL libvips binaries out of the lockfile.

Tests: `src/lib/lib.test.ts` (unit) and `e2e/shell.test.ts` (production build, Chromium, axe WCAG 2.2 AA on every shell page, CSP headers and nonce, keyboard order, auth guard). The e2e runs in the `fixtures-e2e` job via `pnpm test:e2e`.

- **Extension pairing** (T-408): `/extension/pair` approves a browser-extension pairing with step-up and then redirects to the extension's `https://<ext-id>.chromiumapp.org/pair`. `EXTENSION_REDIRECT_URIS` (server-only, comma separated) lists the exact redirect URIs allowed; with it unset, every pairing request is refused.
