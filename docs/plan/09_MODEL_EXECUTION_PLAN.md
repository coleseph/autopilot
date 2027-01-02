# 09 — Model execution plan (Opus 5.5 vs Sonnet 5.5)

Only two models build Autopilot: **Claude Opus 5.5** ($4 / $20 per million input/output tokens) and **Claude Sonnet 5.5** ($2 / $10). Opus costs twice as much per token, so it is used where its stronger reasoning prevents expensive or silent mistakes, and Sonnet does everything that is well specified. Prices from the Claude API model table (cached 2026-11-03). Since 2026-12-30 a few threads named in doc 20 do Opus work on Claude Fable 5.2 ($8 / $40) and fall back to Opus; the model of each item below stays as it is.

## 1. Assignment principle

Same rule as BF Xcape: assign by **ambiguity, blast radius and correctness risk, never by file count**.

- **Opus 5.5** owns cross-cutting architecture, the data model and RLS, encryption and keys, the LLM gateway, the state machine and durable workflows, the lane policy, the provenance validator, the ATS adapter framework, unattended submission, the email classifier's safety envelope, the Gmail restricted-scope integration, agent guardrails and the launch gate. A mistake in any of these is either silent (a missed RLS policy returns zero rows, not an error) or wide (every application, every user).
- **Opus 5.5 design → Sonnet 5.5 implementation** is used when a contract needs one coherent design pass before mechanical implementation. Opus's deliverable is a short design artifact in `docs/design/T-xxx.md` (types, interfaces, edge cases, acceptance tests as pending test names). Sonnet starts only when that artifact exists and implements against it without re-litigating it.
- **Sonnet 5.5** owns UI screens, CRUD endpoints, connectors against an established framework, fixtures, seeds and content, renderers, and test expansion.

## 2. Counts

- Pure Opus 5.5: **67** items
- Opus 5.5 design → Sonnet 5.5 implementation: **67** items
- Pure Sonnet 5.5: **136** items
- Sonnet work that gets an Opus 5.5 review before merge: **136** items
- Sonnet writes the code for **203 of 270** items; Opus designs or owns **134**.

## 3. Standing Opus review rule

Any Sonnet change touching these invariant carriers gets an Opus 5.5 review of the diff before merge, whatever the item's size: `packages/db` (schema, RLS, migrations, tx), `packages/crypto`, `packages/llm-gateway`, `packages/core/state-machine`, `packages/core/policy`, `packages/core/provenance`, `packages/ats-core`, `apps/extension/src/background`, `infra`. Reviews read only the diff and the item block, so they are cheap.

## 4. Token optimization rules

1. **Effort levels.** Opus design sessions run at `high`; pure-Opus build items at `high` (raise to `xhigh` only for T-101, T-107, T-405 if a first pass misses acceptance). Sonnet implementation runs at `medium`, `high` for L/XL items. Reviews run at `medium`.
2. **Narrow context.** A session reads CLAUDE.md, its own item block, the ADRs and design artifact it cites, and the files it touches. It does not read the whole plan package or unrelated packages. Item blocks are written to be self-sufficient for that reason.
3. **Contracts first.** `packages/contracts` and the design artifacts give typed interfaces so a Sonnet session never needs to explore other packages to learn a shape.
4. **Deterministic before generative.** Generators, lexicons, policy and planners are pure code; tests run in LLM replay mode, so CI and sessions spend no model tokens on the product's own AI routes.
5. **Targeted test runs.** Sessions run the tests for the package they changed and the failing tests while fixing; the full suite runs in CI.
6. **One item per session.** Small sessions keep context short; a session that finishes early may take another START_NOW item in the same collision group.
7. **Escalate, don't thrash.** If a Sonnet session fails the same acceptance check twice, it stops and files a note for an Opus session instead of looping.

## 5. Session estimate

Rough count, assuming S/M = 1 session, L = 2, XL = 3, and one short Opus design session per design→impl item: **about 167 Opus 5.5 sessions, 257 Sonnet 5.5 sessions, and 136 short Opus 5.5 reviews.** [Estimate]

## 6. Per-item assignment


### W0 — Foundations and guardrails

| ID | Title | Model | Size | Priority | Why |
|---|---|---|---|---|---|
| T-001 | Lock decisions into ADRs | Opus 5.5 | M | CRITICAL | Cross-cutting architecture choices with wide blast radius; one coherent reasoning pass. |
| T-002 | Monorepo scaffold and repo rules | Sonnet 5.5 | M | CRITICAL | Well-specified scaffolding with known tools; low ambiguity. |
| T-003 | CI pipeline and security gates | Opus 5.5 design → Sonnet 5.5 impl (Opus review) | M | CRITICAL | Opus designs the gate set and custom rules (security-sensitive); Sonnet writes the workflow YAML. |
| T-004 | Cloud session environment and setup script | Sonnet 5.5 | S | HIGH | Bounded tooling work. |
| T-005 | Threat model and security requirements baseline | Opus 5.5 | M | CRITICAL | Security architecture; errors here are silent and wide. |
| T-006 | Infrastructure as code skeleton | Opus 5.5 | L | HIGH | Cloud security posture and IAM; blast radius is every environment. |
| T-007 | Fake ATS fixture sites | Sonnet 5.5 | M | CRITICAL | Bounded, well-specified test infrastructure. |
| T-008 | Real-employer submission guard | Opus 5.5 | S | CRITICAL | A miss is a real-world harm (a fake application to a real employer); Opus. |

### W1 — Platform primitives

| ID | Title | Model | Size | Priority | Why |
|---|---|---|---|---|---|
| T-101 | Core data model, migrations and RLS policies | Opus 5.5 | L | CRITICAL | Schema and isolation are the invariant carriers for everything else. |
| T-102 | Request-scoped tenant isolation harness and drift test | Opus 5.5 | M | CRITICAL | A missed scope is a silent cross-user leak. |
| T-103 | Authentication, sessions and step-up MFA | Opus 5.5 design → Sonnet 5.5 impl (Opus review) | L | CRITICAL | Opus designs the session and step-up model; Sonnet wires the provider SDK and screens. |
| T-104 | Field-level encryption and key management | Opus 5.5 | M | CRITICAL | Cryptography and key handling; correctness is silent. |
| T-105 | Audit log, tracing and redacting logger | Opus 5.5 design → Sonnet 5.5 impl (Opus review) | M | HIGH | Opus sets the event and redaction model; Sonnet implements. |
| T-106 | LLM gateway | Opus 5.5 | L | CRITICAL | Cost, safety and testability chokepoint for every AI feature. |
| T-107 | Application state machine and durable workflows | Opus 5.5 | L | CRITICAL | Durable engine and invariant carrier. |
| T-108 | API service skeleton and typed client | Opus 5.5 design → Sonnet 5.5 impl (Opus review) | M | HIGH | Opus defines the route/authz contract; Sonnet builds it. |
| T-109 | File storage service with malware scanning | Sonnet 5.5 (Opus review) | M | HIGH | Bounded service; Opus review because it touches crypto/storage boundaries. |
| T-110 | Web app shell and design system | Sonnet 5.5 | M | HIGH | Isolated UI work. |
| T-111 | Typed config and feature flags | Sonnet 5.5 | S | MEDIUM | Bounded utility. |
| T-112 | Observability wiring, dashboards and alerts | Sonnet 5.5 | S | MEDIUM | Configuration work. |
| T-113 | LLM evaluation harness | Opus 5.5 design → Sonnet 5.5 impl | M | HIGH | Opus designs graders and thresholds; Sonnet implements runner. |

