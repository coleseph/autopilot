# API process: build, run and configure (T-701)

The API runs as one Node process: `node apps/api/dist/main.js`. Build it with
`pnpm build:apps` (`BUILD_TARGET=prod` for the production image; the target is
one of the three signals the submit guard needs before anything counts as prod).
In a checkout you can also run `pnpm exec tsx apps/api/src/main.ts`.

The process reads only environment variables, validated once by
`apps/api/src/config.ts` (`loadBootConfig`). A missing or malformed variable stops
the boot with exit code 78 and one line per variable naming it and the problem,
never its value.

## Variables

Always required: `DATABASE_URL`, `API_ORIGIN` (the public API origin; the `iss` of
extension tokens), and five distinct 32+ character secrets `AUTH_GRANT_KEY`,
`AUTH_CSRF_KEY`, `AUTH_CONTEXT_KEY`, `AUTH_REFRESH_PEPPER`, `AUTH_COUNTER_KEY`.

`AUTH_COUNTER_KEY` is never used raw (T-510 CO-25). The API derives one HKDF-SHA256 subkey per use
(`apps/api/src/auth/subkeys.ts`): `autopilot/lockout/v1` for lockout counter keys in the KV,
`autopilot/audit-ip/v1` for `audit_events.ip_hash`, and `autopilot/device/v1` for
`known_devices.device_hash`. Rotating the key re-keys all three at once: lockout counters start
fresh (they expire within 4 hours anyway), every browser counts as new once (one new-device
notice per user on the next sign-in), and `ip_hash` values before and after the rotation no longer
match for the same IP prefix.

**Known one-time break (CO-25 deploy).** The deploy that introduced these subkeys changed how
`audit_events.ip_hash` is keyed. Rows written before it were keyed with the raw `AUTH_COUNTER_KEY`,
rows after it with the `audit-ip` subkey, so an investigation that groups audit rows by `ip_hash`
must not join across that deploy. Old hashes are not migrated (there was no production data).

With defaults: `ENV` (dev), `HOST` (127.0.0.1), `PORT` (8080), `TRUST_PROXY_HOPS`
(0; 1 behind the ALB), `WEB_ORIGIN`, `EXTENSION_ORIGIN`, `LOG_LEVEL` (info),
`SERVICE_VERSION`, `DB_POOL_MAX` (10), `DB_ACQUIRE_TIMEOUT_MS` (3000: how long a request waits for a pooled connection before it gets a 503 `unavailable`; the `db.pool.wait` histogram records every wait, with `outcome=timeout` for the ones that failed. The limit also covers opening a new connection, including the IAM token fetch and the TLS handshake, so a slow database endpoint can trip it with the pool not full), `AUTH_PROVIDER` (workos), `AUTH_SIGNING_KID`,
`METRICS_EXPORT` (`emf` in staging and prod, `none` elsewhere: T-718 per-route metrics as CloudWatch
EMF lines on stdout, flushed on shutdown).

Required in staging and prod (dev and test fall back to in-process stand-ins):

| Variable                                                       | Dev/test fallback when unset                |
| -------------------------------------------------------------- | ------------------------------------------- |
| `AUTOPILOT_ENV` (must equal `ENV`)                             | treated as `ENV`                            |
| `AWS_REGION`, `KMS_DATA_KEY_ID`                                | local KMS emulator (keys lost on restart)   |
| `WORKOS_API_KEY`, `WORKOS_CLIENT_ID`, `WORKOS_COOKIE_PASSWORD` | `AUTH_PROVIDER=fake`                        |
| `AUTH_SIGNING_KMS_KEY_ID` (staging: or `AUTH_SIGNING_KEY_PEM`) | ephemeral key; device tokens die on restart |
| `S3_QUARANTINE_BUCKET`, `S3_DOCUMENTS_BUCKET`                  | in-memory object store                      |
| `CONTACT_KEYS` (`1:<base64 32 bytes>,2:...`)                   | ephemeral contact key                       |

Optional everywhere, all-or-nothing groups (a partly set group fails naming the rest):

- Gmail: `GOOGLE_OAUTH_CLIENT_ID`, `GOOGLE_OAUTH_CLIENT_SECRET`, `GMAIL_REDIRECT_URI`,
  `GMAIL_PUSH_AUDIENCE`, `GMAIL_PUSH_SERVICE_ACCOUNT`, `GMAIL_PUSH_SUBSCRIPTION`, plus
  `KMS_CREDENTIALS_KEY_ID` on AWS KMS. Unset: Gmail status reads "not connected" and
  connecting answers 503. `GMAIL_MOBILE_CONNECT=on` (not part of the group) opens the phone's
  Gmail connect (T-926). Leave it off until a released app build claims `/m/gmail-return`: the
  one-time return nonce reaches the app only through that link. Needs the `/.well-known` files
  (`MOBILE_REDIRECT_URIS`, team id and fingerprint) to be on.
