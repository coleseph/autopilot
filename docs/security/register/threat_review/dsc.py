"""G8 re-review: discovery threats (threats.py "Discovery"), checked against main on 2026-12-23."""

ON = "2026-12-23"
BY = "O3 (signed by the watchdog on the PR)"

REVIEW = {
    "TM-DSC-01": {
        "reviewedOn": ON, "reviewer": BY, "residual": "Low",
        "evidence": [
            "#47 SSRF-safe fetcher: packages/sources/src/core/__tests__/ssrf.test.ts 'URL policy' "
            "(scheme, port, credentials, IP literals incl. 169.254.169.254 and decimal/hex forms), "
            "'address policy (after DNS)' (private, link-local, the 169.254.170.2 task-metadata "
            "address, mapped IPv6), 'refuses a host when any one answer is private (mixed DNS)', "
            "'connects to exactly the address it checked (pinned)', 'follows at most 3 redirects', "
            "'refuses a redirect hop that leaves the allowed hosts'",
            "Not built: an egress proxy for the general workers (only the auto runner has an egress "
            "guard, infra/src/constructs/runner-network.ts). Workers run on Fargate, which has no EC2 "
            "instance metadata service, so the IMDSv2 hop-limit control does not apply; the task "
            "metadata address is refused by the address policy above.",
        ],
    },
    "TM-DSC-02": {
        # Stays Medium: a real ATS board can still host a scam posting.
        "reviewedOn": ON, "reviewer": BY, "residual": "Medium", "owner": "O3",
        "evidence": [
            "Postings only from ATS boards and licensed sources with terms flags: "
            "connectors.har.test.ts 'serves the six ATSs with valid terms flags and licence notes'; "
            "scheduler.har.test.ts 'refuses a connector whose terms flags are invalid or name another "
            "source'",
            "Apply URLs: resolver.test.ts 'knows the ATS hosts apply URLs may point at (TM-DSC-02)'; "
            "#377 apps/api/src/applications/ready.test.ts 'returns the adapter’s canonical URL for a "
            "supported posting', 'denies everything without adapters (the default)'",
            "Ghost heuristic: packages/core/src/scoring/scoring.test.ts 'halves freshness every 14 "
            "days and penalizes likely ghosts'. Not built: a scam heuristic and the user report "
            "button (no route or UI exists).",
        ],
    },
    "TM-DSC-03": {
        "reviewedOn": ON, "reviewer": BY, "residual": "Low",
        "evidence": [
            "#47 packages/sources/src/core/__tests__/limits.test.ts 'decompression bombs' ('stops a "
            "%s bomb at the decoded-size cap'), 'refuses a declared content-length over the cap "
            "without reading', 'stops an undeclared stream at the wire cap', 'aborts a response "
            "that trickles past the deadline', 'refuses unknown content encodings'",
        ],
    },
    "TM-DSC-04": {
        "reviewedOn": ON, "reviewer": BY, "residual": "Low",
        "evidence": [
            "robots and rate limits: registry.test.ts 'does not fetch a page robots.txt disallows', "
            "'unreachable robots.txt (5xx) means do not crawl'; politeness.test.ts 'never exceeds the "
            "per-host rate or concurrency with 300 concurrent callers on 3 hosts', 'pauses a host on "
            "429 for Retry-After'; #303 CRAWL_POLICY and docs/policies/crawler-policy.md",
            "ssrf.test.ts 'requires an honest User-Agent with a contact page'; terms flags per "
            "source (connectors.har.test.ts); saved LinkedIn, Indeed and Glassdoor URLs are never "
            "fetched (packages/sources/src/core/resolver.ts, resolver.test.ts).",
        ],
    },
}