### W2 — Profile, onboarding and answers

| ID | Title | Model | Size | Priority | Why |
|---|---|---|---|---|---|
| T-201 | Pre-seeded title catalog | Sonnet 5.5 | M | HIGH | Data import and search; bounded. |
| T-202 | Profiles (personas) with inheritance | Opus 5.5 design → Sonnet 5.5 impl (Opus review) | M | HIGH | Inheritance rules are a design call; implementation is CRUD. |
| T-203 | Resume ingestion into experience facts | Opus 5.5 design → Sonnet 5.5 impl (Opus review) | L | CRITICAL | Opus designs the fact schema and provenance; Sonnet builds the pipeline. |
| T-204 | Targets and preferences | Sonnet 5.5 | M | HIGH | Well-specified CRUD. |
| T-205 | Question Intent Library | Opus 5.5 | L | CRITICAL | The heart of answer reuse; a wrong match puts a false answer on a real application. |
| T-206 | Universal answer bank (standard questions) | Sonnet 5.5 (Opus review) | M | HIGH | UI + CRUD; Opus review for encrypted fields. |
| T-207 | Title-family question packs | Sonnet 5.5 | M | HIGH | Content plus mapping, bounded. |
| T-208 | Onboarding flow | Sonnet 5.5 | L | HIGH | UI composition of finished services. |
| T-209 | Voice profile and banned phrases | Sonnet 5.5 | S | MEDIUM | Small bounded feature. |
| T-210 | Data export and account deletion | Opus 5.5 design → Sonnet 5.5 impl (Opus review) | M | HIGH | Opus designs completeness and shredding; Sonnet implements. |

### W3 — Discovery and matching

| ID | Title | Model | Size | Priority | Why |
|---|---|---|---|---|---|
| T-301 | Source connector framework and URL resolver | Opus 5.5 | M | CRITICAL | Network-facing, legal-terms-carrying framework. |
| T-302 | Greenhouse, Lever and Ashby board connectors | Sonnet 5.5 | M | CRITICAL | Bounded against a framework. |
| T-303 | SmartRecruiters, Recruitee and Workable connectors | Sonnet 5.5 | M | MEDIUM | Bounded. |
| T-304 | Company registry, seeding and board health | Sonnet 5.5 | M | HIGH | Bounded data work. |
| T-305 | Aggregator connectors (licence-gated) | Sonnet 5.5 | M | MEDIUM | Bounded. |
| T-306 | Job normalization and enrichment | Opus 5.5 design → Sonnet 5.5 impl (Opus review) | L | CRITICAL | Opus designs schemas and evals; Sonnet implements. |
| T-307 | Dedupe, freshness and ghost-job heuristics | Sonnet 5.5 | M | HIGH | Bounded algorithms. |
| T-308 | Embeddings and vector index | Sonnet 5.5 | S | HIGH | Bounded. |
| T-309 | Fit scoring and application strength | Opus 5.5 | L | CRITICAL | Core product judgment with explainability; Opus. |
| T-310 | Lane policy engine (Auto / One-tap / Manual) | Opus 5.5 | M | CRITICAL | Decides what is submitted without a human; Opus. |
| T-311 | Ranked queue and caps | Sonnet 5.5 (Opus review) | M | HIGH | Bounded; review because it gates submissions. |
| T-312 | Jobs feed UI with lanes | Sonnet 5.5 | M | HIGH | UI. |

### W4 — Tailoring and applying

| ID | Title | Model | Size | Priority | Why |
|---|---|---|---|---|---|
| T-401 | Tailoring pipeline with provenance validator | Opus 5.5 | L | CRITICAL | The honesty guarantee; Opus. |
| T-402 | Resume renderer (PDF and DOCX) | Sonnet 5.5 | M | HIGH | Bounded. |
| T-403 | Cover letters | Sonnet 5.5 (Opus review) | M | MEDIUM | Bounded on top of T-401; review for provenance use. |
| T-404 | Form answer resolution and free-text answers | Opus 5.5 design → Sonnet 5.5 impl (Opus review) | M | CRITICAL | Opus defines resolution rules; Sonnet implements. |
| T-405 | ATS adapter framework and Greenhouse adapter | Opus 5.5 | XL | CRITICAL | Framework every adapter and runtime depends on; safety-critical. |
| T-406 | Lever adapter | Sonnet 5.5 (Opus review) | M | HIGH | Pattern established by T-405. |
| T-407 | Ashby adapter | Sonnet 5.5 (Opus review) | M | HIGH | Pattern established by T-405. |
| T-408 | Browser extension (fill, review, user submits, save job) | Opus 5.5 design → Sonnet 5.5 impl (Opus review) | L | CRITICAL | Opus designs the trust model; Sonnet builds. |
| T-409 | Auto lane cloud runner (off by default) | Opus 5.5 | L | HIGH | Unattended submission on a user's behalf; Opus. |
| T-410 | Needs-you queue | Sonnet 5.5 | M | HIGH | UI + CRUD. |
| T-411 | Application snapshots and artifact history | Sonnet 5.5 (Opus review) | M | HIGH | Bounded; review because it touches artifacts and events. |
| T-412 | Review and approve screen | Sonnet 5.5 | M | HIGH | UI. |

### W5 — Inbox, tracking, insights, billing and launch gate

