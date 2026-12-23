"""G8 re-review: tailoring threats (threats.py "Tailoring"), checked against main on 2026-12-23."""

ON = "2026-12-23"
BY = "O3 (signed by the watchdog on the PR)"

REVIEW = {
    "TM-TLR-01": {
        "reviewedOn": ON, "reviewer": BY, "residual": "Low",
        "evidence": [
            "#83 provenance validator: packages/core/src/provenance/provenance.test.ts 'rejects a "
            "planted fabricated bullet (AC 2)', 'allows only skills the user has or a fact names, "
            "never a posting term alone', 'checks headers against the stored role'; answers.test.ts "
            "'drops an experience sentence with an invented number or scope word', 'a planted "
            "instruction in the question cannot make an invented claim pass'; coach/checks.test.ts "
            "'drops an invented number'",
            "Human review before One-tap: approval binds the reviewed inputs (approvalIsCurrent, "
            "T-708); apps/api/src/applications/review.int.test.ts 'returns the posting, the resume, "
            "only the cited facts and every answer with its source'",
            "Golden set: packages/evals/src/datasets/tailor-resume.test.ts 'hold 20 golden cases "
            "over 5 personas'; live scoring waits for T-113 recordings.",
        ],
    },
    "TM-TLR-02": {
        "reviewedOn": ON, "reviewer": BY, "residual": "Low",
        "evidence": [
            "#88 packages/core/src/answers/answers.test.ts 'property: a risky, S2 or S3 intent never "
            "derives or composes, whatever the inputs', 'unknown question: needs-you when required, "
            "skipped when optional, never composed'; packages/intents compose-policy.test.ts 'no "
            "risky, S2, S3 or per-company intent is composable'",
            "#124 packages/core/src/policy/lane.test.ts 'AC 2: any unconfirmed risky intent is never "
            "Auto, and is Manual'; matcher.test.ts 'needs 0.97 for a risky intent'",
        ],
    },
    "TM-TLR-03": {
        # Stays Medium: a confident but wrong mapping of a standard field can still pass to review.
        "reviewedOn": ON, "reviewer": BY, "residual": "Medium", "owner": "O3", "dueOn": "public-beta",
        "evidence": [
            "#105 S3 and risky only on exact intent: packages/ats-core/src/plan/build.test.ts 'fills "
            "an S3 field from an exact intent match', 'keeps an S3 value out of a custom field "
            "without an exact mapping'; context.test.ts 'fixed vendor names are exact; a confident "
            "but unreviewed cache row is not', 'only a reviewed row is exact'",
            "Choices map to option labels exactly: build.test.ts 'maps choices to option labels "
            "exactly, and booleans to Yes/No'; intents eval.test.ts 'scores at least 97% with zero "
            "risky false matches'",
            "Review shows every answer with its source (review.int.test.ts); the extension panel "
            "shows filled, needs-you and skipped counts (apps/extension/src/content/run.ts "
            "summaryOf), and the user submits on the page.",
        ],
    },
}
