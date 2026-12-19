# ADR-0024 — The export worker may unwrap user DEKs (decrypt only)

- **Status:** Superseded by ADR-0026
- **Date:** 2026-12-19
- **Deciders:** lane O3 under D-22 (recommended option on the decision card in the O3 thread; cole's standing rule "merge everything automatically, do not wait for me"), watchdog Opus review
- **Source:** T-210 data export wiring; amends the T-006 infra rule "only the API can use the data (envelope) key" (TM-KEY-02)

## Context

T-006 gave only the API task role access to the environment data key, which wraps every user's DEK (T-104), and pinned that in `infra/test/policy.test.ts`. The T-210 design (merged in #132 and #141) has the export run as a durable worker workflow that decrypts `E` columns and DEK-encrypted files and seals the archive with the user's DEK. With the T-006 rule, every production export would fail with AccessDenied when the worker unwraps the DEK. The workers role also lacked `s3:DeleteObject` on the documents bucket, so archive expiry and download-copy cleanup would fail too.

## Options

1. Grant the existing workers task role `kms:Decrypt` on the data key, limited to a wrapped user DEK (`user_id` present, `purpose = user_dek`), plus `s3:DeleteObject` only under `exports/` and `exports-tmp/`.
2. Add a dedicated privacy worker service and task role that alone runs export and deletion workflows and holds the grant.
3. Keep the T-006 rule; exports never complete in production.

## Decision

Option 1. The workers role gets `EnvelopeKeysUnwrapOnly`: `kms:Decrypt` on the data key with `Null kms:EncryptionContext:user_id = false` and `StringEquals kms:EncryptionContext:purpose = user_dek`. It does not get `Encrypt` or `GenerateDataKey`, so it can never create or rewrap a DEK. It also gets `ExportObjectsDelete` (`s3:DeleteObject` on `documents/exports/*` and `documents/exports-tmp/*`). The S3 export store refuses any other delete key in code as well.

## Consequences

- A compromised workers process can unwrap any user's DEK. That process already reads every user's rows under system scopes (TM-DB-04), so the added exposure is S3-class plaintext. TM-KEY-02 stays Medium, and CloudTrail on `kms:Decrypt` remains the detection.
- The browser runner (T-409) is a separate task with no role, so hostile pages never run next to this grant.
- If the worker fleet splits later, option 2 is the path: move this grant to a privacy-only role and delete it from workers.
- Tests: `infra/test/policy.test.ts` pins the exact statement, conditions and delete prefixes, and `apps/workers/src/privacy/export-store.test.ts` covers the code-side delete guard.

## Unblocks

T-210 (production data export).