| ID | Title | Model | Size | Priority | Why |
|---|---|---|---|---|---|
| T-501 | Plus-address and Gmail filter generator (fallback for users who decline Gmail access) | Sonnet 5.5 | M | MEDIUM | Pure, well-specified. |
| T-502 | Email classifier and evaluation set | Opus 5.5 | L | CRITICAL | Costly error class (burying an interview); Opus. |
| T-503 | User-owned Apps Script triage (deferred; only if OAuth approval stalls) | Opus 5.5 design → Sonnet 5.5 impl (Opus review) | L | LOW | Opus designs consent and data flow; Sonnet implements. |
| T-504 | Gmail OAuth (gmail.modify) integration from day one | Opus 5.5 | L | CRITICAL | Restricted-scope data handling under an external audit; Opus. |
| T-513 | Google OAuth verification and CASA assessment | Opus 5.5 | M | CRITICAL | External security audit and policy commitments; Opus. |
| T-505 | Applications pipeline dashboard | Sonnet 5.5 | M | HIGH | UI. |
| T-506 | Interview action queue | Sonnet 5.5 | M | HIGH | Bounded. |
| T-507 | Outcome analytics and strategy recommendations | Opus 5.5 design → Sonnet 5.5 impl | L | HIGH | Opus designs the statistics and rule set; Sonnet builds. |
| T-508 | Billing, plans and usage metering | Opus 5.5 design → Sonnet 5.5 impl (Opus review) | M | HIGH | Money and entitlements; Opus design. |
| T-509 | Notifications | Sonnet 5.5 | M | MEDIUM | Bounded. |
| T-510 | Launch security and compliance gate | Opus 5.5 | M | CRITICAL | Go/no-go judgment; Opus. |
| T-511 | Today (home) action dashboard | Sonnet 5.5 | M | MEDIUM | UI. |
| T-512 | Support console with consented, audited access | Opus 5.5 design → Sonnet 5.5 impl (Opus review) | M | MEDIUM | Insider-access control; Opus design. |

### W6 — Interview coach and agents

| ID | Title | Model | Size | Priority | Why |
|---|---|---|---|---|---|
| T-601 | Interview prep pack | Opus 5.5 design → Sonnet 5.5 impl | L | HIGH | Opus designs the pack and story mapping; Sonnet builds. |
| T-602 | Voice practice mode with STAR feedback | Opus 5.5 design → Sonnet 5.5 impl (Opus review) | L | HIGH | Opus designs the audio data flow, retention and rubric; Sonnet builds capture and UI. |
| T-607 | Agent runner and guardrails | Opus 5.5 | M | CRITICAL | Autonomous actions on a user's behalf; Opus. |
| T-603 | Follow-up agent | Sonnet 5.5 | M | MEDIUM | Bounded on the runner. |
| T-604 | Outreach agent for top prospects | Opus 5.5 design → Sonnet 5.5 impl (Opus review) | M | MEDIUM | Opus designs sourcing and anti-spam rules; Sonnet builds. |
| T-605 | Portfolio / personal site generator | Sonnet 5.5 | M | LOW | Bounded. |
| T-606 | Content agent (LinkedIn and blog drafts) | Sonnet 5.5 | M | LOW | Bounded. |

### W7 — Audit 1 remediation: make it run, then make it scale

| ID | Title | Model | Size | Priority | Why |
|---|---|---|---|---|---|
| T-701 | Composition roots: runnable API, worker and admin processes | Opus 5.5 | L | CRITICAL | Cross-cutting wiring of every security-relevant dependency (keys, roles, scopes); a wrong default is silent. |
| T-702 | Deployable services: images, ECS services, migrations task and deploy pipeline | Opus 5.5 design → Sonnet 5.5 impl (Opus review) | L | CRITICAL | Opus designs service topology, IAM attachment and the migrate-then-deploy order; Sonnet writes Dockerfiles, CDK and workflow YAML. |
| T-703 | Scheduler for cross-user jobs, with leases and heartbeats | Opus 5.5 | M | CRITICAL | Concurrency and exactly-once-per-period semantics across tasks; touches worker roles and the db invariant carrier. |
| T-704 | Draft workflow: consume workflow.draft through to ready for review | Opus 5.5 | L | CRITICAL | Durable orchestration over the state machine and provenance validator; the core product path. |
| T-705 | Match refresh triggers and fan-out | Opus 5.5 design → Sonnet 5.5 impl (Opus review) | M | CRITICAL | Opus designs the fan-out bound and bucket keys (cost and load blast radius); Sonnet wires the call sites. |
| T-706 | Close postings that leave a board | Sonnet 5.5 (Opus review) | M | HIGH | Bounded and specified here; Opus review because it writes packages/db and can mass-close on a bad rule. |
| T-707 | Applications list and detail API, and wire the pipeline screens to it | Sonnet 5.5 | M | CRITICAL | Bounded CRUD on an established route framework. |
| T-708 | Review actions: edit, approve cover template, approve and skip | Opus 5.5 design → Sonnet 5.5 impl (Opus review) | M | CRITICAL | Opus designs the edit-revalidation and approve hand-off contract (provenance and state machine carriers); Sonnet builds routes and wiring. |
| T-709 | Shared store for auth state and rate limits | Opus 5.5 | M | CRITICAL | Authentication state and abuse controls; atomicity and fail-closed behaviour are easy to get subtly wrong. |
| T-710 | Process hardening: crash handlers, floating promises and trace ids | Sonnet 5.5 (Opus review) | S | HIGH | Small, specified bug fixes; Opus review because it edits apps/api/src/auth. |
| T-711 | Outbox dispatcher: visible failures, concurrency and no idle audit writes | Opus 5.5 | M | HIGH | Delivery semantics and the audited system-scope harness (db tx carrier). |
| T-712 | LLM gateway: atomic budgets, shared spend and cache, typed retries | Opus 5.5 | M | HIGH | The gateway is an invariant carrier; spend correctness under concurrency. |
| T-713 | Enrichment cost and throughput | Opus 5.5 design → Sonnet 5.5 impl (Opus review) | M | HIGH | Opus designs the demand rule and eval gate (cost and recall trade-off); Sonnet implements. |
| T-714 | Discovery at scale: shared politeness, adaptive cadence and batched writes | Opus 5.5 design → Sonnet 5.5 impl (Opus review) | L | HIGH | Opus sets the cadence and politeness contract (legal and reputational blast radius); Sonnet implements batching. |
| T-715 | Database hot paths: indexes, round trips and a seeded benchmark | Sonnet 5.5 (Opus review) | M | MEDIUM | Specified query work; Opus review because it edits packages/db and tx. |
| T-716 | File scanning off the request path | Opus 5.5 design → Sonnet 5.5 impl (Opus review) | M | MEDIUM | Opus designs the quarantine state machine and worker permissions; Sonnet builds. |
| T-717 | Notification delivery: senders, preferences and push subscription | Opus 5.5 design → Sonnet 5.5 impl (Opus review) | M | HIGH | Opus designs suppression, unsubscribe and key handling; Sonnet builds senders, routes and the screen. |
| T-718 | Operational metrics, dashboards, alarms and SLOs | Opus 5.5 design → Sonnet 5.5 impl (Opus review) | M | HIGH | Opus picks the SLOs and alarm thresholds; Sonnet instruments. |
| T-719 | Design system v2 and layout shell | Opus 5.5 design → Sonnet 5.5 impl | M | HIGH | Opus makes one coherent design pass; Sonnet implements components. |
| T-720 | Apply the design system to existing screens | Sonnet 5.5 | M | HIGH | Bounded UI work against a written design. |
| T-721 | Profiles, preferences and experience screens | Sonnet 5.5 | L | HIGH | Bounded screens over existing typed routes. |
| T-722 | Answers, self-ID and voice screens | Sonnet 5.5 | M | HIGH | Bounded; S3 display rules are already specified by T-206. |
| T-723 | Settings: security, billing, data and inbox screens | Sonnet 5.5 | L | HIGH | Bounded screens over existing typed routes. |
| T-724 | Agents and Insights screens | Sonnet 5.5 | M | MEDIUM | Bounded screens and one read route. |
| T-725 | Web data loading: parallel fetches, streaming and one API helper | Sonnet 5.5 | M | MEDIUM | Mechanical refactor with a measurable target. |
| T-726 | Extension: embedded application forms and pairing that survives a restart | Opus 5.5 design → Sonnet 5.5 impl (Opus review) | M | MEDIUM | Opus designs the frame trust rules and token storage trade-off (extension background is an invariant carrier); Sonnet builds. |
| T-727 | Schema and repo tooling debt | Sonnet 5.5 (Opus review) | M | MEDIUM | Bounded cleanups; Opus review for the packages/db part. |
| T-728 | Full-stack system test of the core journey | Opus 5.5 | L | CRITICAL | Crosses every boundary and exercises the real-employer guard; needs judgement about what to assert. |
| T-729 | Load and capacity baseline | Sonnet 5.5 | M | MEDIUM | Scripted measurement with a clear output. |
| T-730 | Phone viewport e2e for the core screens | Sonnet 5.5 | S | HIGH | Mechanical test setup against an existing design; Sonnet. |
| T-731 | Installable web app and service-worker CSP for push | Sonnet 5.5 (Opus review) | S | HIGH | Small, specified change; Sonnet builds, Opus reviews because the CSP is a security control. |
| T-732 | Phone-to-desktop handoff for applying | Opus 5.5 design → Sonnet 5.5 impl (Opus review) | M | MEDIUM | Opus designs the state and S3 handling; Sonnet builds. |
| T-733 | ADR: native app client contract (docs only) | Opus 5.5 | S | MEDIUM | Security-relevant architecture decision; Opus writes it, no build. |

