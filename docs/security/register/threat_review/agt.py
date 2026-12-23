"""G8 re-review: agent threats (threats.py "Agents"), checked against main on 2026-12-23."""

ON = "2026-12-23"
BY = "O3 (signed by the watchdog on the PR)"

REVIEW = {
    "TM-AGT-01": {
        "reviewedOn": ON, "reviewer": BY, "residual": "Low",
        "evidence": [
            "#55 packages/agents/src/agents.int.test.ts 'nothing executes without approval, through "
            "the service or by direct SQL', 'worker code cannot approve, even acting for the same "
            "user', 'first approval in a session needs fresh MFA', 'the weekly cap counts approvals "
            "per agent type'; approval.test.ts 'the request takes exactly one action id (no bulk "
            "approve)'",
            "Kill switches (CO-8): runner.test.ts 'refuses to start a killed agent type', 'a kill "
            "halts a run in flight before its next step', 'agents.kill.all kills every type'. "
            "Agents only draft; no send scope is requested (Gmail asks for gmail.modify only).",
        ],
    },
    "TM-AGT-02": {
        "reviewedOn": ON, "reviewer": BY, "residual": "Low",
        "evidence": [
            "#122 packages/db/src/contacts.int.test.ts 'isolates contacts per user (RLS)', "
            "'suppression: the app and worker roles can ask and record, and neither can read the "
            "table'; apps/api/src/outreach/outreach.int.test.ts 'the public opt-out suppresses the "
            "address for every user', 'mark-suppressed works only on the caller’s own contact'",
            "No bulk export route for contacts; apps/workers/src/agents/outreach.int.test.ts 'never "
            "drafts to an address that opted out'; egress.har.test.ts 'stops at the per-run request "
            "cap across companies, robots.txt included'",
        ],
    },
}
