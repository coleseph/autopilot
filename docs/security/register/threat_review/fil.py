"""G8 re-review: file threats (threats.py "Files"), checked against main on 2026-12-23."""

ON = "2026-12-23"
BY = "O3 (signed by the watchdog on the PR)"

REVIEW = {
    "TM-FIL-01": {
        # Stays Medium: parsers of hostile documents remain the riskiest code we run.
        "reviewedOn": ON, "reviewer": BY, "residual": "Medium", "owner": "O3", "dueOn": "public-beta",
        "evidence": [
            "#28/#335 scan before use: apps/api/test/files.test.ts 'the scan is pinned to the "
            "version HEAD saw, so a later PUT cannot swap the bytes', 'a stream that errors rejects: "
            "never treated as clean'; apps/workers/src/files/scan.int.test.ts 'discards a file "
            "whose content does not match its type, and audits it', 'leaves the file pending and "
            "promotes nothing when the scanner is down (AC 3)', 'never promotes bytes it did not scan'",
            "#77 sandbox: apps/workers/src/resume/sandbox/sandbox.test.ts 'rejects zip bombs and "
            "archives over the entry cap', 'rejects inputs over 4 MiB and empty inputs', 'reads at "
            "most 10 pages'; infra/test/resume-sandbox.test.ts 'runs in the isolated data subnets "
            "behind a security group with no egress', 'carries no secrets or credentials in its "
            "environment and has hard limits'",
        ],
    },
    "TM-FIL-02": {
        "reviewedOn": ON, "reviewer": BY, "residual": "Low",
        "evidence": [
            "#28 apps/api/test/files.test.ts 'object keys never contain the user-supplied file "
            "name', 'another user's file cannot be completed or downloaded (AC 3)', 'over HTTP: owner "
            "gets a URL, other user gets 404, anonymous 401'; packages/crypto/src/crypto.test.ts "
            "'issues signed URLs only after the namespace and ownership checks, max 10 minutes' "
            "(MAX_SIGNED_URL_SECONDS 600)",
            "#12 infra/test/policy.test.ts 'every bucket blocks public access, is versioned, "
            "encrypted and TLS-only'; downloads are signed for the separate files hostname "
            "(apps/api/src/files/s3-store.ts downloadClient).",
        ],
    },
    "TM-FIL-03": {
        "reviewedOn": ON, "reviewer": BY, "residual": "Low",
        "evidence": [
            "#28 apps/api/test/files.test.ts 'declared type must match extension and be allowed for "
            "the purpose' (image/svg+xml and text/html refused); scan.int.test.ts content-type check",
            "Content-Disposition attachment, RFC 6266/8187 encoded (apps/api/src/files/"
            "content-disposition.ts; files-disposition.test.ts), from the separate files origin.",
        ],
    },
}
