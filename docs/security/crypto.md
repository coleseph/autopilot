# Cryptography: key policy, rotation and inventory (T-104)

This document satisfies T-104 S1 (ASVS V11.1). The code is in `packages/crypto`, plus `packages/db/src/codecs/encrypted.ts` and `packages/db/src/keys.ts`. Keys are defined in `infra/src/constructs/keys.ts` (T-006).

## 1. Key hierarchy

| Key | Where | Protects | Who may use it | Rotation |
| --- | --- | --- | --- | --- |
| `alias/autopilot/<env>/data` (KMS CMK) | KMS, T-006 | RDS storage, and wraps every user DEK | API task role, only with a `user_id` encryption context (T-006 `EnvelopeKeysPerUser`) | KMS automatic, yearly; old key material stays available for decryption |
| Per-user DEK (AES-256) | `users.wrapped_dek` (wrapped), memory (unwrapped, TTL cache) | Flag-E columns (`enc_*`): S3 answers, answer overrides, submitted-answer snapshots | Code holding a `UserKey` for that user | See §3 |
| Credentials key (KMS CMK `alias/autopilot/<env>/credentials`, `infra/src/constructs/keys.ts`, added in T-513) | KMS | Flag-K columns: `gmail_connections.enc_refresh_token` (in use), `enc_access_token` (unused: access tokens stay in memory), `push_subscriptions.enc_auth_secret` (grant to add when T-509 encrypts it) | IAM (`compute.ts`): API `kms:Encrypt` only (`GmailTokenSealOnly`), workers `kms:Decrypt` (`GmailTokenOpen`), both bound to the `gmail_connections` / `enc_refresh_token` encryption context | KMS automatic, yearly |
| `alias/autopilot/<env>/objects` | KMS, T-006 | S3 objects (SSE-KMS); trace/export objects are also DEK-encrypted before upload (T-109) | Via S3 only (`kms:ViaService`) | KMS automatic, yearly |
| `alias/autopilot/<env>/secrets`, `.../telemetry` | KMS, T-006 | Secrets Manager values; logs and alarms | Per T-006 | KMS automatic, yearly |
| `alias/autopilot/<env>/cache` | KMS, T-709 | ElastiCache Serverless (Valkey) storage: rate-limit counters, auth state and, for visitors without an account (T-863), their data key, notice record, counters and address bucket, keys stored as `ap:`+HMAC | Via ElastiCache only; its own key so the ElastiCache service never touches the data key's policy or grants | KMS automatic, yearly |
| `alias/autopilot/<env>/token-signing-<generation>` (asymmetric, ECC_NIST_P256) | KMS, T-890 | Signs device access tokens and phone step-up grants (ES256 JWTs); encrypts nothing | API task role only (`DeviceTokenSign`, ES256 over a digest); the key policy denies `kms:Sign` to everyone else | By hand, yearly, in three deploys (docs/runbooks/api-process.md); KMS cannot rotate asymmetric keys |
| HMAC pepper (flag H) | Secrets Manager | Keyed hashes (`token_hash`, `ip_hash`, `subject_hash`, `email_hash`) | API, workers | Versioned in Secrets Manager; rehash on next write |
| `AUTH_COUNTER_KEY` subkeys (T-510 CO-25) | Derived in memory with HKDF-SHA256 from the `api-auth-keys` secret (`apps/api/src/auth/subkeys.ts`) | `autopilot/lockout/v1`: lockout counter keys; `autopilot/audit-ip/v1`: `audit_events.ip_hash`; `autopilot/device/v1`: `known_devices.device_hash`. The raw key is read only in config and compose (a test enforces it) | API | Rotating the secret re-keys all three; see docs/runbooks/api-process.md |

The data key and the credentials key are separate (TM-INB-01). A grant on one never opens the other, and `CredentialCipher` refuses a blob that another key wrapped (`KeyId` is pinned on Decrypt).

## 2. Formats and algorithms

| Use | Algorithm | Notes |
| --- | --- | --- |
| Field encryption (E) | AES-256-GCM, 96-bit random IV per value, 128-bit tag | Node `crypto` (OpenSSL). The IV is never reused under one DEK: values are random and far fewer than 2^32 per key |
| Credentials (K) | KMS `Encrypt` (AES-256-GCM inside the HSM) | Values are at most 4 KB |
| DEK wrapping | KMS `GenerateDataKey` (`AES_256`) / `Decrypt` | Encryption context `{ user_id, purpose: "user_dek" }` |
| Keyed hashes (H) | HMAC-SHA-256 with a server pepper | T-103/T-105/T-504 |
| Ids for encrypted rows | UUID v7 generated in the app (`uuidv7()`) | The row id is part of the AAD, so it has to be known before the INSERT |

No key is derived from a password: sign-in has no passwords, so no password hashing or password-based key derivation exists in the application. The only derivation is HKDF-SHA-256 from a user's DEK, with a per-purpose label, to key the HMAC digests (`UserKey.hmac`).

Ciphertext envelope v1 (`packages/crypto/src/format.ts`): `'A' 'P' | 0x01 | alg | key version (u16 BE) | body`. Algorithm and key version are carried for agility (S2).

**Associated data** for E values = the 6-byte header, then `"autopilot/v1" NUL user_id NUL table NUL column NUL row_id`. For K values, the KMS encryption context is `{ user_id, table, column, row_id }`. A value copied to another row, column, table or user fails authentication (TM-KEY-01). Integration test: `packages/db/src/codecs/encrypted.int.test.ts`.

## 3. Lifecycle

