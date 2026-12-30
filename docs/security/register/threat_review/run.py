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
        # Stays Medium: a browser escape is the worst case here, Chromium runs without its own sandbox,
        # and the egress pin is per vendor, not per tenant.
        "reviewedOn": ON, "reviewer": BY, "residual": "Medium", "owner": "O3", "dueOn": "auto-lane-on",
        "evidence": [
            "#252 infra/test/auto-runner.test.ts 'has no task role: the container holds no AWS "
            "credentials', 'is locked down: read-only root, non-root, no capabilities, scratch only "
            "at /tmp', 'carries no token or secret in its definition'; one-time token: "
            "packages/db/src/auto-attempts.int.test.ts 'serves the bundle once', 'refuses an expired "
            "token', 'caps the lifetime at 15 minutes', 'allows one active attempt per application'",
            "#266 runner-network.test.ts 'is its own VPC, outside the main VPC range', 'DNS "
            "Firewall ... fails closed'.",
            "CO-17 part 1: tools/build/dockerfiles.test.ts 'removes every shell, the package tools and "
            "setuid bits before flattening', 'labels the Chromium revision the pinned Playwright "
            "installs, so a bump cannot drift'; infra/test/auto-runner.test.ts 'CO-17: runs the "
            "scanned runner image by digest from its own repository'. images.yml builds the runner "
            "image, runs image-check.sh (Chromium renders under the hardening flags) and gates it "
            "with Trivy; deploy pushes it through the ECR scan gate. Chromium runs without its own "
            "sandbox (no unprivileged user namespaces on Fargate): the container is the boundary.",
            "CO-17 part 2 (#476): infra/test/runner-network.test.ts 'CO-17: pins each vendor subnet to "
            "that vendor exact hosts on SNI, default drop and alert', 'anchors every exact host at both "
            "ends, so prefix and suffix lookalikes never match', 'gives each vendor exactly its own "
            "hosts and the shared assets, never another vendor host', 'each vendor subnet in one AZ "
            "holds the per-vendor concurrency cap'; packages/contracts/src/auto-egress.test.ts 'never "
            "matches by suffix, prefix, port or a non-target vendor host'; "
            "apps/workers/src/auto-runner/attempt.int.test.ts 'CO-17: a target host on no vendor exact "
            "list gets no token or task, is audited and demoted'; "
            "apps/workers/src/auto-runner/ecs-launcher.test.ts 'CO-17: refuses a vendor with no "
            "configured subnets (fail closed)'; apps/runner/src/auto.e2e.test.ts 'CO-17: allows only "
            "the target vendor exact hosts and the shared assets'. The pin is per vendor: SNI cannot "
            "tell tenants on a shared ATS host apart.",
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
    "TM-RUN-05": {
        # Reviewed by the watchdog on #762 (APPROVED at 65028c4e, migration 0102 read in full).
        "reviewedOn": "2026-12-26", "reviewer": "O2 (signed by the watchdog on #762)", "residual": "Low",
        "evidence": [
            "#762 packages/db/src/send-routes.int.test.ts 'has every route at nobody, no owner, no "
            "deployed commit and no evidence (T-959 AC 1)', 'lets no app, worker or ops role read or "
            "write the tables directly (T-959 AC 1)', 'refuses with 19 ok runs, or a review before the "
            "20th run, or on another commit', 'counts nothing recorded before the last close'",
            "#762 packages/db/src/send-routes.test.ts (grep guard: only the definitions and wrappers "
            "name a writer; the migration's only DML outside bodies is the seed at nobody); "
            "send-pilot-runs.int.test.ts 'the send path flags the owner's unclear attempt, and nobody "
            "else's'; definer-gates.int.test.ts pins app.send_pilot.",
        ],
    },
}
