# ADR-0028 — Extension tokens stay session-only; re-pairing is one click

- **Status:** Accepted
- **Date:** 2026-12-19
- **Deciders:** lane S1 (T-726 part 2), watchdog Opus review of the T-726 design (PR #265); D-24 taken on its recommendation under D-22 (cole can change it)
- **Source:** Audit 1 finding F-22, decision D-24

## Context

The extension keeps its tokens in `chrome.storage.session` (ADR-0023), so every browser restart unpairs it. The user pairs again each time, and the server keeps the dead pairings until their 7-day idle expiry. D-24 asked whether to keep tokens in memory only, or to persist a refresh token.

## Options

1. **Tokens stay in `storage.session` only.** Make re-pairing one click, and stop the server from piling up dead pairings.
2. **Refresh token in `storage.local`, wrapped by a non-extractable WebCrypto key.**
3. **Refresh token in `storage.local` in the clear.**

## Decision

Option 1.

- A stolen profile directory never yields a refresh token. Option 2 does not change that: the wrapped token and the key that unwraps it live in the same profile, so it only protects against copying a single file. Option 3 is the weakest.
- **Install id.** On first use the background stores a random UUID v4 in `storage.local`. It is not a secret and grants nothing. The pairing exchange (`POST /v1/auth/extension/token`) accepts it as `installationId`, stored in `extension_pairings.installation_id`.
- **Replacement is atomic and only after a completed pairing.** The old pairing is revoked inside the same transaction that creates the new one, and that transaction runs only after the one-time code (which exists only after a step-up) was taken and the PKCE verifier matched. A request with an install id but no completed exchange revokes nothing. The lookup runs under the pairing user's own RLS scope, so another user presenting the same id revokes nothing of the first user's. The audit event `auth.extension.pairing_replaced` carries pairing ids only.
- **Why it is unpaired.** `storage.local` also holds `pairedBefore`, `lastUnpairReason` (`disconnected` or `revoked`) and `deviceLabel`. None is a secret. The side panel shows one sentence and one button per state: never paired, session ended (browser restarted), revoked.
- **One click.** Reconnect runs the same `launchWebAuthFlow` as the first pairing, with `prompt=reconnect` and `device_label` as display hints. The web page never skips step-up: pairing mints an extension refresh token.

## Consequences

- Cost to the user: one click and a passkey touch after each browser start.
- The web device list shows one entry per browser, and the previous refresh family is dead at once instead of idling for 7 days.
- `storage.local` still never holds a token, code, verifier or plan value; a test pins the key set.
- The install id lets the server link a user's own pairings of one browser. It is S1 (readable by the analytics role like the table's other S1 columns) and not a lookup key for anything else.

## Unblocks

T-726 acceptance criteria 3 and 4 (pairing across restarts, actionable not-paired states).
