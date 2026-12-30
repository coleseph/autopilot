# Launch gate (T-510)

Generated from `register/launch_gate.py` by `tools/launch_gate.py`; edit the register, not this file. Design: docs/design/T-510.md. A red gate keeps public sign-up invite-only; it never blocks deploys.

**Decision as of 2026-12-30: NO-GO**

| Gate | Condition | State | Open |
|---|---|---|---|
| G1 | ASVS L1 + L2 verified | blocking | 3 |
| G2 | Provider assurance reports filed | blocking | 6 |
| G3 | External penetration test | blocking | 1 |
| G4 | Legal review by counsel | blocking | 3 |
| G5 | Subprocessor list published | pass | 0 |
| G6 | Incident response runbook and tabletop | blocking | 1 |
| G7 | Restore drill under RTO and RPO | blocking | 1 |
| G8 | Threat model and abuse cases re-reviewed | blocking | 2 |
| G9 | ATS and aggregator terms reviewed | blocking | 15 |
| G10 | Google CASA and restricted-scope approval | blocking | 2 |
| G11 | DEK unwrap isolated to a privacy worker role | pass | 0 |
| G12 | Review carry-overs closed | blocking | 9 |

## Open items

### G1 ASVS L1 + L2 verified

- 194/196 mapped requirements evidenced; 57 N/A
- 1 requirement(s) without evidence
- 1 requirement(s) whose evidence does not resolve: V10.5.4
- still open by owning item: T-103 2

### G2 Provider assurance reports filed

- AWS: report not filed
- WorkOS: report not filed
- Anthropic: report not filed
- Voyage: report not filed
- Stripe: report not filed
- Sentry: report not filed

### G3 External penetration test

- pen-test report not filed

### G4 Legal review by counsel

- privacy-policy: not reviewed by counsel
- terms-of-service: not reviewed by counsel
- state-privacy-notices: not reviewed by counsel

### G6 Incident response runbook and tabletop

- tabletop not run

### G7 Restore drill under RTO and RPO

- no restore drill recorded

### G8 Threat model and abuse cases re-reviewed

- Residuals: 0 High, 21 Medium, 72 Low. The 'each High has an owner and a date' condition holds trivially while there are no High rows; every Medium is held to the same rule. 27 rows owned only by mobile items are left to the mobile launch gate (T-943) while mobile pairing is off in every deployed environment. The carve-out ends, and G8 counts them, as soon as infra or a deploy workflow sets MOBILE_REDIRECT_URIS or the API's empty default changes.
- 12 threat(s) or abuse case(s) not re-reviewed
- TM-TLR-01: packages/evals/src/datasets/tailor-resume.test.ts has no test 'hold 20 golden cases over 5 personas'

### G9 ATS and aggregator terms reviewed

- aggregator:adzuna: no terms review
- aggregator:arbeitnow: no terms review
- aggregator:hn_whos_hiring: no terms review
- aggregator:the_muse: no terms review
- aggregator:usajobs: no terms review
- apply:ashby: no terms review
- apply:greenhouse: no terms review
- apply:lever: no terms review
- board:ashby: no terms review
- board:greenhouse: no terms review
- board:lever: no terms review
- board:recruitee: no terms review
- board:smartrecruiters: no terms review
- board:workable: no terms review
- crawler:career_pages: no terms review

### G10 Google CASA and restricted-scope approval

- casa/status.json: letterOfValidationOn not set
- casa/status.json: restrictedScopeApprovedOn not set

### G12 Review carry-overs closed

- CO-3: WorkOS tested on a real staging tenant (docs/runbooks/auth-staging.md).
- CO-4: Branch protection applied per docs/runbooks/branch-protection.md (ci-ok and CodeQL required). Applied by cole on 2026-12-25; read back from the GitHub API on 2026-12-30: ci-ok and the CodeQL job are required for everyone. Left for cole: also require the code-scanning result named CodeQL (app 57789), the check that fails on a new alert. Until then only the merge queue checks it.
- CO-5: T-308: 500k-job recall benchmark run on a larger box.
- CO-6: ATS fixture selectors verified read-only against real public pages.
- CO-15: T-512: prod break-glass stays disabled until the review job runs. Code side done: the review function, the hourly privacy.breakglass_review job wired in the privacy worker (createReviewWiring), the privacy task's BREAKGLASS_* settings and grants, the page and heartbeat alarms, the bastion port forward, the SCP document (infra/org), and the <env>BreakglassReview=live switch that alone lets the admin task invoke the broker (infra/test/breakglass-wiring.test.ts). Left for cole: attach the SCP in the AWS organization, deploy, see the review job run green, then set BreakglassReview=live.
- CO-16: TM-DSC-02: a scam-posting heuristic and a user report button for postings. Built: the user report (part 1), the automatic score that hides a flagged posting and queues it for review (part 2, app_posting_auto_flag). Built: support_clear_posting_flag, the support-only staff action (staff id, ticket, closed-list reason, audit row, advisory lock, 20 an hour per staff member) that is the only way to run app_posting_auto_clear. Left: the admin console screen that calls it, and per-title pay bands for the pay signal.
- CO-28: TM-INB-01 / CO-18 follow-up: give autopilot_gmail_login its own narrow group role instead of autopilot_worker (today the tokens are KMS-sealed and only GmailWorkers can open them).
- CO-29: T-805 contract step: the outbox read schema still treats `trace` as optional (for the 7-day retention of rows written before enqueueOutbox required it). One release after the carriers ship, plus 7 days, make the read schema require it, drop the write/read split, and add the NOT NULL checks on application_events and llm_calls (docs/design/T-805.md section 4). Watch `outbox.trace_missing`: it must read zero first. Where a W3C CHECK can be validated (llm_calls, which is not append-only), run a batched backfill that sets every legacy non-W3C trace_id (`wf:`, hyphenated uuid and other forms) to NULL, in small keyed batches that never hold the table, then VALIDATE. application_events and audit_events are append-only (an UPDATE is rejected by trigger, and that history is kept for ever), so their W3C CHECKs stay NOT VALID for good: Postgres still checks every new row, and `convalidated = false` is the expected end state, asserted by a test. Rewriting them would mean bypassing the append-only trigger. The date is the latest it may slip to.
- CO-30: T-965 retention: the register says employer_audit_events are kept 3 years and pending employer_invitations 7 days, but no purge enforces either yet (today expired invitations are only revoked on the organisation's next invitation write). Add both to the retention purge with tests, or change the register text to what is enforced.
