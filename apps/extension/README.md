# @autopilot/extension

MV3 browser extension (T-408, design in docs/design/T-408.md): fills applications the user approved on supported ATS pages; the user always presses Submit.

## Layout (part 1)

- `src/manifest.ts`: the manifest per build target (`dev`, `test`, `staging`, `prod`). Permissions are exactly `storage`, `sidePanel`, `activeTab`, `identity`; host access is the adapter hosts from `@autopilot/ats-adapters` (`ADAPTER_HOSTS`) plus the API origin, and loopback only in non-prod. No `externally_connectable`, `web_accessible_resources` or custom CSP. `manifest.test.ts` pins this.
- `src/hosts.ts`: which page URLs the extension may act on; LinkedIn, Indeed and Glassdoor are refused by name (AB-09).
- `src/messages.ts`: the Zod unions for every internal message (64 KiB inbound cap).
- `src/background/` (invariant carrier): `accept.ts` (the message guard), `tokens.ts` (tokens in `storage.session` only, single-flight refresh), `pairing.ts` + `pkce.ts` (pairing via `chrome.identity.launchWebAuthFlow`), `api.ts` (bearer client), `index.ts` (wiring; only `runtime.onMessage`, never `onMessageExternal`).

## Build and test

- `pnpm --filter @autopilot/extension build --target test --api <origin> --app <origin> --files <origin>` writes `dist/<target>/` (`background.js`, `content/<ats>.js`, `panel.js`, `sidepanel.html`, `sidepanel.css`, `manifest.json`). `--files` is the origin presigned resume downloads come from.
- `src/panel/`: the side panel (fixed strings, `textContent` only).
- `e2e/extension.e2e.test.ts` loads the built extension unpacked in Chromium against the fixtures (`pnpm test:e2e`).

## Pairing

The background opens `<app>/extension/pair?code_challenge=…&redirect_uri=https://<ext-id>.chromiumapp.org/pair&state=…`. The web app accepts only a `redirect_uri` listed in `EXTENSION_REDIRECT_URIS` (exact match, one per published extension id). After the user approves with step-up, the browser hands the redirect to the extension, which checks `state` and exchanges the code with its PKCE verifier. Tokens are kept only in `storage.session`, so the user pairs again after a browser restart.

## Build flags (T-008)

`BUILD_FLAGS.submitAssistEnabled` is true only when the bundle is built with `__AUTOPILOT_BUILD_TARGET__ = "prod"`. Dev and staging builds never help with the submit step.
