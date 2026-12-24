"""G8 re-review: API threats (threats.py "API"), checked against main on 2026-12-23."""

ON = "2026-12-23"
BY = "O3 (signed by the watchdog on the PR)"

REVIEW = {
    "TM-API-01": {
        "reviewedOn": ON, "reviewer": BY, "residual": "Low",
        "evidence": [
            "#15 route-declared ownership with default deny, generated matrix over the real route "
            "table: apps/api/test/authz-matrix.test.ts 'every route x {owner, other, anonymous, "
            "extension, mobile, mobile_other} (real route table)', 'fails when a non-public route has no fixture'",
            "RLS as the second wall: packages/db/src/security.int.test.ts 'no application role is "
            "superuser or bypasses RLS'; per-table isolation tests (e.g. contacts.int.test.ts "
            "'isolates contacts per user (RLS)')",
        ],
    },
    "TM-API-02": {
        "reviewedOn": ON, "reviewer": BY, "residual": "Low",
        "evidence": [
            "#15 strict schemas only: apps/api/test/defineRoute.test.ts 'rejects non-strict body "
            "schema'; behaviour.test.ts 'unknown request key returns 400 without echoing input'",
            "applications.state is written only through core/state-machine.transition (CLAUDE.md "
            "rule; no request schema carries state, lane or plan).",
        ],
    },
    "TM-API-03": {
        # Stays Medium: no load test has run against a deployed stack yet (nothing is deployed).
        "reviewedOn": ON, "reviewer": BY, "residual": "Medium", "owner": "O3", "dueOn": "first-staging-deploy",
        "evidence": [
            "#12 WAF on the load balancer with an IP rate rule (infra/src/constructs/edge.ts "
            "rateBasedStatement 2000/IP); infra/test/policy.test.ts 'has no plain-HTTP listener "
            "and a WAF on the load balancer'",
            "#15 body limits and per-user limits: behaviour.test.ts '64 KiB + 1 body returns 413 "
            "payload_too_large', 'per-route override above 1 MiB is rejected at registration', "
            "'rate limit keys by user, so one user cannot exhaust another'; timeouts in "
            "apps/api/src/app.ts (connection 10 s, request 30 s)",
            "#251 shared limits fail closed for auth: apps/api/test/kv.test.ts 'other routes fall "
            "back to a strict local limit when the store is down'; resume-file-limits.test.ts "
            "in-flight cap",
            "CPU autoscaling (infra/src/stacks/services-stack.ts) and budget alarms "
            "(infra/src/constructs/budget.ts). Open: a load test once a stack is deployed.",
        ],
    },
    "TM-API-04": {
        "reviewedOn": ON, "reviewer": BY, "residual": "Low",
        "evidence": [
            "#15 behaviour.test.ts 'thrown Error returns 500 with generic message and traceId, no "
            "stack', 'unknown request key returns 400 without echoing input'; T-510 'an unexpected "
            "error is logged server-side with its trace id'",
        ],
    },
    "TM-API-05": {
        "reviewedOn": ON, "reviewer": BY, "residual": "Low",
        "evidence": [
            "#150 Stripe: apps/api/src/billing/billing.int.test.ts 'refuses a bad signature, a "
            "stale timestamp and a forged body, storing nothing', 'a replayed event is stored and "
            "queued once; 5 parallel posts all answer 200'",
            "#78 Gmail Pub/Sub push: packages/inbox/src/gmail/gmail.test.ts 'checks issuer, "
            "audience, service account, expiry and subscription', 'rejects missing, malformed, "
            "unsigned and foreign tokens'; gmail.int.test.ts 'rejects a forged push and ignores "
            "unknown mailboxes'",
            "No auth-provider webhook exists: sessions come from the WorkOS code exchange only, so "
            "that part of the threat has no surface today.",
        ],
    },
    "TM-API-06": {
        "reviewedOn": ON, "reviewer": BY, "residual": "Low",
        "evidence": [
            "#15 Referrer-Policy strict-origin-when-cross-origin on every API response "
            "(apps/api/src/plugins/security.ts; behaviour.test.ts 'every response has the security "
            "headers, errors included') and on web (apps/web/src/lib/csp.ts)",
            "The 15 query schemas in packages/contracts/src/routes carry only ids, enums, limits, "
            "cursors, timestamps, a job-title search and the one-time OAuth code and state; none "
            "carries an S2 or S3 field.",
        ],
    },
}
