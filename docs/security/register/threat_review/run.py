"""G8 re-review: auto runner threats (threats.py "Auto runner"), checked against main on 2026-12-23."""

ON = "2026-12-23"
BY = "O3 (signed by the watchdog on the PR)"

REVIEW = {
    "TM-RUN-01": {
        "reviewedOn": ON, "reviewer": BY, "residual": "Low",
        "evidence": [
            "#10 packages/ats-core/src/guard/deployment.test.ts 'is prod only when build target, "
            "AUTOPILOT_ENV and no test markers all agree', 'cannot be switched to prod by "
            "environment variables alone (dev build)', 'the current test process is never prod'; "
            "route-guard.test.ts 'intercepts every request, aborts real hosts and logs them'",
            "submit-gate.test.ts 'allows only fixture mode, on loopback, with an auto lane and no "
            "challenge', 'fails closed when the switch cannot be read'; #105 execute.test.ts 'never "
            "submits to a real host outside prod'; Semgrep ats-submit-fetch",
        ],
    },
    "TM-RUN-02": {
        # Stays Medium: a browser escape is the worst case here and the runner image is not built yet.
        "reviewedOn": ON, "reviewer": BY, "residual": "Medium", "owner": "O3", "dueOn": "auto-lane-on",
        "evidence": [
            "#252 infra/test/auto-runner.test.ts 'has no task role: the container holds no AWS "
            "credentials', 'is locked down: read-only root, non-root, no capabilities, scratch only "
            "at /tmp', 'carries no token or secret in its definition'; one-time token: "
            "packages/db/src/auto-attempts.int.test.ts 'serves the bundle once', 'refuses an expired "
            "token', 'caps the lifetime at 15 minutes', 'allows one active attempt per application'",
            "#266 runner-network.test.ts 'is its own VPC, outside the main VPC range', 'allows "
            "exactly the shared domain list on SNI, default drop and alert', 'DNS Firewall ... fails "
            "closed'. The egress list is every supported ATS domain, not only the attempt's target host.",
            "Not built: the runner image. images.yml builds and scans only the four service images, "
            "so no patched-Chromium claim is made. Follow-up CO-17: build and scan the runner image "
            "and pin egress per attempt to the target host. The Auto lane stays off until both exist.",
        ],
    },
    "TM-RUN-03": {
        "reviewedOn": ON, "reviewer": BY, "residual": "Low",
        "evidence": [
            "#105 greenhouse.e2e 'challenge-email-code: stops at the code prompt and never types into "
            "it' (and the Lever and Ashby equivalents); #249 apps/runner/src/auto.e2e.test.ts 'a "
            "challenge after the click is reported as a challenge, never typed into'; soak.e2e "
            "'covers every challenge kind and a refused gate'",
            "Semgrep banned-packages refuses CAPTCHA solvers and stealth plugins (AB-08); the "
            "fetcher and runner send our real User-Agent.",
        ],
    },
    "TM-RUN-04": {
        "reviewedOn": ON, "reviewer": BY, "residual": "Low",
        "evidence": [
            "#105 packages/ats-core/src/run/execute.test.ts 'masks S3 fields and S2/S3 ops in "
            "screenshots, and keeps values out of the trace'; greenhouse.e2e 'eeoc: S3 answers are "
            "filled only from exact intents and masked in screenshots'; driver/playwright.test.ts "
            "'falls back to the viewport on the last attempt, still masked'",
            "infra/test/policy.test.ts 'traces expire after 30 days ... including old versions'. The "
            "runner stores no screenshots or traces today (apps/runner takes none), so the "
            "DEK-encrypted trace store is not exercised yet.",
        ],
    },
}
