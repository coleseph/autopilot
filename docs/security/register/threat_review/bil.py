"""G8 re-review: billing threats (threats.py "Billing"), checked against main on 2026-12-23."""

ON = "2026-12-23"
BY = "O3 (signed by the watchdog on the PR)"

REVIEW = {
    "TM-BIL-01": {
        "reviewedOn": ON, "reviewer": BY, "residual": "Low",
        "evidence": [
            "#150 apps/api/src/billing/billing.int.test.ts 'refuses a bad signature, a stale "
            "timestamp and a forged body, storing nothing', 'a replayed event is stored and queued "
            "once; 5 parallel posts all answer 200'",
            "#169 entitlement recomputed from Stripe state: apps/workers/src/billing/sync.int.test.ts "
            "'Stripe state wins over event order: a canceled subscription gives free (test 7)', 'the "
            "nightly reconcile re-syncs paid and recently changed accounts once per day'",
        ],
    },
    "TM-BIL-02": {
        "reviewedOn": ON, "reviewer": BY, "residual": "Low",
        "evidence": [
            "#148 billing.int.test.ts 'AC 2: the free plan caps accepts server-side, and the synced "
            "paid plan lifts it', 'TM-BIL-02: the app role cannot write entitlements or subscriptions'",
            "#138 apps/api/src/queue/queue.int.test.ts 'AC 1: concurrent accepts never exceed the "
            "profile cap'; profiles.int.test.ts 'DB and API reject fit_threshold 40 and daily_cap 50'; "
            "practice.int.test.ts voice minutes cap (429 voice_cap)",
        ],
    },
}