### W8 — Audit 2 remediation: prove it, trace it, keep it fast

| ID | Title | Model | Size | Priority | Why |
|---|---|---|---|---|---|
| T-801 | Session lookup no longer signs an active user out | Sonnet 5.5 (Opus review) | S | CRITICAL | Small and specified; Opus review because it changes an auth limit. |
| T-802 | The API sees the visitor's address, not the web server's | Opus 5.5 design → Sonnet 5.5 impl (Opus review) | M | CRITICAL | Opus designs who may assert a client address (a spoofable address defeats lockouts and audit); Sonnet builds. |
| T-803 | Deletion request revokes sessions; optional hooks cannot go unwired silently | Sonnet 5.5 (Opus review) | M | HIGH | Specified by an existing design; Opus review because it touches session revocation. |
| T-804 | Web sends HSTS and reports CSP violations | Sonnet 5.5 (Opus review) | S | MEDIUM | Small, specified; Opus review because the CSP and the public allow-list are security controls. |
| T-805 | Trace ids from the click to the worker to the model call | Opus 5.5 design → Sonnet 5.5 impl (Opus review) | M | HIGH | Touches the state machine and outbox signatures (invariant carriers); Opus fixes the rule, Sonnet does the mechanical sweep. |
| T-806 | Database: foreign-key indexes, pool wait limit and a column grant | Sonnet 5.5 (Opus review) | M | HIGH | Mechanical once listed; Opus review because packages/db is an invariant carrier. |
| T-807 | One query at a time on a transaction | Sonnet 5.5 (Opus review) | S | MEDIUM | Mechanical; Opus review of the rule because it guards the transaction helper. |
| T-808 | Coverage is measured and cannot fall | Sonnet 5.5 | M | HIGH | Tooling with a measurable result. |
| T-809 | Browser and system tests are part of the merge gate; nightly failures reach someone | Sonnet 5.5 (Opus review) | S | HIGH | Small workflow change; Opus review because CI gates are a security control (T-003). |
| T-810 | System regression pack: the journeys after the first one | Opus 5.5 | L | HIGH | Needs judgement about what to assert across every boundary; same reason T-728 was Opus. |
| T-811 | Web server actions tested against the real API | Sonnet 5.5 | M | MEDIUM | Repetitive tests over typed routes; Sonnet. |
| T-812 | Every acceptance criterion points at a test | Sonnet 5.5 | M | HIGH | Scripted and checkable. |
| T-813 | Web performance budgets | Sonnet 5.5 | S | MEDIUM | Mechanical measurement. |
| T-814 | Test suite speed and flake control | Sonnet 5.5 | M | MEDIUM | Mechanical with measurable targets. |
| T-815 | Previous release runs on the new schema | Opus 5.5 design → Sonnet 5.5 impl (Opus review) | M | MEDIUM | Opus designs the version and contract rules (a wrong rule gives false safety on the database); Sonnet builds. |
| T-816 | Mutation testing on the invariant carriers | Sonnet 5.5 (Opus review) | M | MEDIUM | Tool setup plus targeted tests; Opus review because the new tests define the invariants. |
| T-817 | The web tier logs, traces and alarms | Sonnet 5.5 (Opus review) | M | HIGH | Bounded; Opus review because unredacted logs are an S3 risk. |
| T-818 | Lint warning budget and the largest files | Sonnet 5.5 | M | MEDIUM | Mechanical refactor with tests already in place. |
| T-819 | Documentation and tooling drift | Sonnet 5.5 | S | MEDIUM | Small cleanups with checks. |
| T-820 | The database keeps an agent draft as it was approved | Opus 5.5 | S | HIGH | One trigger; Opus because packages/db is an invariant carrier. |

