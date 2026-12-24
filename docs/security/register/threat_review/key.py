"""G8 re-review: key management threats (threats.py "Keys"), checked against main on 2026-12-23."""

ON = "2026-12-23"
BY = "O3 (signed by the watchdog on the PR)"

REVIEW = {
    "TM-KEY-01": {
        "reviewedOn": ON, "reviewer": BY, "residual": "Low",
        "evidence": [
            "#21 packages/crypto/src/crypto.test.ts 'binds header, user, table, column and row into "
            "the AAD and validates names', 'refuses fields of another user and other users’ keys', "
            "'detects tampering anywhere in the ciphertext'",
        ],
    },
    "TM-KEY-02": {
        # Stays Medium: the user_id context must be present but is not bound to the caller's user.
        "reviewedOn": ON, "reviewer": BY, "residual": "Medium", "owner": "O3", "dueOn": "public-beta",
        "evidence": [
            "#145/#161 infra/test/policy.test.ts 'S2: the data (envelope) key needs a user_id "
            "context; privacy workers may only unwrap DEKs (ADR-0024, ADR-0026)'; Gmail and staging "
            "keys are separate with their own context ('has its own key', 'only the general workers "
            "mint staging keys, the API only opens them, both with the context')",
            "CloudTrail on Decrypt: #12 'S4: a multi-region, validated, encrypted trail'; #161 'a "
            "CloudTrail metric filter pages on user-DEK unwraps by the privacy workers role', 'any "
            "data-key Decrypt by the general workers pages at once', 'denied Decrypt calls from any "
            "role page as probes'",
            "#21 crypto.test.ts 'fails closed when KMS refuses (disabled key or wrong context)', "
            "'passes key id, AES_256 and the encryption context on every call', 'provisions once, wraps "
            "with the user_id context'; the wrapped DEK is read under withUserTx(userId), so RLS returns "
            "only that user's row (packages/db/src/keys.ts)",
            "Residual: IAM requires a user_id context but cannot bind it to the caller's user; the "
            "app layer does (CO-19): defineRoute runs each request with a principal under its subject, "
            "and the API's KMS client and keyring refuse any other user_id. "
            "apps/api/test/subject-binding.test.ts 'refuses a KMS call whose context user_id is not "
            "the subject of the request', 'refuses the key of another user even when it is already "
            "in the keyring cache', 'a route handler that asks for another user key fails closed with 500 "
            "and logs it', 'refuses a KMS call inside a request whose context has no user_id at all' "
            "(#459). #461 adds a census of every KMS-reaching call site: apps/api/test/kms-subject.test.ts "
            "'every call that reaches KMS or returns a user key is registered', 'a user id passed to a "
            "KMS-reaching function is the principal, never the request body', and stops a forged attempt "
            "token causing a key fetch: apps/api/src/auto-attempt/auto-attempt.int.test.ts 'never asks "
            "KMS for a user key on the strength of an unverified token'. The workers have no request "
            "subject and stay bound by RLS and IAM only (revisit with CO-18).",
        ],
    },
    "TM-KEY-03": {
        "reviewedOn": ON, "reviewer": BY, "residual": "Low",
        "evidence": [
            "#21 crypto.test.ts 'crypto-shred makes the key and every ciphertext unreadable (AC 3)', "
            "'rejects a ciphertext from another key version and works no more once destroyed'",
            "#114 the deletion ledger is re-applied after any restore (docs/runbooks/restore.md, "
            "pnpm privacy:reapply-deletions).",
        ],
    },
}
