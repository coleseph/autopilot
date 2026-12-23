# Launch gate (T-510)

Generated from `register/launch_gate.py` by `tools/launch_gate.py`; edit the register, not this file. Design: docs/design/T-510.md. A red gate keeps public sign-up invite-only; it never blocks deploys.

**Decision as of 2026-12-19: NO-GO**

| Gate | Condition | State | Open |
|---|---|---|---|
| G1 | ASVS L1 + L2 verified | blocking | 3 |
| G2 | Provider assurance reports filed | blocking | 6 |
| G3 | External penetration test | blocking | 1 |
| G4 | Legal review by counsel | blocking | 3 |
| G5 | Subprocessor list published | pass | 0 |
| G6 | Incident response runbook and tabletop | blocking | 1 |
| G7 | Restore drill under RTO and RPO | blocking | 1 |
| G8 | Threat model and abuse cases re-reviewed | blocking | 1 |
| G9 | ATS and aggregator terms reviewed | blocking | 15 |
| G10 | Google CASA and restricted-scope approval | blocking | 2 |
| G11 | DEK unwrap isolated to a privacy worker role | pass | 0 |
| G12 | Review carry-overs closed | blocking | 15 |

## Open items

### G1 ASVS L1 + L2 verified

- 145/202 mapped requirements evidenced; 51 N/A
- 56 requirement(s) without evidence
- 1 requirement(s) whose evidence does not resolve: V10.5.4
- still open by owning item: T-002 2, T-003 1, T-005 2, T-006 18, T-007 1, T-008 1, T-101 2, T-103 3, T-104 1, T-105 2, T-106 3, T-107 2, T-108 17, T-109 1, T-110 4, T-111 4, T-112 2, T-204 2, T-205 1, T-301 3, T-311 4, T-402 1, T-408 1, T-409 1, T-412 1, T-501 2, T-504 5, T-508 2, T-509 1, T-512 2, T-601 1, T-602 4, T-603 1, T-605 3, T-606 1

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

- Residuals: 0 High, 22 Medium, 67 Low. The 'each High has an owner and a date' condition holds trivially while there are no High rows; every Medium is held to the same rule.
- TM-INB-01: infra/test/policy.test.ts has no test 'TM-INB-01: alarms on a Decrypt of the credentials key by any caller but the two worker roles'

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
- CO-4: Branch protection applied per docs/runbooks/branch-protection.md (ci-ok and CodeQL required).
- CO-5: T-308: 500k-job recall benchmark run on a larger box.
- CO-6: ATS fixture selectors verified read-only against real public pages.
- CO-8: Global kill switches the incident runbook marks as gaps: minimum extension version, bulk session and pairing revoke, global Auto off, agents and outreach pause. Agents pause and the auto.kill switch exist (ops:switch, PR 218); bulk session and pairing revoke floors exist (ops:revoke, PR 230); SubmitGate reads auto.kill (PRs 229, 246); left: minimum extension version (PR 223).
- CO-15: T-512: prod break-glass stays disabled until the review job runs. Code side done: the review function, the hourly privacy.breakglass_review job wired in the privacy worker (createReviewWiring), the privacy task's BREAKGLASS_* settings and grants, the page and heartbeat alarms, the bastion port forward, the SCP document (infra/org), and the <env>BreakglassReview=live switch that alone lets the admin task invoke the broker (infra/test/breakglass-wiring.test.ts). Left for cole: attach the SCP in the AWS organization, deploy, see the review job run green, then set BreakglassReview=live.
- CO-16: TM-DSC-02: a scam-posting heuristic and a user report button for postings.
- CO-17: TM-RUN-02: build and scan the runner image in images.yml, and pin runner egress per attempt to the target ATS host (SNI). The Auto lane stays off until both are done.
- CO-18: TM-INB-01: move Gmail token decrypt into a Gmail-only task role (the CredentialsKeyOtherCaller alarm from #438 is the compensating control until then).
- CO-19: TM-KEY-02: a test that the user_id in every KMS encryption context on the request path equals the authenticated subject.
- CO-20: TM-OBS-02: ship audit_events to the Object Lock store.
- CO-21: TM-AUT-01 / AB-15: notify the user of a sign-in from a new device.
- CO-22: TM-AUT-03: a session id on the autonomy audit event, so grant, use and revoke correlate per session.
- CO-23: TM-SUP-02: provenance attestations on the service images.
- CO-24: AB-06: detect plus-address and contact-email reuse across accounts.