### W10 — Job board, zero-click applying and employers

| ID | Title | Model | Size | Priority | Why |
|---|---|---|---|---|---|
| T-950 | Parallel crawl lanes | Opus 5.5 design → Sonnet 5.5 impl (Opus review) | L | HIGH | Opus designs the lease and lane rules (a wrong one corrupts closures silently); Sonnet builds. |
| T-951 | Connect the job feeds and source importers already built | Sonnet 5.5 (Opus review) | M | HIGH | Wiring of tested parts; Opus review because the route fetches user-supplied URLs. |
| T-952 | A user is matched to a job once, however often it is posted | Sonnet 5.5 (Opus review) | S | HIGH | Small query change; Opus review because packages/db is an invariant carrier. |
| T-953 | Register of what each application site's terms allow | Opus 5.5 design → Sonnet 5.5 impl (Opus review) | M | CRITICAL | Opus sets the entry rules and defaults because they carry the legal line; Sonnet builds the table and the watcher. |
| T-954 | Tell an invisible bot check from one that asks for something | Opus 5.5 | M | CRITICAL | This is the line between open submission and evasion; a wrong class breaks a hard rule. |
| T-955 | One approval at setup that covers later sends | Opus 5.5 design → Sonnet 5.5 impl (Opus review) | L | CRITICAL | Consent wording and scope decide whether a send was authorised; Opus designs, Sonnet builds the forms. |
| T-956 | Click rules: automatic unless terms or law need a person | Opus 5.5 | L | CRITICAL | The lane policy is an invariant carrier and this reverses its default. |
| T-957 | The extension sends from the candidate's own browser | Opus 5.5 | XL | HIGH | Unattended submission in a user's browser: the highest-consequence path in the product. |
| T-958 | Count which live forms carry a bot check, without sending anything | Sonnet 5.5 (Opus review) | M | HIGH | Bounded tool; Opus review because it touches live employer pages. |
| T-959 | Pilot gate and an off switch per hiring system | Opus 5.5 | M | CRITICAL | Decides when unattended sending is safe for other people. |
| T-960 | Show what was sent, what is waiting and why | Sonnet 5.5 | M | HIGH | Screens over existing data and tested states. |
| T-961 | Search across every job | Opus 5.5 design → Sonnet 5.5 impl (Opus review) | L | HIGH | Opus settles the canonical model that search, matching and employer posts share; Sonnet builds the queries. |
| T-962 | Job board screens | Sonnet 5.5 | L | HIGH | Screens against a finished API. |
| T-963 | Saved searches and alerts | Sonnet 5.5 (Opus review) | M | MEDIUM | Known pattern; Opus review for the RLS tables and the automatic option. |
| T-964 | Public job and company pages | Opus 5.5 design → Sonnet 5.5 impl (Opus review) | M | MEDIUM | First signed-out surface over the catalogue; Opus sets exposure rules, Sonnet builds pages. |
| T-965 | Employer accounts, kept apart from candidate data | Opus 5.5 | L | CRITICAL | A new trust boundary next to the most sensitive data in the product. |
| T-966 | Verify that an employer is who it says | Opus 5.5 design → Sonnet 5.5 impl (Opus review) | M | CRITICAL | Opus sets the fraud rules; Sonnet builds the checks and screens. |
| T-967 | Employers claim or link the jobs they already have | Sonnet 5.5 (Opus review) | L | HIGH | Reuses the page reader from T-951; Opus review for ownership rules and URL fetching. |
| T-968 | Create a job and its application in the app | Opus 5.5 design → Sonnet 5.5 impl (Opus review) | L | HIGH | Opus designs the schema shared with the apply engine and the blocked list; Sonnet builds the screens. |
| T-969 | Send applications to employers inside the app | Opus 5.5 | L | CRITICAL | First path that hands candidate data to another party. |
| T-970 | Applicant inbox for employers | Sonnet 5.5 (Opus review) | L | HIGH | Standard inbox screens; Opus review for file access and the state-machine edge. |
| T-971 | A crawler that finds new job sources | Opus 5.5 design → Sonnet 5.5 impl (Opus review) | L | HIGH | Opus sets the budgets and identity rule; Sonnet writes the finders. |
| T-972 | Read jobs from company websites | Sonnet 5.5 (Opus review) | L | MEDIUM | Bounded by recorded fixtures; Opus review because hostile pages reach a model. |
| T-973 | More hiring systems, each after its terms are read | Sonnet 5.5 (Opus review) | L | MEDIUM | Same shape as six existing connectors; Opus reviews each terms note. |
| T-974 | Deliver applications into an employer's own hiring system | Opus 5.5 design → Sonnet 5.5 impl (Opus review) | L | HIGH | Opus designs the credential and exactly-once rules; Sonnet builds each vendor. |
| T-975 | Candidates choose if employers can find them | Opus 5.5 design → Sonnet 5.5 impl (Opus review) | L | MEDIUM | Exposing a job search can cost someone their job; Opus designs the privacy rules. |
| T-976 | Virtual job fairs | Opus 5.5 design → Sonnet 5.5 impl (Opus review) | XL | MEDIUM | Opus designs the live queue and sharing rules; Sonnet builds the screens. |
| T-977 | Employers search for people who are looking | Opus 5.5 design → Sonnet 5.5 impl (Opus review) | L | MEDIUM | Opus sets the exposure and abuse rules; Sonnet builds search and invitations. |
| T-978 | System tests for the job board, zero-click and employer journeys | Opus 5.5 | L | HIGH | Needs judgement about what to assert across every boundary; same reason T-728 was Opus. |

### W11 — Audit 3 remediation: a full job database, events, interview preparation and journeys

