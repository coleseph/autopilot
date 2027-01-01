# @autopilot/extension

MV3 browser extension (T-408, design in docs/design/T-408.md): fills applications the user approved on supported ATS pages. The user presses Submit, except for applications that automatic sending covers (T-957, design in docs/design/T-957.md).

## Layout (part 1)

- `src/manifest.ts`: the manifest per build target (`dev`, `test`, `staging`, `prod`). Permissions are exactly `storage`, `sidePanel`, `activeTab`, `identity`, and for sending `alarms` and `tabGroups`; host access is the adapter hosts from `@autopilot/ats-adapters` (`ADAPTER_HOSTS`) plus the API origin, and loopback only in non-prod. No `externally_connectable`, `web_accessible_resources` or custom CSP. `manifest.test.ts` pins this.
- `src/hosts.ts`: which page URLs the extension may act on; LinkedIn, Indeed and Glassdoor are refused by name (AB-09).
- `src/messages.ts`: the Zod unions for every internal message (64 KiB inbound cap).
- `src/background/` (invariant carrier): `accept.ts` (the message guard), `tokens.ts` (tokens in `storage.session` only, single-flight refresh), `pairing.ts` + `pkce.ts` (pairing via `chrome.identity.launchWebAuthFlow`), `api.ts` (bearer client), `index.ts` (wiring; only `runtime.onMessage`, never `onMessageExternal`).

- `src/background/send/` and `src/content/send-click.ts` (invariant carriers, T-957): the only way the extension presses Submit. Once a minute `run.ts` asks the server for an application, opens it in its own tab, and lets `redeem.ts` get a permit and redeem it; the content script presses once, right after the server's `go`. `journal.ts` keeps the stage, so a stopped worker never presses twice. Two dependency rules and two Semgrep rules keep every other file away from the press, and `bundle.test.ts` checks what ships.

## Build and test

- `pnpm --filter @autopilot/extension build --target test --api <origin> --app <origin> --files <origin>` writes `dist/<target>/` (`background.js`, `content/<ats>.js`, `panel.js`, `sidepanel.html`, `sidepanel.css`, `manifest.json`). `--files` is the origin presigned resume downloads come from.
- `src/panel/`: the side panel (fixed strings, `textContent` only).
- `e2e/extension.e2e.test.ts` loads the built extension unpacked in Chromium against the fixtures (`pnpm test:e2e`).

## Pairing

The background opens `<app>/extension/pair?code_challenge=…&redirect_uri=https://<ext-id>.chromiumapp.org/pair&state=…`. The web app accepts only a `redirect_uri` listed in `EXTENSION_REDIRECT_URIS` (exact match, one per published extension id). After the user approves with step-up, the browser hands the redirect to the extension, which checks `state` and exchanges the code with its PKCE verifier. Tokens are kept only in `storage.session`, so the user pairs again after a browser restart.

## Build flags (T-008)

`BUILD_FLAGS.submitAssistEnabled` is true only when the bundle is built with `__AUTOPILOT_BUILD_TARGET__ = "prod"`. Every other build presses Submit on the loopback fixtures only, whatever the server says (`mayPress`, `e2e/build-target.e2e.test.ts`).
