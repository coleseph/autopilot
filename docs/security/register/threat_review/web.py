"""G8 re-review: web app threats (threats.py "Web app"), checked against main on 2026-12-23.

Each row cites what on main mitigates the threat. A threat with no real mitigation is a gap and
goes back to the watchdog instead of getting a row.
"""

ON = "2026-12-23"
BY = "O3 (signed by the watchdog on the PR)"

REVIEW = {
    "TM-WEB-01": {
        "reviewedOn": ON, "reviewer": BY, "residual": "Low",
        "evidence": [
            "#70 nonce CSP with no unsafe-inline or unsafe-eval: apps/web/src/lib/csp.ts; "
            "apps/web/src/lib/lib.test.ts 'production allows scripts and styles only by nonce, with no "
            "unsafe-* sources (AC 2)'; apps/web/e2e/pages.test.ts 'the page runs with no CSP violations'",
            "No dangerouslySetInnerHTML in apps/web or packages/ui, and no Markdown renderer at all; "
            "the lint rule the control names was missing and is added here (eslint.config.mjs, "
            "JSXAttribute dangerouslySetInnerHTML). #409's source scan covers every raw HTML sink: "
            "apps/web/src/lib/asvs-web.test.ts 'T-510: test for ASVS V3.2.2 and V1.2.1 text reaches "
            "the page through React, never a raw HTML sink'.",
            "API and page text is rendered as React text; the extension panel uses textContent only "
            "(apps/extension/e2e 'the side panel shows the ready list first, as text', #384).",
        ],
    },
    "TM-WEB-02": {
        "reviewedOn": ON, "reviewer": BY, "residual": "Low",
        "evidence": [
            "#35 SameSite=Lax session cookies (apps/api/src/auth/cookies.ts) and a per-session CSRF "
            "token: apps/api/test/behaviour.test.ts 'web POST without matching csrf token is 403; "
            "extension is exempt'; apps/api/test/auth/sessions.test.ts 'a CSRF token minted for "
            "another session is rejected'",
            "Step-up on the most sensitive routes (contract stepUp): apps/api/src/profiles/"
            "profiles.int.test.ts 'PATCH autonomy=auto needs step-up and writes an audit event'; "
            "apps/api/src/agents/actions.int.test.ts 'the first approval of a session needs a fresh "
            "step-up, and the denial says why'",
        ],
    },
    "TM-WEB-03": {
        "reviewedOn": ON, "reviewer": BY, "residual": "Low",
        "evidence": [
            "#70 frame-ancestors 'none' and X-Frame-Options DENY: apps/web/src/lib/csp.ts; "
            "apps/web/src/lib/lib.test.ts (CSP and security headers)",
        ],
    },
    "TM-WEB-04": {
        "reviewedOn": ON, "reviewer": BY, "residual": "Low",
        "evidence": [
            "#70 apps/web/src/lib/lib.test.ts 'logout clears local, session, IndexedDB and Cache "
            "storage' and 'no source file outside client-cache.ts and the sign-out button reads or "
            "writes browser storage'",
            "apps/web/e2e/pages.test.ts 'T-510: test for ASVS V14.3.2 authenticated pages are served "
            "no-store'; S3 reveals live only in component state (#375, 'shows a hidden answer only "
            "on a tap after step-up, never in the document, a URL or storage').",
        ],
    },
    "TM-WEB-05": {
        "reviewedOn": ON, "reviewer": BY, "residual": "Low",
        "evidence": [
            "#70 CSP allowlist of 'self' plus the API origin, font-src 'self' (system fonts, no font "
            "host): apps/web/src/lib/csp.ts; no analytics or widget script in apps/web",
            "Error report scrubbing: apps/web/src/lib/scrub.ts, apps/web/src/lib/lib.test.ts "
            "'error report scrubbing (TM-WEB-05)'; server side packages/observability/src/"
            "exporters.test.ts 'removes user, cookies, bodies, query strings and scrubs values'",
            "Sentry itself is not integrated (no SDK in any package.json), so no page data reaches it "
            "today; the scrubbers above become its beforeSend when it is.",
        ],
    },
}
