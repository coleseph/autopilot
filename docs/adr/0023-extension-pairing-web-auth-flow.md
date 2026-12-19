# ADR-0023 — Extension pairing through launchWebAuthFlow, tokens in session storage

- **Status:** Accepted
- **Date:** 2026-12-19
- **Deciders:** watchdog (Opus review of the T-408 design, PR #113), under D-22
- **Source:** T-408 design (docs/design/T-408.md §4); amends the pairing step of T-103 under ADR-0002 and ADR-0006

## Context

T-103 delivered the one-time pairing code from the web app to the extension through `chrome.runtime` external messaging. That needs `externally_connectable` in the manifest, which lets web pages message the extension. T-408's security acceptance S1 forbids `externally_connectable` (TM-EXT-01), and S2 keeps tokens only in `chrome.storage.session`.

## Options

1. Keep external messaging and restrict `externally_connectable` to the app origin.
2. Use `chrome.identity.launchWebAuthFlow` with an `https://<extension-id>.chromiumapp.org/` redirect, PKCE and an exact-match redirect allowlist on the web app.
3. Have the user copy a code from the web app into the extension by hand.

## Decision

Option 2. The background creates a PKCE verifier and `state`, opens `<app>/extension/pair` with `launchWebAuthFlow`, and the web app (after step-up) redirects only to a `redirect_uri` listed exactly in `EXTENSION_REDIRECT_URIS`. The browser hands that redirect to the extension, never to a website. The background checks `state` and exchanges the code with its verifier at `POST /v1/auth/extension/token`. The manifest has no `externally_connectable`.

Tokens are kept only in `chrome.storage.session` (pinned to `TRUSTED_CONTEXTS`), so the user pairs again after a browser restart.

## Consequences

- The pairing code stays single use, lives 60 s, and is bound to the PKCE challenge and the approving user (T-103). Replaying a used code now revokes the pairing it created and audits `auth.extension.code_reuse` at warning level.
- The pair page names which extension build is asking, from the label on its allowlist entry.
- A browser restart means pairing again; the server-side refresh family stays until its idle expiry and can be revoked from the device list.
- Tests: `apps/extension/src/manifest.test.ts` (no `externally_connectable`), `apps/extension/src/background/pairing.test.ts`, `apps/web/src/lib/extension-pair.test.ts`, `apps/api/test/auth/extension.test.ts` (code replay).

## Unblocks

T-408.