- Stripe: `STRIPE_SECRET_KEY` (live keys only in prod), `STRIPE_WEBHOOK_SECRETS`
  (comma-separated, current first). Unset: checkout and portal answer 503.

Dev and test only (refused elsewhere):

- `LOCAL_KMS_SEED` (32 bytes, base64): derives the local KMS keys, so separate local processes
  share them (`pnpm dev:stack`).
- `AUTH_DEV_EMAIL` (needs `AUTH_PROVIDER=fake`): sign-in skips the hosted page and signs in as
  this user.

The provider redirect URI is the web app's `/auth/callback` (`WEB_ORIGIN`), which calls the API.

## What prod refuses

`ENV=prod` boots only with the shared KV store (`KV_URL` as `rediss://`, `KV_USER`,
`KV_CACHE_NAME`, `KV_KEY_SECRET`) and a KMS token signing key (`AUTH_SIGNING_KMS_KEY_ID`). It
refuses `AUTH_SIGNING_KEY_PEM`: a prod signing key never exists outside KMS. Staging takes a KMS key
or a PEM, never both; the deployed one gets the KMS key.

## Token signing (T-890)

Extension and phone access tokens, and the phone's step-up grants, are ES256 JWTs signed by an
asymmetric KMS key, `alias/autopilot/<env>/token-signing-<generation>`.

- Only the API's task role can sign. Its own policy allows it, and the key's policy denies `kms:Sign`
  to every other principal, root and the deploy role included.
- `AUTH_SIGNING_KMS_KEY_ID` signs. `AUTH_SIGNING_KMS_PUBLISHED_KEY_IDS` (optional, comma-separated)
  names other keys whose tokens are also accepted. `GET /.well-known/jwks.json` publishes exactly the
  accepted keys. A key's id (`kid`) is the RFC 7638 thumbprint of its public key, so nothing sets it.
- At boot each task fetches the public keys and signs a probe. If that fails it exits with `the token
signing key could not be used`, and the deploy rolls back.
- When KMS does not sign, the pairing, refresh or step-up answers 503 `unavailable` and the log has
  `auth.token_signing_failed` with the error class. No pairing or rotation was written, so a refresh
  can be tried again with the same refresh token. A pairing or step-up code is single use and
  already spent, so those start again from the beginning. There is no other key to fall back to. Web
  sign-in does not use this key.

### Rotate the token signing key

KMS cannot rotate an asymmetric key by itself. Rotate once a year, and when a role that could sign
may have been misused. It takes three changes to `TOKEN_SIGNING` in `infra/src/constructs/keys.ts`,
each its own pull request, and each deployed to an environment before the next one:

1. **Publish the next key**: `{ signing: 1, published: [1, 2] }`. Every task now accepts tokens of
   key 2, before any exist. Check that `/.well-known/jwks.json` lists two keys.
2. **Sign with it**: `{ signing: 2, published: [1, 2] }`. During the deploy old tasks sign with key 1
   and new ones with key 2, and both accept both. Check that a new token's `kid` is the second key.
3. **Drop the old key**, at least one hour after step 2 finished in that environment (a token lives
   at most 15 minutes): `{ signing: 2, published: [2] }`. In prod and staging the stack keeps the
   key it no longer manages; schedule its deletion by hand (30 days).

Step 3 removes the old key's alias with the platform stack, before the services stack deploys. Until
the services deploy has finished, a task that restarts or scales out with the step 2 settings cannot
fetch the old key and does not start; running tasks are not affected. A rollback of that services
deploy meets the same problem. The way back is to put the old generation in `published` again and
deploy: the stack then creates a new key under the old alias, which is enough for those tasks to
start. So run step 3 at a quiet hour, and stay until the services deploy is done.

Skipping step 1 signs people's browsers and phones out during the deploy, because old tasks refuse
the new key's tokens. If the old key was misused, do steps 1 and 2 at once and step 3 without the
wait: tokens signed with the old key stop working, and clients refresh.

Outside prod the process installs the T-008 egress guard before building any client. It allows
WorkOS, Google OAuth and Gmail, Stripe and `*.amazonaws.com`, and always refuses real-employer
and job-board hosts.

## Known limits (tracked)

- Feature flags come from built-in defaults (gated features off) until the feature_flags reader
  lands; agent kill switches cannot be flipped at runtime yet.
- New accounts get their data key at sign-up (`provision` right after the users row).
