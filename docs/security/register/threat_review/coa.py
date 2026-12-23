"""G8 re-review: coach threats (threats.py "Coach"), checked against main on 2026-12-23."""

ON = "2026-12-23"
BY = "O3 (signed by the watchdog on the PR)"

REVIEW = {
    "TM-COA-01": {
        "reviewedOn": ON, "reviewer": BY, "residual": "Low",
        "evidence": [
            "#206 clock-controlled sweep: apps/workers/src/practice/sweep.int.test.ts 'keeps 23 h 29 "
            "min, deletes 23 h 31 min and every older scan state (AC 1)', 'deletes Transcribe output "
            "older than 23 h 30 min', 'deletes every version and delete marker of the key in both "
            "buckets'; infra/test/policy.test.ts 'traces expire after 30 days and practice audio "
            "after 1, including old versions'",
            "#209/#226 AI services opt-out ('T-602: only the privacy workers run the AI opt-out "
            "check', ADR-0019); mic consent: apps/api/src/practice/practice.int.test.ts 'is "
            "unavailable when the flag is off, and needs consent when it is on'",
        ],
    },
    "TM-COA-02": {
        "reviewedOn": ON, "reviewer": BY, "residual": "Low",
        "evidence": [
            "#176 packages/core/src/coach/checks.test.ts 'keeps supported claims, each with a "
            "source', 'drops a claim with no source or an unknown source', 'drops a number or a name "
            "the sources do not contain'; apps/workers/src/coach/prep.int.test.ts 'an interview item "
            "with an application builds a cited pack'",
            "The brief fetches nothing new: its sources are postings and the registry row we already "
            "hold, fetched earlier by the SSRF-safe connector fetcher (apps/workers/src/coach/brief.ts).",
        ],
    },
}
