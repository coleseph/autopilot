"""G8 re-review: database threats (threats.py "Database"), checked against main on 2026-12-23."""

ON = "2026-12-23"
BY = "O3 (signed by the watchdog on the PR)"

REVIEW = {
    "TM-DB-01": {
        "reviewedOn": ON, "reviewer": BY, "residual": "Low",
        "evidence": [
            "#17 drift test: packages/db/src/tx.int.test.ts 'the migrated schema has no drift', "
            "'fails on a user table added without a policy, and on a permissive policy' (runs in "
            "the integration job)",
            "#14 cross-tenant tests: security.int.test.ts 'user B cannot update, delete or re-own "
            "user A’s rows', 'the worker role is isolated the same way', 'no application role is "
            "superuser or bypasses RLS'",
            "Note: the ci.yml jobs named rls-drift and authz-matrix are still placeholders that "
            "echo their owner; the real checks run in the integration and unit jobs.",
        ],
    },
    "TM-DB-02": {
        "reviewedOn": ON, "reviewer": BY, "residual": "Low",
        "evidence": [
            "#36 packages/db/src/applications.int.test.ts 'direct writes are rejected (AC 2)': "
            "'as the app role', 'as the schema owner / superuser connection', 'with the flag set "
            "but no application_events row (checked at commit)'",
            "#14 security.int.test.ts '%s rejects UPDATE, DELETE and TRUNCATE for every role' over "
            "every append-only table, the owner included; Semgrep applications-state-write",
        ],
    },
    "TM-DB-03": {
        "reviewedOn": ON, "reviewer": BY, "residual": "Low",
        "evidence": [
            "#21 per-user DEKs: packages/crypto/src/crypto.test.ts 'crypto-shred makes the key and "
            "every ciphertext unreadable (AC 3)'; security.int.test.ts 'a row cannot hold both value "
            "and enc_value'",
            "#12 RDS StorageEncrypted (infra/test/policy.test.ts); #114 deletion ledger re-applied "
            "after any restore (docs/runbooks/restore.md).",
        ],
    },
    "TM-DB-04": {
        # Stays Medium: a system scope that names no user still reads across users by design.
        "reviewedOn": ON, "reviewer": BY, "residual": "Medium", "owner": "O3", "dueOn": "public-beta",
        "evidence": [
            "#17 withUserTx for user data; 31 enumerated system scopes in packages/db/src/scopes.ts; "
            "tx.int.test.ts 'every use writes an audit event, with the user when there is one', "
            "'rejects unknown scopes, missing reasons, and a user on a subjectless scope', 'a "
            "subjectless scope cannot read user data, only its own policy’s rows'",
            "Lint: eslint.config.mjs RAW_DB bans pg/postgres/drizzle node-postgres imports outside "
            "packages/db, and TENANT_GUC bans setting app.user_id or app.system_scope by hand.",
        ],
    },
    "TM-DB-05": {
        "reviewedOn": ON, "reviewer": BY, "residual": "Low",
        "evidence": [
            "#16 Semgrep .semgrep/sql-raw-outside-db.yml with its self-test file; Drizzle sql "
            "templates bind parameters everywhere else.",
        ],
    },
    "TM-DB-06": {
        "reviewedOn": ON, "reviewer": BY, "residual": "Low",
        "evidence": [
            "#36 defineWorkflow parses every input with a Zod schema of ids and enums "
            "(apps/workers/src/workflows/define.ts); packages/contracts/src/applications.test.ts "
            "(outbox payloads ids and enums only)",
            "Scans of DBOS tables: workflows.int.test.ts 'DBOS system tables hold no S2/S3 values "
            "after a full run (S1, TM-DB-06)'; resume/workflow.int.test.ts and coach/prep.int.test.ts "
            "equivalents.",
        ],
    },
}