| ID | Title | Model | Size | Priority | Why |
|---|---|---|---|---|---|
| T-821 | Store postings from the board's list first, fetch details afterwards | Opus 5.5 | L | CRITICAL | Changes the unit of work of the whole crawler; the fencing and closure rules from T-950 have to survive it. |
| T-822 | One bad posting never blocks a board | Opus 5.5 | M | CRITICAL | A silent, permanent loss of whole employers; needs care about when partial data may close jobs. |
| T-823 | Fair turns between hiring systems, and waiting is not failing | Opus 5.5 | M | CRITICAL | Scheduling fairness under a shared rate limit; subtle failure modes. |
| T-824 | Processing keeps up with 300,000 jobs | Opus 5.5 | L | HIGH | Throughput redesign of three pipelines with correctness constraints from T-306 and T-961. |
| T-825 | Read very large boards | Sonnet 5.5 (Opus review) | M | HIGH | The block fixes the approach; Opus reviews the diff because every connector shares this fetch layer. |
| T-826 | Write only what changed | Opus 5.5 | M | HIGH | Touches the hottest table and the closure rules. |
| T-827 | Keep the job table small: archive closed jobs | Opus 5.5 | M | HIGH | Irreversible deletes on shared data. |
| T-828 | Show how complete and fresh the job database is | Opus 5.5 design → Sonnet 5.5 impl (Opus review) | L | HIGH | Opus sets the four measures every later crawler decision reads; Sonnet builds the ledger and the page. |
| T-829 | Keep the list of boards alive | Sonnet 5.5 (Opus review) | M | HIGH | Clear rules in the block; Opus reviews the diff because a wrong retirement closes real jobs. |
| T-830 | Keep every location, hourly pay and work type | Sonnet 5.5 | M | MEDIUM | Many small mapping rules over six connectors with a schema change. |
| T-831 | Matching finds the right jobs among 500,000 | Opus 5.5 | M | HIGH | Index and query design that needs measuring, not guessing. |
| T-886 | Matching finds as many jobs in one big city as anywhere | Opus 5.5 | M | HIGH | Index design on the largest table, decided by measurement. |
| T-889 | The extension fills forms with an invisible bot check, and the person presses Submit | Opus 5.5 | S | HIGH | A small change at a hard safety line, so Opus builds it and a reviewer checks the line. |
| T-983 | Check a recruiter's email and turn it into a job card | Opus 5.5 design → Sonnet 5.5 impl (Opus review) | L | MEDIUM | Reads private email and judges senders, so Opus designs it; Sonnet builds. |
| T-984 | Tell people when a company that rejected them opens a better fit | Sonnet 5.5 (Opus review) | M | MEDIUM | Known data and matching; Opus reviews the rules on exclusions and waiting time. |
| T-759 | Our cloud sends first, and nobody has to install anything | Opus 5.5 | L | CRITICAL | It changes which machine sends for people, on the most dangerous path in the product. |
| T-1010 | The automatic daily limit counts what people send themselves too | Opus 5.5 | S | HIGH | Small, but in the send gate and under its lock, so the lane that owns the gate builds it. |
| T-1011 | Press Send in our app, and the cloud sends it | Opus 5.5 | M | CRITICAL | A person's press turned into a send by our servers; the binding between the two must be exact. |
| T-1012 | Design: sign in on Workday with accounts we make | Opus 5.5 | M | LOW | Holding logins for people is the highest risk we could add, so the design comes alone. |
| T-1013 | Design: employers' replies without a Gmail connection | Opus 5.5 | M | CRITICAL | We become the way an interview invitation reaches a person, and hold their mail, so the design comes first. |
| T-1014 | Receive and sort employers' replies ourselves | Opus 5.5 | L | CRITICAL | Parses hostile mail and holds private messages; Opus. |
| T-1015 | See employers' replies in the app | Sonnet 5.5 (Opus review) | M | HIGH | Screens over data T-1014 already stores. |
| T-1016 | Forward employers' replies to the person's inbox | Opus 5.5 design → Sonnet 5.5 impl (Opus review) | M | HIGH | Opus fixes the retry, loop and reputation rules; Sonnet builds. |
| T-1017 | Choose the application address, and set up a rule for your own | Sonnet 5.5 (Opus review) | L | HIGH | Screens and a filter change against fixed rules. |
| T-1018 | Launch without Google's approval, with Gmail switched off | Sonnet 5.5 (Opus review) | S | HIGH | Small changes to existing gates. |
| T-1019 | Send my own resume file, unchanged | Opus 5.5 design → Sonnet 5.5 impl (Opus review) | M | HIGH | It touches the approval and what is sent, so Opus designs it; Sonnet builds. |
| T-1020 | Add applications made outside Autopilot | Sonnet 5.5 (Opus review) | M | LOW | A new entry point into tested states; Opus reviews the state machine change. |
| T-1021 | Say 'I sent it myself' on web and phone | Sonnet 5.5 (Opus review) | S | HIGH | Small and close to existing code; Opus reviews because it must never lead to a second send. |
| T-1022 | The cloud runner and forms with only an invisible bot check | Opus 5.5 | M | HIGH | Sending code and the runner's network: Opus builds, both reviewers and Security read it. |
| T-1023 | Store the closing date an employer gives | Sonnet 5.5 (Opus review) | S | MEDIUM | One field from an answer we already fetch; reviewed because of the migration. |
| T-1024 | Read Lever and Ashby forms before we prepare an application | Opus 5.5 | M | HIGH | It opens employers' pages from our servers and decides what we may promise and send on two systems; Opus designs, Security reads. |
| T-832 | A crawl rehearsal at full size, every night | Opus 5.5 | L | CRITICAL | The exit gate of the crawler lane; needs judgement about realistic load. |
| T-833 | Repair the nightly load and flake runs | Sonnet 5.5 | S | CRITICAL | Small, but it restores the only measurement of the API at size. |
| T-834 | From an empty database to a full one with one command | Sonnet 5.5 (Opus review) | M | HIGH | Joins tools that exist; Opus reviews the stages because it is first contact with real hosts at volume. |
| T-989 | Job titles load by themselves on a new site | Sonnet 5.5 (Opus review) | S | HIGH | Copies a pattern that is already in the repo; Opus reviews because a job writes shared data. |
| T-990 | Check our form reader against real forms, without sending anything | Sonnet 5.5 (Opus review) | S | HIGH | Extends a small tool; Opus reviews because the live run opens employers' pages. |
| T-991 | Only people cole invites can sign up during the beta | Sonnet 5.5 (Opus review) | M | CRITICAL | The design is settled in T-510 section 8; Opus reviews because it guards account creation. |
| T-992 | Find civilian job titles from a military job | Sonnet 5.5 (Opus review) | S | MEDIUM | A lookup over public data; Opus reviews the privacy rules. |
| T-993 | Employers buy seats for people they lay off | Opus 5.5 design → Sonnet 5.5 impl (Opus review) | L | LOW | Money, entitlements and a privacy promise; Opus designs, Sonnet builds on T-508 and T-991. |
| T-998 | Ask once if we should never apply to the current employer | Sonnet 5.5 (Opus review) | M | HIGH | The rules are settled here; Opus reviews because it guards the send gate and adds a user table. |
| T-740 | Ask someone you know before we apply | Sonnet 5.5 (Opus review) | L | HIGH | Fixed screens over the existing queue and gate; Opus reviews the hold and the privacy of names. |
| T-741 | Start without a resume, from one thing you have done | Sonnet 5.5 (Opus review) | M | HIGH | Fixed screens over the facts and resume code that T-844 widens. |
| T-742 | A work-search record for people on unemployment benefits | Sonnet 5.5 (Opus review) | M | LOW | A report over data we hold. |
| T-743 | Phone: email me the link to finish on a computer | Sonnet 5.5 (Opus review) | S | MEDIUM | A small addition to the T-732 handoff. |
| T-745 | One approval for the resume, the letter and the answers | Sonnet 5.5 (Opus review) | S | HIGH | Joins two existing approvals; Opus reviews because approval guards sending. |
| T-746 | A blog on the portfolio page that keeps going | Opus 5.5 design → Sonnet 5.5 impl (Opus review) | L | MEDIUM | Text about a person that goes online without a press: Opus designs the approval, Sonnet builds. |
| T-747 | Post to LinkedIn with one press | Opus 5.5 design → Sonnet 5.5 impl (Opus review) | L | MEDIUM | A new account connection and a site whose terms are strict; Opus designs, Sonnet builds. |
| T-752 | Start without knowing which job to look for | Sonnet 5.5 (Opus review) | L | LOW | Fixed rules over data we have; Opus reviews the questions for unfair steering. |
| T-753 | Sales jobs: base pay and total pay shown apart | Sonnet 5.5 (Opus review) | M | MEDIUM | Rules over text we already read; review because a wrong figure steers automatic applying. |
| T-754 | Fill forms the person sends, first SmartRecruiters and Workable | Opus 5.5 | XL | HIGH | It types personal data into pages we do not control, and every later system rests on it. |
| T-755 | Fill Paylocity forms, the person sends | Sonnet 5.5 (Opus review) | M | MEDIUM | One more adapter on a reviewed core; Opus reviews the terms note. |
| T-756 | Fill Workday forms after the person signs in, the person sends | Opus 5.5 | XL | HIGH | Works inside a person's signed-in account on the most complex form of the six. |
| T-757 | Fill Taleo, Oracle Recruiting and iCIMS forms, the person sends | Opus 5.5 design → Sonnet 5.5 impl (Opus review) | XL | MEDIUM | Older, uneven pages; the T-754 core and its design set the rules, and Opus reviews. |
| T-758 | Sales in any field: titles, track record, questions and a page | Sonnet 5.5 (Opus review) | L | HIGH | Content and known patterns; review because figures reach a résumé. |
| T-748 | Three people worth a note this week | Sonnet 5.5 (Opus review) | M | LOW | A weekly view over the outreach agent that exists. |
| T-749 | Send a person's own message from their Gmail under one approval | Opus 5.5 design → Sonnet 5.5 impl (Opus review) | L | HIGH | Email in a person's name without a press each time; Opus designs, Sonnet builds. |
| T-750 | Tell people you know before or after you apply | Sonnet 5.5 (Opus review) | L | HIGH | Drawn screens over T-749 and the hold of T-740; Opus reviews when an application waits or goes. |
| T-751 | Write to recruiters and employees we found, switched off until cleared | Opus 5.5 design → Sonnet 5.5 impl (Opus review) | L | LOW | Mail to people who did not ask, with a legal and a platform risk for every user; Opus designs, Sonnet builds. |
| T-994 | Publish and take down portfolio pages safely | Opus 5.5 design → Sonnet 5.5 impl (Opus review) | L | HIGH | User content on the open web is the main abuse risk of this feature; Opus designs, Sonnet builds. |
| T-995 | Build my page: from a person's facts to a page online | Sonnet 5.5 (Opus review) | L | HIGH | Fixed design over finished APIs. |
| T-996 | Portfolio pages that look good, with pictures of the work | Sonnet 5.5 (Opus review) | L | MEDIUM | Templates and picture handling on known patterns; Opus reviews the upload path. |
| T-835 | Design: events for students, schools and employers | Opus 5.5 | M | HIGH | One model for eight items; a wrong shape here is paid for in every one of them. |
| T-836 | Schools and employers run their own events | Sonnet 5.5 (Opus review) | L | HIGH | Built to the Opus design in T-835; Opus reviews the new tenant boundary. |
| T-837 | Find an event, register, and be there on time | Sonnet 5.5 (Opus review) | M | HIGH | Built to the Opus design in T-835; Opus reviews the booking rules under load. |
| T-838 | Walk into the event prepared | Sonnet 5.5 (Opus review) | M | HIGH | Joins built parts of matching, coach and events; Opus reviews because it writes text about a person. |
| T-839 | Group sessions and networking, not only interviews | Sonnet 5.5 (Opus review) | L | MEDIUM | Built to the Opus design in T-835; Opus reviews the safety rules for talks between strangers. |
| T-840 | In-person fairs: check in, share and remember | Sonnet 5.5 (Opus review) | M | HIGH | Built to the Opus design in T-835; Opus reviews consent by scan and offline sync. |
| T-841 | After the event: follow up, and learn what came of it | Sonnet 5.5 | M | HIGH | Joins events, outreach drafts and tracking. |
| T-842 | Events on the phone | Sonnet 5.5 | M | MEDIUM | Known patterns; the live alert needs care. |
| T-843 | Run the day: absent reps, access needs and help | Sonnet 5.5 (Opus review) | M | MEDIUM | Built to the Opus design in T-835; Opus reviews the recovery rules and sensitive requests. |
| T-844 | Projects, education and volunteering count as experience | Opus 5.5 | M | HIGH | Touches the provenance line at the centre of the product's honesty promise. |
| T-845 | Prepare for the interview they will really have | Sonnet 5.5 | M | HIGH | Content structure plus a clear line on what the coach will not do. |
| T-846 | Introduce yourself: the 30-second, 90-second and why-us answers | Sonnet 5.5 (Opus review) | M | HIGH | Follows the prep pack pattern; Opus reviews because it writes first-person claims. |
| T-847 | Every interview is linked, on the calendar and in the right time zone | Sonnet 5.5 (Opus review) | L | HIGH | Bounded parsing with a table of cases; Opus reviews because the input is untrusted email. |
| T-848 | A full mock interview | Opus 5.5 design → Sonnet 5.5 impl (Opus review) | L | HIGH | Opus sets the cost, fairness and recovery rules of a long conversation; Sonnet builds it. |
| T-849 | After the interview: debrief, thank you, next round | Sonnet 5.5 | M | MEDIUM | Extends built screens and drafts. |
| T-850 | Compare offers and prepare to negotiate | Sonnet 5.5 | M | MEDIUM | Money figures people act on. |
| T-851 | Interview questions for beginners, career changers and any field | Sonnet 5.5 | M | MEDIUM | Mostly content with a coverage rule. |
| T-852 | A job card people can decide from | Sonnet 5.5 | M | HIGH | The most used screen; small API and data changes. |
| T-853 | Onboarding that shows jobs in five minutes | Sonnet 5.5 (Opus review) | L | HIGH | Reorders built steps; Opus reviews because legal consent steps are among them. |
| T-854 | A path for students and new graduates | Sonnet 5.5 (Opus review) | M | HIGH | Known patterns across several screens; Opus reviews the data-sensitivity line. |
| T-855 | Honest signals for people who need sponsorship | Sonnet 5.5 | M | MEDIUM | Public data with a real cost of false matches. |
| T-856 | Help for career changers and people who need work soon | Sonnet 5.5 | M | MEDIUM | Uses existing scoring with new explanations. |
| T-857 | A front door for each kind of visitor | Sonnet 5.5 | M | HIGH | Copy must stay true to the product; the rest is known patterns. |
| T-858 | An employer's first hour, for a recruiter and for a shop owner | Sonnet 5.5 | M | HIGH | Joins four employer items into one journey. |
| T-859 | Exit gate: each persona finishes their journey | Opus 5.5 | L | HIGH | The wave's exit gate; decides what good looks like for each person. |
| T-860 | One work queue for operators | Sonnet 5.5 (Opus review) | M | MEDIUM | Follows the operator console patterns; Opus reviews staff access. |
| T-861 | Generated files stop blocking merges | Opus 5.5 | M | HIGH | Changes the merge path that every lane depends on. |
| T-887 | Tests run once for each change, not once for each push | Opus 5.5 | M | CRITICAL | Changes the gate that every change passes; a mistake here lets untested code land. |
| T-862 | The plan tells the truth about half-built items | Sonnet 5.5 | S | MEDIUM | Small tool change every runner relies on. |
| T-890 | The production API can sign tokens with KMS and start | Opus 5.5 | M | HIGH | Token signing is an invariant carrier; a wrong fallback here signs for every user. |
| T-891 | A first-deploy guide that works in order, with a tested permissions file | Opus 5.5 design → Sonnet 5.5 impl (Opus review) | S | HIGH | Opus sets the permission boundary of the deploy role and the order; Sonnet writes the file, test and guide. |
| T-892 | The deploy workflow passes every setting the stacks read | Sonnet 5.5 (Opus review) | S | HIGH | Mechanical once the comparison test exists; Opus reviews because it is the deploy workflow. |
| T-893 | Dependency updates arrive and can land | Opus 5.5 design → Sonnet 5.5 impl (Opus review) | S | HIGH | Opus decides the waiting period and the test lock rule; Sonnet makes the updates. |
| T-894 | A company a user adds cannot borrow another company's name | Opus 5.5 design → Sonnet 5.5 impl (Opus review) | M | HIGH | Opus sets the confirmation and visibility rule, which decides whom a resume can reach; Sonnet builds it. |
| T-979 | Score a match with the model once, and again only when it changes | Opus 5.5 design → Sonnet 5.5 impl (Opus review) | M | HIGH | Opus decides what makes a stored score stale and proves single-job scoring with the eval; Sonnet builds the store and the workflow change. |
| T-980 | Model budgets that fit the plan and grow with users | Opus 5.5 design → Sonnet 5.5 impl (Opus review) | M | HIGH | The budget is the cost guard for every model call; Opus sets the shares and the ceiling, Sonnet wires them. |
| T-981 | AWS budgets above the real floor, and fewer idle endpoints | Sonnet 5.5 (Opus review) | S | MEDIUM | Config and one construct with tests; Opus reviews because it changes network paths. |
| T-982 | Write a cover letter only when the form can take one | Sonnet 5.5 (Opus review) | M | MEDIUM | A known structure read by a rule; Opus reviews because it changes what goes into an application. |

