"""G8 re-review: authentication threats (threats.py "Auth"), checked against main on 2026-12-23."""

ON = "2026-12-23"
BY = "O3 (signed by the watchdog on the PR)"

REVIEW = {
    "TM-AUT-01": {
        # Stays Medium: passkeys-first and bot protection live in the WorkOS tenant, never tested on a real one.
        "reviewedOn": ON, "reviewer": BY, "residual": "Medium", "owner": "cole", "dueOn": "public-beta",
        "evidence": [
            "#35 step-up and lockout: apps/api/test/behaviour.test.ts 'step-up route is 403 "
            "step_up_required when auth is stale'; apps/api/test/auth/lockout.test.ts 'locks after "
            "the limit, reports once, and unlocks after the duration'; sessions.test.ts 'rejects an "
            "idle session after 12 h even though the provider still accepts it'; auth rate class "
            "fails closed (#251)",
            "No passwords: ADR-0006 WorkOS AuthKit (passkeys, magic link, Google, MFA).",
            "Open: the WorkOS tenant settings (passkeys first, bot protection) are unverified until "
            "cole runs docs/runbooks/auth-staging.md on a real tenant (CO-3). Not claimed: the "
            "new-device sign-in notice, follow-up CO-21.",
        ],
    },
    "TM-AUT-02": {
        "reviewedOn": ON, "reviewer": BY, "residual": "Low",
        "evidence": [
            "#35 apps/api/test/auth/linking.test.ts 'verified on both sides: pending confirmation', "
            "'unverified linked email: refuse', 'a pending link blocks every non-auth route with 403 "
            "until confirmed', 'confirming needs step-up', 'a linked identity with an unverified email "
            "is refused at the callback'",
        ],
    },
    "TM-AUT-03": {
        "reviewedOn": ON, "reviewer": BY, "residual": "Low",
        "evidence": [
            "#32 apps/api/src/profiles/profiles.int.test.ts 'PATCH autonomy=auto needs step-up and "
            "writes an audit event'; #212 apps/api/src/agents/actions.int.test.ts 'the first approval "
            "of a session needs a fresh step-up', 'an approve without a session id fails closed'; "
            "packages/agents agents.int.test.ts 'first approval in a session needs fresh MFA; then it "
            "approves, executes once and audits'",
            "Session id: agent approvals store approved_session_id on the action row "
            "(packages/db/src/agents.ts); granting and revoking Auto write audit_events.session_id "
            "(CO-22, migration 0074): apps/api/src/profiles/profiles.int.test.ts 'CO-22: granting and "
            "revoking Auto audit the web session id, so both correlate per session'. Auto attempts "
            "run without a web session and correlate by profile id.",
        ],
    },
}
