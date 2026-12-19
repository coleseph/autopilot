# Auth staging checklist (T-103)

Run once per WorkOS environment before the first real sign-in. Everything here needs a real WorkOS tenant, so CI cannot cover it.

1. Environment settings pass `checkWorkOsSettings` (apps/api/src/auth/workos-config.ts): password sign-in off, SMS codes off, MFA required, passkeys, Magic Auth and Google on, provider idle timeout at most 12 h and absolute timeout at most 30 days.
2. Sign in with a passkey, then confirm `GET /v1/auth/me` shows `authMethod: passkey`.
3. Sign in with Magic Auth, enrol a TOTP factor, then call a step-up route (`POST /v1/auth/sessions/revoke-others`) and confirm 403 `step_up_required` until `/v1/auth/step-up/challenge` + `/verify` succeed.
4. Pair the extension (`/v1/auth/extension/pair` then `/token`), refresh twice, replay the first refresh token after 15 s and confirm the device is revoked and `auth.extension.refresh_reuse` is audited.
5. Link detection: sign in with Google using an email that already has a Magic Auth account. The link signal from WorkOS is not wired in T-103; record what WorkOS returns here and open a follow-up.
6. Redirect URI: the WorkOS dashboard redirect URI and the API's `AUTH_REDIRECT_URI` must both be `<web origin>/auth/callback`. The web route (`apps/web/src/lib/auth-flow.ts`) calls the API callback server-side, forwards the `__Host-ap_*` cookies and redirects the browser; the API itself only replies with JSON. Confirm a full sign-in lands on `/`.
7. Check that audit rows contain no emails, tokens or one-time codes.

Production wiring still to do under T-006: KMS-backed JWT signer, shared KV store (replaces `MemoryKv`), secrets and config injection.
