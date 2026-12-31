"""G8 re-review: browser extension threats (threats.py "Extension"), checked against main on 2026-12-23."""

ON = "2026-12-23"
BY = "O3 (signed by the watchdog on the PR)"

REVIEW = {
    "TM-EXT-01": {
        # Stays Medium: the ATS page is hostile by design and the content script runs in it.
        "reviewedOn": ON, "reviewer": BY, "residual": "Medium", "owner": "O3", "dueOn": "public-beta",
        "evidence": [
            "#120 one guard for every message, Zod unions per direction, sender id and host "
            "allowlist: apps/extension/src/background/accept.ts; accept-message.test.ts "
            "'rejections' table and 'loopback fixtures only in non-prod builds'",
            "#120 panel messages accepted only from the panel page, never from a tab; the page "
            "context never talks to the extension (manifest.test.ts 'has no externally_connectable, "
            "web_accessible_resources or custom CSP')",
            "#384/#393 the panel never receives a URL or application id; the background resolves "
            "both from its own records (ready.test.ts, fill.test.ts T-708 cases).",
        ],
    },
    "TM-EXT-02": {
        # Stays Medium: a page can still mislabel a visible field; exact-intent S3 limits the harm.
        "reviewedOn": ON, "reviewer": BY, "residual": "Medium", "owner": "O3", "dueOn": "public-beta",
        "evidence": [
            "#105 only planned ops by signature, hidden fields never filled, ambiguous signatures "
            "never filled: packages/ats-core/src/run/execute.test.ts 'never fills a hidden field, and "
            "reports it', 'never fills an ambiguous signature'; greenhouse.e2e 'skips a hidden "
            "honeypot and a duplicated field'",
            "S3 only into exact intents (vendor name or reviewed mapping), stricter than the 0.95 "
            "confidence the control names: build.test.ts 'keeps an S3 value out of a custom field "
            "without an exact mapping'; extension.int.test.ts 'builds the plan for the caller’s own "
            "application, no-store, S3 only where exact' (answers.s3_fill_read audited)",
        ],
    },
    "TM-EXT-03": {
        "reviewedOn": ON, "reviewer": BY, "residual": "Low",
        "evidence": [
            "#35/#120 audience-pinned short tokens and rotation with reuse detection: "
            "apps/api/test/auth/extension.test.ts 'rejects wrong audience, alg none, HS256, unknown "
            "kid, wrong key and tampering', 'rotates; reusing an old token revokes the whole family "
            "and audits refresh_reuse (S2)', 'works on routes that allow the extension and is 403 on "
            "web-only routes (AC 3)'",
            "Device list with revoke (authDevicesRevoke) and the bulk pairing revoke floor "
            "(ops:revoke, #230).",
        ],
    },
    "TM-EXT-04": {
        # Stays Medium until cole's store account setup (2-step verification) is done.
        "reviewedOn": ON, "reviewer": BY, "residual": "Medium", "owner": "cole", "dueOn": "first-store-release",
        "evidence": [
            "#120 MV3, no remote code, minimal permissions: apps/extension/src/manifest.test.ts "
            "'prod permissions are exactly these six: alarms and tabGroups came with sending (T-957)', 'host "
            "permissions equal the adapter hosts plus the API and files origins'",
            "#198 release only from CI on main with attested provenance and a protected environment: "
            ".github/workflows/extension-release.yml; .github/CODEOWNERS covers /apps/extension/",
            "Open: the store account's 2-step verification is a one-time step for cole "
            "(docs/runbooks/extension-release.md, One-time setup 1).",
        ],
    },
    "TM-EXT-05": {
        "reviewedOn": ON, "reviewer": BY, "residual": "Low",
        "evidence": [
            "#105 the DOM snapshot reads only whether a control is empty, never what is typed "
            "(packages/ats-core/src/dom/snapshot.ts); greenhouse.e2e '%s: API and DOM schemas have "
            "the same signatures, DOM has no values' and the ashby e2e equivalent",
            "The extension uploads no DOM schema today: schemas come from the vendor API "
            "(recordFormSchema is server side only).",
        ],
    },
    "TM-EXT-06": {
        "reviewedOn": ON, "reviewer": BY, "residual": "Low",
        "evidence": [
            "apps/extension/src/bundle.test.ts bans submit calls in the built bundles (#177) and "
            ".click() and dispatchEvent( in panel.js and background.js (#384); the submit is "
            "recorded only after the user's own trusted click",
            "#152 undo: apps/api/src/extension/extension.int.test.ts 'undo: only the owner, only "
            "while the observed submit is the latest event' (CO-1 done, CO-12 done in #208)",
        ],
    },
}
