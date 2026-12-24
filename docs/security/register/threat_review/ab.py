"""G8 re-review: abuse cases AB-01..AB-16 (threats.py ABUSE), checked against main on 2026-12-23."""

ON = "2026-12-23"
BY = "O3 (signed by the watchdog on the PR)"


def row(residual, evidence, owner=None, due=None):
    out = {"reviewedOn": ON, "reviewer": BY, "residual": residual, "evidence": evidence}
    if owner:
        out["owner"] = owner
    if due:
        out["dueOn"] = due
    return out


REVIEW = {
    "AB-01": row("Low", [
        "#138 apps/api/src/queue/queue.int.test.ts 'S1: the per-user hard ceiling holds across "
        "profiles, concurrently', 'S2: same company once per 7 days, and a per-board daily limit'; "
        "packages/core/src/queue/queue.test.ts 'lets a plan only lower the ceilings', 'holds jobs "
        "below the threshold, never below the floor of 50'",
        "#124 Auto off by default and gated (lane.test.ts); #148 plan entitlements server-side.",
    ]),
    "AB-02": row("Low", [
        "#55 agents.int.test.ts 'nothing executes without approval', 'one message per recipient per "
        "30 days', 'the weekly cap counts approvals per agent type'; approval.test.ts 'no bulk "
        "approve'; kill switches (runner.test.ts)",
        "CAN-SPAM content: packages/agents/src/outreach/__tests__/outreach.test.ts 'puts the "
        "sign-off, identity line and opt-out line in every draft'; global suppression "
        "(outreach.int.test.ts 'the public opt-out suppresses the address for every user').",
    ]),
    "AB-03": row("Low", [
        "Feed and queue read only the caller's matches under RLS (authz-matrix.test.ts, "
        "queue.int.test.ts); paging caps (paging.test.ts); per-user rate limits "
        "(behaviour.test.ts 'rate limit keys by user'); the data export holds only the user's rows "
        "(apps/workers/src/privacy/export.int.test.ts); no public API keys exist.",
        "WAF: IP reputation, common and known-bad-input managed rules plus a per-IP rate rule "
        "(infra/src/constructs/edge.ts). No Bot Control rule set is enabled.",
    ]),
    "AB-04": row("Low", [
        "#47 SSRF-safe fetcher (ssrf.test.ts) and per-host limits shared by every worker (#298 "
        "host-budget.int.test.ts), never per user; robots.txt honoured (registry.test.ts).",
        "No surface for user-added boards today: no route lets a user add a company board; boards "
        "come from the registry seed and validated ATS slugs (registry.test.ts 'rejects unknown ATS "
        "kinds, bad slugs').",
    ]),
    "AB-05": row("Low", [
        "#83/#88 provenance validator and compose checks (provenance.test.ts 'rejects a planted "
        "fabricated bullet', answers.test.ts 'a planted instruction in the question cannot make an "
        "invented claim pass'); facts are rendered as delimited data (untrusted.test.ts); "
        "tailor-resume golden set 'keeps an instruction-shaped fact out of the model input'.",
    ]),
    # Medium: a shared mailbox is detected (CO-24) and the account flagged (CO-27); caps are still per account.
    "AB-06": row("Medium", [
        "#169 apps/api/src/billing/billing.int.test.ts 'S1: one active subscription per card "
        "fingerprint, across users'; sync.int.test.ts 'a card that already pays for another account "
        "is blocked, cancelled and refunded once'; #78 gmail.int.test.ts 'one mailbox per account, "
        "one account per mailbox (S3, AB-06)'",
        "profiles.int.test.ts 'contact email override must be a plus-address of the account email "
        "(S2)'; identity from WorkOS verified email; the auth rate class fails closed (#251).",
        "CO-24 apps/api/src/abuse/email-reuse.int.test.ts 'raises one signal at the account that "
        "arrives second, and not again on later sign-ins' and 'puts no address, canonical form or "
        "hash in any log line or audit row'; packages/db email-fingerprints.int.test.ts 'refuses to "
        "answer for a user other than the caller'.",
        "CO-27 packages/db/src/account-flags.int.test.ts 'a flagged account does not count as "
        "established for posting reports' and 'a flagged account does not count toward the k>=5 "
        "promotion'; 'no app, worker or analytics role can read or write a flag, and none can ask "
        "whether one is set'; profiles.int.test.ts 'answers a flagged account exactly as an unflagged "
        "one'. A flag only lowers abuse-sensitive weight; support clears it with a grant and a ticket.",
        "Not built: a cap shared across accounts that hold one mailbox (free-tier caps stay per account).",
    ], owner="S2", due="public-beta"),
    "AB-07": row("Low", [
        "profiles.int.test.ts 'profile schemas expose no legal name, phone or address (S2)' "
        "(identity comes from the account); resume import checks the name against the account "
        "(apps/workers/src/resume/workflow.ts checkResumeName; the web view flags 'mismatch').",
    ]),
    "AB-08": row("Low", [
        "#105/#249 challenge detectors abort to needs-you (greenhouse.e2e 'challenge-email-code', "
        "apps/runner auto.e2e 'a challenge after the click is reported as a challenge, never typed "
        "into'); Semgrep banned-packages bans solver and stealth packages; Semgrep "
        "extension-no-submit.",
    ]),
    "AB-09": row("Low", [
        "#120 apps/extension/src/manifest.test.ts 'has no AB-09 host (LinkedIn, Indeed, Glassdoor) "
        "anywhere', 'host permissions equal the adapter hosts plus the API and files origins'; "
        "LinkedIn, Indeed and Glassdoor URLs are only saved, never fetched (resolver.ts).",
    ]),
    "AB-10": row("Low", [
        "Schema-only outputs with a maxTokens ceiling (routes.test.ts), per-user and per-route "
        "budgets that fail closed (gateway.test.ts, budget-holds.test.ts), validators on every "
        "generated route, rate limits (practice.int.test.ts 'limits answers to 30 a day').",
    ]),
    "AB-11": row("Low", [
        "#97 site.test.ts 'escapes hostile text and never emits script', 'drops blocked links, "
        "reports them', 'puts ... a report-abuse link on the page'; docs/runbooks/site-takedown.md. "
        "Sites are not live (no publish route, no sites domain).",
    ]),
    "AB-12": row("Low", [
        "#61 packages/inbox/src/classifier/classifier.test.ts 'DMARC pass for the From domain from "
        "the trusted authserv', 'never archives protected categories or unauthenticated mail'; "
        "classifier.eval.test.ts interview mail never rejection or auto-ack, 'lookalike ATS domains "
        "are flagged and never trusted'; no email-triggered action exists.",
    ]),
    "AB-13": row("Medium", [
        "#76 support.int.test.ts 'the support role holds no table privilege', 'no identity field "
        "ever appears in any scope output'; support views shown to the user (support.int.test.ts "
        "'activity shows support views'); #171 break-glass with a second admin's fresh key "
        "assertion (breakglass.int.test.ts); #222 org SCP blocks other database access.",
        "Open for cole: apply the SCP from the org management account and enrol staff keys.",
    ], owner="cole", due="public-beta"),
    "AB-14": row("Low", [
        "Contacts only for strong jobs: outreach.test.ts 'computes strength without the warm path: "
        "a borderline job stays out', plan.test.ts 'stops at five drafts', 'uses no prospects when "
        "nothing is strong enough'; actions.int.test.ts 'the pending view masks the email; approved "
        "then execute gives the mailto link'",
        "No contact export beyond the user's own data export; suppression honoured "
        "(outreach.int.test.ts).",
    ]),
    "AB-15": row("Medium", [
        "Step-up for export, S3 views and Auto: packages/contracts/src/routes/privacy.ts stepUp; "
        "answers.int.test.ts 'needs step-up to view an S3 answer'; profiles.int.test.ts 'PATCH "
        "autonomy=auto needs step-up'; export.int.test.ts 'opens the sealed archive into a "
        "short-lived download and audits it'",
        "Deviations: the export is downloaded in the app after step-up, not emailed; the "
        "new-device notification is not built (CO-21, also TM-AUT-01).",
    ], owner="cole", due="public-beta"),
    "AB-16": row("Low", [
        "#45 packages/intents/src/__tests__/review.test.ts 'promotes a standard intent at k distinct "
        "established accounts, not below', 'never auto-promotes a risky intent'; catalog.int.test.ts; "
        "per-user answers never change global mappings (packages/intents/src/review.ts).",
        "k is pinned: review.test.ts asserts PROMOTION_K is 5 before testing the k-1 refusal.",
    ]),
    # T-728 email outcomes (2026-12-24): added with the linker, condition 1 of the design approval.
    "AB-17": {"reviewedOn": "2026-12-24", "reviewer": "O2 (signed by the watchdog on the PR)",
              "residual": "Low", "evidence": [
        "packages/inbox/src/outcomes/match.test.ts 'refuses lookalike sender domains', "
        "'refuses unauthenticated mail from a real ATS domain', 'treats another company in the "
        "display name, with the target in the subject, as no match', 'changes nothing with two "
        "submitted applications at one company'.",
        "packages/db/src/email-outcomes.int.test.ts 'undo restores the state the email moved from, "
        "and its ghost reminder'; the notice with undo is part 2 of the design.",
    ]},
}
