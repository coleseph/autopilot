# @autopilot/crypto

Envelope encryption for Autopilot (T-104). See `docs/security/crypto.md` for the key policy, rotation and inventory.

- `UserKeyring`: per-user DEK provisioning, unwrap with a TTL cache, `shred`, `rewrap`. Storage is injected (`createWrappedKeyStore` in @autopilot/db).
- `UserKey.encrypt/decrypt(ref, …)`: AES-256-GCM, with AAD bound to user, table, column and row. Synchronous, so it is safe inside `withUserTx`.
- `CredentialCipher`: flag-K values through KMS with the dedicated credentials key.
- `AwsKms` (production) and `LocalKms` (tests and local dev) implement `KeyManagementService`.
- `objectKeyFor`, `isOwnObjectKey`, `createSignedUrlService`: S3 namespacing and signed URLs with an ownership check.
- `uuidv7()`: app-side ids for rows whose id is part of the AAD.
