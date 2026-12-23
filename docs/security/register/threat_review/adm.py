"""G8 re-review: admin threats (threats.py "Admin"), checked against main on 2026-12-23."""

ON = "2026-12-23"
BY = "O3 (signed by the watchdog on the PR)"

REVIEW = {
    "TM-ADM-01": {
        # Stays Medium: a compromised admin with a valid key still sees what a live grant allows.
        "reviewedOn": ON, "reviewer": BY, "residual": "Medium", "owner": "cole", "dueOn": "public-beta",
        "evidence": [
            "#76 no standing access: packages/db/src/support.int.test.ts 'the support role holds no "
            "table privilege and cannot read any user table (AC 1)', 'commits the read together with "
            "one audit row naming the staff member and the grant', 'no identity field ever appears in "
            "any scope output', 'a grant limited to one scope refuses the others'",
            "User-granted, time-boxed, visible: apps/api/src/support/support.int.test.ts 'creating a "
            "grant needs step-up', 'rejects unknown scopes, a 7-day duration', 'activity shows "
            "support views with a short agent label, never an email, and only my own rows'",
            "#109/#171 hardware-key staff sign-in: apps/admin/src/app.int.test.ts 'enrols a key only "
            "with ... an allowlisted AAGUID and a real attestation', 'retires a key whose counter goes "
            "back', 'gives an SSO-only session no access'; break-glass needs a second admin's fresh "
            "key assertion. Open for cole: enrol the first staff keys and the SSO org.",
        ],
    },
}