- **Provision:** `UserKeyring.provision(userId)` at signup. `GenerateDataKey` returns a DEK, and the wrapped copy is saved to `users.wrapped_dek` (`dek_version = 1`) only if absent, so concurrent signups converge.
- **Use:** `keyring.get(userId)` unwraps via KMS **before** any `withUserTx` (KMS is third-party I/O, see T-102). Encrypt and decrypt are synchronous inside the transaction. Unwrapped keys are cached for 5 minutes at most and zeroed on eviction. Concurrent loads are deduplicated.
- **Wrapping-key rotation:** KMS rotates the CMK yearly and needs no action. Moving to a different CMK (for example after a compromise) uses `keyring.rewrap(userId, newKeyId)`, a batch job that decrypts and re-encrypts each wrapped DEK. Ciphertexts are unchanged.
- **DEK rotation:** not routine. The envelope carries a key version, but `application_snapshots` is immutable, so re-encrypting every value under a new DEK needs versioned per-user keys (a `user_keys` table). This is deferred until a DEK-compromise procedure is needed, and will be decided in an ADR. If one user's DEK is exposed today, the procedure is to re-encrypt the mutable columns under a new DEK and re-verify snapshots with `answers_digest`.
- **Crypto-shred (deletion):** `keyring.shred(userId)` sets `wrapped_dek` to NULL and evicts the cache, then the worker deletes the users row (T-210 orchestrates). Afterwards no live system can unwrap the DEK. Another process's cache keeps the key for at most the 5-minute TTL. **Residual risk:** RDS backups still hold the wrapped DEK until they expire (backup retention, D-16). Restoring a backup is a break-glass action and must re-run pending deletions before the restored database serves traffic.
- **Disable:** disabling the data key in KMS makes every unwrap fail closed (tested with `LocalKms.disableKey`).

## 4. Rules for code

- `enc_*` columns accept only the branded `Ciphertext` type that `packages/crypto` produces. A plain string or `Uint8Array` doesn't type-check.
- Never log a DEK, `wrapped_dek` or any plaintext of an E/K column (T-105 redaction treats E/K/H as never-log).
- KMS calls carry an encryption context, and T-006's IAM requires `user_id` on the data key.
- S3 object keys are `users/<user_id>/<purpose>/<file_id>` (`objectKeyFor`). Signed URLs are issued only after the namespace check and a `files` ownership check under RLS, and live at most 10 minutes (`createSignedUrlService`).
- Tests use `LocalKms` (in-process emulator), never real KMS (AC 4).

## 5. Cryptographic inventory

| Asset | Algorithm / size | Library | Key source | Owner item |
| --- | --- | --- | --- | --- |
| E columns (3) | AES-256-GCM | node:crypto | Per-user DEK | T-104 |
| K columns (3) | KMS symmetric (AES-256-GCM) | @aws-sdk/client-kms | Credentials CMK | T-104, T-504, T-509 |
| `users.wrapped_dek` | KMS symmetric | @aws-sdk/client-kms | Data CMK | T-104 |
| H columns (4) | HMAC-SHA-256 | node:crypto | Pepper (Secrets Manager) | T-103, T-105, T-504, T-604 |
| `application_snapshots.answers_digest` | SHA-256 | node:crypto | n/a | T-411 |
| `files.sha256`, `artifacts.content_sha256`, `job_raw.payload_sha256` | SHA-256 | node:crypto | n/a | T-109, T-411, T-301 |
| S3 objects | SSE-KMS (AES-256) | S3 | Objects CMK | T-006, T-109 |
| RDS storage and snapshots | AES-256 | RDS | Data CMK | T-006 |
| Shared KV keys (`ap:` prefix) | HMAC-SHA-256 | node:crypto | `kv-key-secret` (Secrets Manager, 32 bytes) | T-709 |
| Crawl budget keys (`crawl:` prefix) | HMAC-SHA-256 | node:crypto | `crawl-key-secret` (Secrets Manager, 32 bytes, workers only) | T-714 |
| Employer rate-limit keys (`emp:` prefix) | HMAC-SHA-256 | node:crypto | `employer-auth-keys` `KV_KEY_SECRET` (Secrets Manager, 32 bytes, employer API only, never the `kv-key-secret` value) | T-965 |
| Employer session, context and CSRF keys | HKDF-SHA-256 subkeys, HMAC-SHA-256 | node:crypto | `employer-auth-keys` `EMPLOYER_AUTH_KEY` (employer API only) | T-965 |
| Employer visitor address (`X-AP-Client` from the employer web) | HMAC-SHA-256, 30 s window | node:crypto | `employer-client-assertion-key` (employer web and employer API only, never the candidate `client-assertion-key`) | T-965 |
| Shared KV storage | AES-256 | ElastiCache | Cache CMK | T-709 |
| Shared KV auth | SigV4 IAM token (15 min), TLS 1.2+ | @smithy/signature-v4 | API task role | T-709 |
| TLS in transit | TLS 1.2+ (ALB policy, RDS `rds.force_ssl`) | AWS | ACM | T-006 |
| Device access tokens, step-up grants | ES256 (ECDSA P-256, SHA-256) JWT | KMS signs; node:crypto verifies | Token signing key | T-103, T-890 |
| Extension tokens | Random 256-bit, stored as HMAC | node:crypto | Pepper | T-103 |

The application holds no asymmetric keys of its own. Signing and TLS keys live in AWS (ACM and KMS; the token signing key is one), and any asymmetric key added later must be generated in KMS, never in application code.
