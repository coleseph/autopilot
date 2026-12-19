# Launch gate (T-510)

Generated from `register/launch_gate.py` by `tools/launch_gate.py`; edit the register, not this file. Design: docs/design/T-510.md. A red gate keeps public sign-up invite-only; it never blocks deploys.

**Decision as of 2026-12-19: NO-GO**

| Gate | Condition | State | Open |
|---|---|---|---|
| G1 | ASVS L1 + L2 verified | blocking | 2 |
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
| G12 | Review carry-overs closed | blocking | 11 |

## Open items

### G1 ASVS L1 + L2 verified

- 108/218 mapped requirements evidenced; 35 N/A
- 110 requirement(s) without evidence
- still open by owning item: T-002 2, T-003 1, T-005 2, T-006 18, T-007 1, T-008 1, T-101 2, T-103 56, T-104 1, T-105 2, T-106 3, T-107 2, T-108 18, T-109 1, T-110 4, T-111 4, T-112 2, T-204 2, T-205 1, T-301 3, T-311 4, T-402 1, T-408 1, T-409 1, T-412 1, T-501 2, T-504 6, T-508 2, T-509 1, T-512 3, T-601 1, T-602 4, T-603 1, T-605 3, T-606 1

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

- 89 threat(s) or abuse case(s) not re-reviewed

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

- CO-2: T-508: billing sync idempotency key covers only the pending window.
- CO-3: WorkOS tested on a real staging tenant (docs/runbooks/auth-staging.md).
- CO-4: Branch protection applied per docs/runbooks/branch-protection.md (ci-ok and CodeQL required).
- CO-5: T-308: 500k-job recall benchmark run on a larger box.
- CO-6: ATS fixture selectors verified read-only against real public pages.
- CO-8: Global kill switches the incident runbook marks as gaps: minimum extension version, bulk session and pairing revoke, global Auto off, agents and outreach pause.
- CO-10: When the ECS services exist, the G11 check also asserts the privacy service uses PrivacyWorkersTaskRole with WORKER_ROLE=privacy and the general service sets WORKER_ROLE=general.
- CO-12: T-411: after an undo and re-submit the voided first snapshot is kept; void it on undo and record the new one.
- CO-13: Deploy composition: scheduled privacy jobs (deletion engine, retention purge) run only in the privacy worker role, with a boot assertion like handlersForRole for job names.
- CO-14: T-602 voice: the audio sweeper (practice.audio_sweep) and its retention policy are live before the voice_practice flag can evaluate on.
- CO-15: T-512: prod break-glass stays disabled (no broker deployed, no ConsoleRole attached to the admin service) until the review job is scheduled. Built: the review function, the reviewedAt mark and the review loop. Left: the scheduled task with its CloudWatch Logs port, the heartbeat alarm, bastion/SSM and the SCP.
