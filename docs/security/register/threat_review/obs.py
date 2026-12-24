"""G8 re-review: observability threats (threats.py "Observability"), checked against main on 2026-12-23."""

ON = "2026-12-23"
BY = "O3 (signed by the watchdog on the PR)"

REVIEW = {
    "TM-OBS-01": {
        "reviewedOn": ON, "reviewer": BY, "residual": "Low",
        "evidence": [
            "#26 packages/observability/src/redact.test.ts 'covers the whole register', 'never emits a "
            "real-looking S3 value through any path (AC 2)', 'drops unknown keys and binary values', "
            "'generated file matches the register'; metrics.test.ts 'no attribute name is an id, or an "
            "S2 or S3 column of the register'",
            "#29 Sentry scrubbing: exporters.test.ts 'removes user, cookies, bodies, query strings and "
            "scrubs values'; Semgrep s3-fields.generated",
        ],
    },
    "TM-OBS-02": {
        "reviewedOn": ON, "reviewer": BY, "residual": "Low",
        "evidence": [
            "#14 append-only audit_events: packages/db/src/security.int.test.ts '%s rejects UPDATE, "
            "DELETE and TRUNCATE for every role' (the owner is stopped by the trigger too); retention "
            "purge only under its own scope (apps/workers/src/retention/purge.int.test.ts)",
            "Separate locked store: #12 CloudTrail to an Object Lock bucket ('S4: a multi-region, "
            "validated, encrypted trail writes to an Object Lock bucket'); pgaudit logs DDL and role "
            "changes (infra/src/constructs/database.ts), so dropping the trigger leaves a record.",
            "CO-20: audit_events and staff_audit_events are exported to an Object Lock bucket "
            "(compliance mode in prod, 1095 days) with user ids replaced by a per-user HMAC pseudonym "
            "computed in the database: packages/db/src/audit-export.int.test.ts (no raw user id or "
            "ip_hash in any exported line; the pseudonym cannot be recomputed after the account is "
            "deleted); apps/workers/src/audit/export.int.test.ts (SHA-256 chain between objects, fenced "
            "cursor, reconcile gap); infra/test/policy.test.ts CO-20 tests (workers may only put under "
            "the two prefixes, nobody may bypass retention, key other-caller alarm, lag, gap and failure "
            "alarms). Verification: docs/runbooks/restore.md, Audit export.",
        ],
    },
    "TM-OBS-03": {
        "reviewedOn": ON, "reviewer": BY, "residual": "Low",
        "evidence": [
            "#26 packages/observability/src/logger.test.ts 'keeps hostile input inside one JSON line "
            "(V16.4.1)'; the logger takes an event name plus structured fields, and redact.test.ts "
            "'truncates long strings'",
        ],
    },
}
