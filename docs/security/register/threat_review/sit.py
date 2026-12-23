"""G8 re-review: generated site threats (threats.py "Sites"), checked against main on 2026-12-23."""

ON = "2026-12-23"
BY = "O3 (signed by the watchdog on the PR)"

REVIEW = {
    "TM-SIT-01": {
        "reviewedOn": ON, "reviewer": BY, "residual": "Low",
        "evidence": [
            "#97 apps/workers/src/site/site.test.ts 'escapes hostile text and never emits script, "
            "handlers or javascript: links', 'carries a CSP that forbids scripts, images and forms, "
            "and noindex by default', 'rejects input with unknown keys (no raw html or css field can "
            "be smuggled in)', 'drops blocked links, reports them', 'puts rel protections on every "
            "outbound link and a report-abuse link on the page'; docs/runbooks/site-takedown.md",
            "Not live: no route publishes a site and infra has no sites bucket or separate domain yet "
            "(SitePublisher is a seam in apps/workers/src/site/publish.ts).",
        ],
    },
    "TM-SIT-02": {
        "reviewedOn": ON, "reviewer": BY, "residual": "Low",
        "evidence": [
            "#97 site.test.ts 'keeps public facts and drops private, never-use and empty ones', 'omits "
            "a role with no public fact, so its title and employer are not exposed', 'shows only "
            "projects marked public, and does not pull in the facts they reference'",
            "Preview and unpublish wait for the publish route, which is not built (no surface today).",
        ],
    },
}
