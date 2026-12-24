"""G8 re-review: LLM threats (threats.py "LLM"), checked against main on 2026-12-23."""

ON = "2026-12-23"
BY = "O3 (signed by the watchdog on the PR)"

REVIEW = {
    "TM-LLM-01": {
        # Stays Medium: the injection sets run on replayed responses until T-113's live eval records real ones.
        "reviewedOn": ON, "reviewer": BY, "residual": "Medium", "owner": "O3", "dueOn": "public-beta",
        "evidence": [
            "#25 delimiting: packages/llm-gateway/src/__tests__/untrusted.test.ts 'neutralises forged "
            "opening and closing tags', 'uses a fresh random nonce per delimiter'; gateway.test.ts "
            "'delimits untrusted fields in the rendered prompt'; routes.test.ts 'appends the "
            "untrusted-text notice to the system prompt of untrusted routes'",
            "No tools, schema-only output: anthropic-transport.test.ts 'sends structured output, "
            "effort and a cached system prefix, with no tools or fallbacks'; provenance validators "
            "in packages/core (answers, cover, coach checks)",
            "Eval sets: routes.test.ts 'requires an injection eval set when a field is untrusted (S3, "
            "TM-LLM-01)'; injection.test.ts runs every set; each route test 'has at least five "
            "injection cases'. Open: the sets run on replayed responses until live recordings exist.",
        ],
    },
    "TM-LLM-02": {
        "reviewedOn": ON, "reviewer": BY, "residual": "Low",
        "evidence": [
            "#25 packages/llm-gateway/src/__tests__/guard.test.ts 'route %s refuses every S3 / "
            "never_llm column at registration' and the feed of every N column through every "
            "callable route; routes.test.ts 'builds a strict input schema from the declared fields "
            "only'; boundary copy-sheet-never-reaches-a-model (#328)",
        ],
    },
    "TM-LLM-03": {
        # Medium (watchdog on #415) until the Anthropic DPA is signed and ZDR is requested and
        # confirmed; drops to Low once both are done.
        "reviewedOn": ON, "reviewer": BY, "residual": "Medium", "owner": "cole", "dueOn": "public-beta",
        "evidence": [
            "Commercial API terms with no training and the subprocessor list: "
            "docs/security/register/subprocessors.py (Anthropic, AWS Transcribe rows); "
            "#209/#226 AI services opt-out: infra/test/policy.test.ts 'T-602: only the privacy "
            "workers run the AI opt-out check'",
            "Open for cole: the Anthropic DPA is unsigned (dpaSignedOn None) and zero-data retention "
            "has not been requested.",
        ],
    },
    "TM-LLM-04": {
        "reviewedOn": ON, "reviewer": BY, "residual": "Low",
        "evidence": [
            "#25/#274 budgets fail closed: gateway.test.ts 'over-budget call throws a typed error, "
            "writes a ledger row and never calls the model', 'enforces the per-route global "
            "budget', 'fails closed when spend cannot be read'; budget-holds.test.ts 'fails closed "
            "when the budget store is down, and never calls the model'; db-budget.int.test.ts "
            "'admits at most the calls that fit when 50 run at once across two processes'",
            "routes.test.ts 'refuses ... maxTokens above the ceiling'; #264 retries only for "
            "retryable classes with a breaker; LlmCost metric filter and burn alarms "
            "(infra/src/constructs/observability.ts).",
        ],
    },
    "TM-LLM-05": {
        "reviewedOn": ON, "reviewer": BY, "residual": "Low",
        "evidence": [
            "#25 routes.test.ts 'refuses a cross-user cache unless every input is S0 (S2, "
            "TM-LLM-05)', 'refuses any cache for a route with an S2 input, column or derived'; "
            "gateway.test.ts 'never serves one user’s per-user response to another'",
            "#274 db-budget.int.test.ts 'shares shared-route answers across processes and never "
            "stores per-user ones (AC 2, 4)'; batchable-routes.test.ts 'every batchable route in "
            "the routing table is all-S0 with a shared cache'",
        ],
    },
    "TM-LLM-06": {
        # Stays Medium: k=5 established accounts is a modest bar for a coordinated group.
        "reviewedOn": ON, "reviewer": BY, "residual": "Medium", "owner": "O3", "dueOn": "public-beta",
        "evidence": [
            "#45 packages/intents/src/review.ts PROMOTION_K 5 established accounts or a human "
            "review; review.test.ts 'promotes a standard intent at k distinct established accounts, "
            "not below', 'never auto-promotes a risky intent, however many accounts agree'; "
            "catalog.int.test.ts 'promotes a standard text five established accounts agree on, and "
            "never a risky one'",
            "Global embeddings are built from job text only; profile embeddings stay per user.",
            "k is pinned: review.test.ts asserts PROMOTION_K is 5 before testing the k-1 refusal.",
        ],
    },
}
