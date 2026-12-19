# Architecture decision records

One ADR per decision cole answered in [doc 03](../plan/03_DESIGN_DECISIONS.md), written in T-001. Build sessions read the ADRs their item cites before writing code (doc 10 §4). To change a decision, add a new ADR that supersedes the old one; never edit an accepted ADR's Decision section.

Format: [0000-template.md](0000-template.md). Every ADR has the headings Context, Options, Decision, Consequences and Unblocks, and a Status, Date, Deciders and Source line. `python3 docs/adr/lint_adrs.py` checks this and the table below (self-test: `python3 -m unittest discover -s docs/adr`); T-003 wires both into CI.

| ADR                                              | Title                                                                     | Source     | Status                                 | Unblocks                          |
| ------------------------------------------------ | ------------------------------------------------------------------------- | ---------- | -------------------------------------- | --------------------------------- |
| [0001](0001-aws-for-everything.md)               | AWS for everything, defined as code                                       | D-01       | Accepted                               | T-006, T-104, T-109, T-409        |
| [0002](0002-extension-first-applying.md)         | Extension-first applying; cloud Auto runner off by default                | D-02       | Accepted                               | T-405, T-408, T-409, T-310        |
| [0003](0003-three-job-lanes.md)                  | Three job lanes with a deterministic policy                               | D-03       | Accepted                               | T-310, T-311, T-409               |
| [0004](0004-gmail-oauth-from-day-one.md)         | Gmail: OAuth gmail.modify and CASA from day one                           | D-04       | Accepted (differs from recommendation) | T-504, T-513, T-501               |
| [0005](0005-plus-address-on-applications.md)     | Plus address on applications by default                                   | D-04b      | Accepted                               | T-202, T-206, T-504               |
| [0006](0006-auth-workos-authkit.md)              | Managed authentication with WorkOS AuthKit                                | D-05       | Accepted (provider picked in T-001)    | T-103                             |
| [0007](0007-dbos-durable-workflows.md)           | DBOS Transact for durable workflows, behind our own state machine         | D-06       | Accepted                               | T-107                             |
| [0008](0008-runtime-models-sonnet-opus-only.md)  | Runtime models: Sonnet 5.5 and Opus 5.5 only                              | D-08       | Accepted (differs from recommendation) | T-106                             |
| [0009](0009-voyage-embeddings.md)                | Voyage 4-lite embeddings in pgvector                                      | D-09       | Accepted                               | T-308                             |
| [0010](0010-discovery-sources.md)                | Discovery sources at launch                                               | D-10       | Accepted                               | T-305                             |
| [0011](0011-no-linkedin-indeed-automation.md)    | No LinkedIn, Indeed or Glassdoor automation                               | D-11       | Accepted                               | T-408, T-606                      |
| [0012](0012-profiles.md)                         | Profiles share one experience bank and override targeting                 | D-12       | Accepted                               | T-202                             |
| [0013](0013-self-id-must-be-chosen.md)           | Voluntary self-ID answers must be chosen at onboarding                    | D-13       | Accepted (differs from recommendation) | T-206                             |
| [0014](0014-launch-market-us-tech.md)            | Launch market: US tech and tech-adjacent roles                            | D-14       | Accepted                               | T-207, T-304                      |
| [0015](0015-agents-draft-only.md)                | Agents draft; every send needs per-message approval                       | D-15       | Accepted                               | T-607                             |
| [0016](0016-us-region-and-retention.md)          | US region only, with fixed retention rules                                | D-16       | Accepted                               | T-104, T-210, T-502               |
| [0017](0017-voice-interview-coach.md)            | Interview coach with voice practice from the start                        | D-19       | Accepted (differs from recommendation) | T-602                             |
| [0018](0018-pricing-after-cost-data.md)          | Set prices after real cost data                                           | D-20       | Accepted                               | T-508                             |
| [0019](0019-speech-to-text-amazon-transcribe.md) | Speech-to-text: Amazon Transcribe streaming behind an adapter             | D-21       | Accepted (picked in T-001)             | T-602                             |
| [0020](0020-engineering-defaults.md)             | Engineering defaults E-1 to E-8                                           | E-1..E-8   | Accepted                               | T-002, T-003, T-101, T-102, T-106 |
| [0021](0021-storage-and-repository.md)           | Cloud-first build; local copies only on the D: drive; private GitHub repo | D-17, D-18 | Accepted                               | T-004                             |
| [0022](0022-runner-merge-rule.md)                | Runner PRs auto-merge when checks pass                                    | D-22       | Accepted                               | T-003                             |
| [0023](0023-extension-pairing-web-auth-flow.md)  | Extension pairing through launchWebAuthFlow, tokens in session storage    | T-408      | Accepted (watchdog, T-408 design)      | T-408                             |
| [0024](0024-export-worker-unwraps-user-keys.md)  | The export worker may unwrap user DEKs (decrypt only)                     | T-210      | Superseded by ADR-0026                 | T-210                             |
| [0026](0026-privacy-worker-role.md)              | DEK unwrap moves to a privacy-only worker service                         | T-510      | Accepted (T-510 7a, watchdog review)   | T-510                             |