### W12 — Landing page chat: matches before an account

| ID | Title | Model | Size | Priority | Why |
|---|---|---|---|---|---|
| T-744 | Scan a shop's window sheet, answer first, account last | Opus 5.5 design → Sonnet 5.5 impl (Opus review) | L | MEDIUM | Free text from someone without an account: Opus designs, Sonnet builds. |
| T-997 | From a finished page to applications that carry it | Sonnet 5.5 (Opus review) | M | HIGH | Connects finished parts. |
| T-864 | The facts a visitor gives, and the rules that pick the next question | Opus 5.5 design → Sonnet 5.5 impl (Opus review) | M | CRITICAL | Opus settles the contract every other W12 item uses and the S3 line; the rest is pure functions. |
| T-863 | A safe place for visitors without an account | Opus 5.5 | L | CRITICAL | New trust boundary, new gateway subject and money at risk from anonymous traffic. |
| T-865 | True counts: jobs that fit, and jobs that depend on an answer | Opus 5.5 design → Sonnet 5.5 impl (Opus review) | L | CRITICAL | A wrong number here is the product's first promise broken; Opus designs the counting, Sonnet builds. |
| T-866 | Read what the visitor typed into facts | Opus 5.5 design → Sonnet 5.5 impl (Opus review) | M | HIGH | Opus fixes the prompt, schema and checks; Sonnet builds the parsers and the labelled set. |
| T-867 | The landing page chat | Sonnet 5.5 (Opus review) | L | CRITICAL | Screens against finished APIs and a fixed design; reviewed because it is the first public, unauthenticated write. |
| T-868 | A resume before the account | Opus 5.5 design → Sonnet 5.5 impl (Opus review) | M | HIGH | Untrusted files from anonymous people; Opus designs the path, Sonnet reuses the pieces. |
| T-869 | Sign-up keeps everything the visitor said | Opus 5.5 | M | CRITICAL | Moves data across a trust boundary during sign-in. |
| T-870 | From saved profile to automatic applying in the same conversation | Opus 5.5 design → Sonnet 5.5 impl (Opus review) | L | HIGH | Legal consent steps in a new order; Opus fixes the order and states, Sonnet builds the cards. |
| T-871 | A place for the paywall, switched off | Sonnet 5.5 (Opus review) | S | LOW | Small check on finished entitlement code; reviewed because it gates money and access. |
| T-872 | See where visitors stop | Sonnet 5.5 | M | HIGH | Known patterns (T-817, T-936) with a closed schema. |
| T-873 | The same start in the phone app | Sonnet 5.5 | M | MEDIUM | Screens on shared, finished logic. |
| T-874 | Exit gate: a stranger starts applying in one sitting | Opus 5.5 | M | HIGH | Decides whether strangers may use it; needs adversarial judgement. |