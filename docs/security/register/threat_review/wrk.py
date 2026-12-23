"""G8 re-review: worker threats (threats.py "Workers"), checked against main on 2026-12-23."""

ON = "2026-12-23"
BY = "O3 (signed by the watchdog on the PR)"

REVIEW = {
    "TM-WRK-01": {
        "reviewedOn": ON, "reviewer": BY, "residual": "Low",
        "evidence": [
            "#36 apps/workers/src/workflows/workflows.int.test.ts 'a worker killed mid-step resumes "
            "without duplicate side effects (AC 3)'; the outbox row is written in the same "
            "transaction as the state change",
            "#50 apps/workers/src/notify/notify.int.test.ts 'sends once per channel and never twice "
            "when the outbox redelivers (AC 1)'; #232 packages/db/src/auto-attempts.int.test.ts "
            "'runs issued -> bundle_served -> submit_intent -> settled and no step twice'; "
            "applications.int.test.ts 'meters a submit once per application, in the same "
            "transaction (T-508)'",
        ],
    },
    "TM-WRK-02": {
        "reviewedOn": ON, "reviewer": BY, "residual": "Low",
        "evidence": [
            "The queue is the Postgres outbox, not a broker, so only our database roles can write "
            "it. #253 dispatcher.int.test.ts 'a poison message goes dead at claim, is logged, and "
            "never reaches a handler'",
            "#36 engine.int.test.ts 'rejects workflow input with fields beyond ids and enums'; "
            "defineWorkflow Zod-parses every envelope (apps/workers/src/workflows/define.ts)",
        ],
    },
    "TM-WRK-03": {
        "reviewedOn": ON, "reviewer": BY, "residual": "Low",
        "evidence": [
            "#253 dead-lettering on the outbox: dispatcher.int.test.ts 'the last allowed failure "
            "marks the row dead and logs outbox.dead', 'a crashing handler does not stop the rest of "
            "the batch'; OutboxDead and outbox-failed metric filters with alarms "
            "(infra/src/constructs/observability.ts)",
            "Timeouts and per-host concurrency: packages/sources/src/core/__tests__/limits.test.ts "
            "'aborts a response that trickles past the deadline'; #298 host-budget.int.test.ts "
            "'three workers never exceed 2 starts per wall-clock second on one host', 'fails closed "
            "when the store is unreachable'",
            "Stuck jobs: infra/test/scheduler-alarms.test.ts 'alarms on any stale job line', 'alarms "
            "on a run that ignored its timeout'.",
            "The outbox-lag alarm is pending: it lands with #398 (T-718), not merged yet.",
        ],
    },
}
