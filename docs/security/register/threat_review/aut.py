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
            "T-803 (#519): a deletion request revokes every other web session at the provider, keeps "
            "the requesting one for status and cancel, and denies the extension pairings it revoked: "
            "apps/api/src/compose-deletion.int.test.ts 'revokes the other sessions and the extension "
            "tokens, and keeps the requesting session'. Low residual: with WorkOS a revoked "
            "session's access token can still verify until it expires (minutes), because the API "
            "verifies the JWT locally and there is no per-user not-before (only the operator floor). "
            "A pending_deletion user is limited to the status, cancel, step-up and sign-out routes "
            "meanwhile (T-810; contracts PENDING_DELETION_ROUTE_IDS, enforced in defineRoute by route "
            "id): apps/api/test/pending-deletion-routes.test.ts 'every other signed-in route refuses "
            "with 403 pending_deletion, from web and extension'; apps/api/test/auth/account-status.test.ts "
            "'reaches the status, cancel and auth routes, and nothing else (403 pending_deletion)'. "
            "Once the account is gone a surviving web session gets a 401 and is revoked at the "
            "provider: apps/api/test/auth/account-status.test.ts 'answers 401, revokes the provider "
            "session and clears the cookies'. A per-user floor needs a migration and belongs with "
            "the T-901 floor work.",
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
    "TM-AUT-04": {
        "reviewedOn": "2026-12-24", "reviewer": "O2 (T-901; signed by the watchdog on the PR)", "residual": "Low",
        "evidence": [
            "T-901 T2b, #534: apps/api/test/auth/mobile.test.ts 'a stolen refresh token with no "
            "proof, or a proof from another key, is refused and the token survives'; 'refuses the "
            "wrong htm or htu, an iat 61 s off either way, and a header naming a key'; 'a replayed "
            "proof jti is refused and audited, and the token survives'; 'a proof from the device key "
            "rotates; a late reuse of the old token revokes the family'",
            "Revoke: apps/api/test/auth/mobile.test.ts 'a revoke that only reaches the store stops "
            "the token within 30 s (the active cache)'; 'the pairings floor stops mobile tokens "
            "issued before it'",
            "Residual: hardware-backed storage and the key's non-exportability are app requirements "
            "(T-910, T-911); malware on the unlocked phone can use the key in place.",
        ],
    },
    "TM-AUT-05": {
        "reviewedOn": "2026-12-24", "reviewer": "O2 (T-901; signed by the watchdog on the PR)", "residual": "Low",
        "evidence": [
            "Pairing freshness and link allowlist, #534: apps/api/test/auth/mobile.test.ts 'needs a "
            "sign-in no older than 300 s: 299 s passes, 301 s is told to re-authenticate'; 'refuses "
            "a redirect that is not an exact configured app link'; 'with no configured app links, "
            "mobile pairing is off'",
            "Step-up still applies, #574: apps/api/test/auth/mobile-step-up.test.ts 'a grant works "
            "only for the pairing that asked for it'; 'a grant expires 5 minutes after the browser "
            "step-up: 299 s passes, 301 s does not'; 'a web user other than the ticket owner gets no "
            "code, and the ticket is spent'",
        ],
    },
}
