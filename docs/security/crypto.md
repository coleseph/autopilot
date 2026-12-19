# Cryptography: key policy, rotation and inventory (T-104)

This document satisfies T-104 S1 (ASVS V11.1). The code is in `packages/crypto`, plus `packages/db/src/codecs/encrypted.ts` and `packages/db/src/keys.ts`. Keys are defined in `infra/src/constructs/keys.ts` (T-006).

## 1. Key hierarchy

| Key                                                                                 | Where                                                        | Protects                                                                                                        | Who may use it                                                                        | Rotation                                                               |
| ----------------------------------------------------------------------------------- | ------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------- | ---------------------------------------------------------------------- |
| `alias/autopilot/<env>/data` (KMS CMK)                                              | KMS, T-006                                                   | RDS storage, and wraps every user DEK                                                                           | API task role, only with a `user_id` encryption context (T-006 `EnvelopeKeysPerUser`) | KMS automatic, yearly; old key material stays available for decryption |
| Per-user DEK (AES-256)                                                              | `users.wrapped_dek` (wrapped), memory (unwrapped, TTL cache) | Flag-E columns (`enc_*`): S3 answers, answer overrides, submitted-answer snapshots                              | Code holding a `UserKey` for that user                                                | See §3                                                                 |
| Credentials key (KMS CMK, **to add in T-006**: `alias/autopilot/<env>/credentials`) | KMS                                                          | Flag-K columns: `gmail_connections.enc_refresh_token`, `enc_access_token`, `push_subscriptions.enc_auth_secret` | Gmail worker / notification sender only                                               | KMS automatic, yearly                                                  |
| `alias/autopilot/<env>/objects`                                                     | KMS, T-006                                                   | S3 objects (SSE-KMS); trace/export objects are also DEK-encrypted before upload (T-109)                         | Via S3 only (`kms:ViaService`)                                                        | KMS automatic, yearly                                                  |
| `alias/autopilot/<env>/secrets`, `.../telemetry`                                    | KMS, T-006                                                   | Secrets Manager values; logs and alarms                                                                         | Per T-006                                                                             | KMS automatic, yearly                                                  |
| HMAC pepper (flag H)                                                                | Secrets Manager                                              | Keyed hashes (`token_hash`, `ip_hash`, `subject_hash`, `email_hash`)                                            | API, workers                                                                          | Versioned in Secrets Manager; rehash on next write                     |

The data key and the credentials key are separate (TM-INB-01). A grant on one never opens the other, and `CredentialCipher` refuses a blob that another key wrapped (`KeyId` is pinned on Decrypt).

## 2. Formats and algorithms

| Use                    | Algorithm                                            | Notes                                                                                                            |
| ---------------------- | ---------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------- |
| Field encryption (E)   | AES-256-GCM, 96-bit random IV per value, 128-bit tag | Node `crypto` (OpenSSL). The IV is never reused under one DEK: values are random and far fewer than 2^32 per key |
| Credentials (K)        | KMS `Encrypt` (AES-256-GCM inside the HSM)           | Values are at most 4 KB                                                                                          |
| DEK wrapping           | KMS `GenerateDataKey` (`AES_256`) / `Decrypt`        | Encryption context `{ user_id, purpose: "user_dek" }`                                                            |
| Keyed hashes (H)       | HMAC-SHA-256 with a server pepper                    | T-103/T-105/T-504                                                                                                |
| Ids for encrypted rows | UUID v7 generated in the app (`uuidv7()`)            | The row id is part of the AAD, so it has to be known before the INSERT                                           |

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

| Asset                                                                | Algorithm / size                           | Library             | Key source               | Owner item                 |
| -------------------------------------------------------------------- | ------------------------------------------ | ------------------- | ------------------------ | -------------------------- |
| E columns (3)                                                        | AES-256-GCM                                | node:crypto         | Per-user DEK             | T-104                      |
| K columns (3)                                                        | KMS symmetric (AES-256-GCM)                | @aws-sdk/client-kms | Credentials CMK          | T-104, T-504, T-509        |
| `users.wrapped_dek`                                                  | KMS symmetric                              | @aws-sdk/client-kms | Data CMK                 | T-104                      |
| H columns (4)                                                        | HMAC-SHA-256                               | node:crypto         | Pepper (Secrets Manager) | T-103, T-105, T-504, T-604 |
| `application_snapshots.answers_digest`                               | SHA-256                                    | node:crypto         | n/a                      | T-411                      |
| `files.sha256`, `artifacts.content_sha256`, `job_raw.payload_sha256` | SHA-256                                    | node:crypto         | n/a                      | T-109, T-411, T-301        |
| S3 objects                                                           | SSE-KMS (AES-256)                          | S3                  | Objects CMK              | T-006, T-109               |
| RDS storage and snapshots                                            | AES-256                                    | RDS                 | Data CMK                 | T-006                      |
| TLS in transit                                                       | TLS 1.2+ (ALB policy, RDS `rds.force_ssl`) | AWS                 | ACM                      | T-006                      |
| Extension tokens                                                     | Random 256-bit, stored as HMAC             | node:crypto         | Pepper                   | T-103                      |
