# 08 — Implementation roadmap

Waves W0–W8 and W10–W12 (W9 is the [mobile plan](./mobile/00_README.md)), each item a `T-xxx` block. Every item names its model (doc 09 explains why), its lane, what it depends on, which open decisions block it, the hot file group it shares with other items (doc 10 collision rules), and its acceptance criteria and tests (the definition of done with doc 06 §6).

**Reading protocol for a coding session.** (1) repo `CLAUDE.md`; (2) your item block here; (3) the ADRs it cites; (4) the architecture section it touches in doc 04 and the security rules in doc 05; (5) the actual code. The code is the truth; if it contradicts the block, stop and report rather than improvise.

**Security acceptance** lines come from the T-005 register (`docs/security/register/item_security.py`) and are part of the definition of done. `TM-*` ids are threats in `docs/security/threat-model.md`; `AB-*` ids are abuse cases in `docs/security/abuse-cases.md`.

## Summary

| Wave | Items | Opus 5.5 | Opus design → Sonnet impl | Sonnet 5.5 | S / M / L / XL | Critical / High |
|---|---|---|---|---|---|---|
| W0 — Foundations and guardrails | 8 | 4 | 1 | 3 | 2 / 5 / 1 / 0 | 6 / 2 |
| W1 — Platform primitives | 13 | 5 | 4 | 4 | 2 / 7 / 4 / 0 | 6 / 5 |
| W2 — Profile, onboarding and answers | 10 | 1 | 3 | 6 | 1 / 6 / 3 / 0 | 2 / 7 |
| W3 — Discovery and matching | 12 | 3 | 1 | 8 | 1 / 9 / 2 / 0 | 5 / 5 |
| W4 — Tailoring and applying | 12 | 3 | 2 | 7 | 0 / 8 / 3 / 1 | 4 / 7 |
| W5 — Inbox, tracking, insights, billing and launch gate | 13 | 4 | 4 | 5 | 0 / 9 / 4 / 0 | 4 / 4 |
| W6 — Interview coach and agents | 7 | 1 | 3 | 3 | 0 / 5 / 2 / 0 | 1 / 2 |
| W7 — Audit 1 remediation: make it run, then make it scale | 33 | 8 | 11 | 14 | 4 / 22 / 7 / 0 | 9 / 15 |
| W8 — Audit 2 remediation: prove it, trace it, keep it fast | 20 | 2 | 3 | 15 | 7 / 12 / 1 / 0 | 2 / 9 |
| W10 — Job board, zero-click applying and employers | 29 | 7 | 12 | 10 | 1 / 9 / 17 / 2 | 8 / 14 |
| W11 — Audit 3 remediation: a full job database, events, interview preparation and journeys | 99 | 26 | 17 | 56 | 16 / 54 / 26 / 3 | 11 / 57 |
| W12 — Landing page chat: matches before an account | 14 | 3 | 6 | 5 | 1 / 8 / 5 / 0 | 5 / 6 |
| **Total** | **270** | **67** | **67** | **136** | 35 / 154 / 75 / 6 | 63 / 133 |

## Wave gates

- **W0 — Foundations and guardrails:** Repo, CI security gates, cloud session setup, fixtures and the real-employer guard exist; ADRs accepted. Nothing else merges until T-002, T-003 and T-008 are in.
- **W1 — Platform primitives:** A request can authenticate, read and write its own data only (RLS proven), encrypt S3-class fields, call a model only through the gateway with budgets and replay, and move an application through the state machine durably.
- **W2 — Profile, onboarding and answers:** A new user can finish onboarding: titles, profile, resume → facts, standard and title-pack answers, targets.
- **W3 — Discovery and matching:** Jobs flow in from public boards, are enriched once, matched with explained scores, and sorted into lanes with reasons.
- **W4 — Tailoring and applying:** A One-tap application can be tailored with provenance, reviewed, filled by the extension on a fixture and on cole's own real application, submitted by the user, and snapshotted. Auto runner exists but stays off.
- **W5 — Inbox, tracking, insights, billing and launch gate:** Inbox Phase 1 works, statuses update, insights show, billing and caps enforced; launch gate T-510 passed → public beta.
- **W6 — Interview coach and agents:** Interview coach and agents live behind approvals.
- **W7 — Audit 1 remediation: make it run, then make it scale:** Findings in doc 12 closed: every process starts from environment variables and is deployed, discovery to review runs unattended and is proven by the full-stack system test (T-728), auth state and limits are shared across tasks, failures are visible, every navigation section has a real screen, and capacity numbers exist.
- **W8 — Audit 2 remediation: prove it, trace it, keep it fast:** Findings in doc 14 closed: an active user stays signed in and limits key on the real visitor, coverage is measured and ratcheted, browser and system tests gate every merge, each acceptance criterion points at a test, one trace id follows an action through every process, and the web tier is observable.
- **W10 — Job board, zero-click applying and employers:** Every job is searchable once, applications in cole's pilot are confirmed by employers at the rate of sends by hand before any system opens to others, a verified employer can post a job and receive an application in the app, and T-978 passes.
- **W11 — Audit 3 remediation: a full job database, events, interview preparation and journeys:** Findings in doc 19 closed: the full-size crawl rehearsal (T-832) goes from an empty database to 300,000 searchable jobs and keeps them fresh for a week, a school and an employer can run an event end to end, preparation covers every kind of interview, and each persona finishes their journey in the system test (T-859).
- **W12 — Landing page chat: matches before an account:** A visitor with no account describes a job, sees true counts, answers two questions, signs up without typing anything twice and turns on automatic applying in one conversation; the abuse rehearsal stays inside the guest budget, and T-874 passes.

**Critical path** (size-weighted): T-005 → T-101 → T-105 → T-107 → T-301 → T-302 → T-306 → T-401 → T-404 → T-405 → T-408 → T-754 → T-757.


---

# W0 — Foundations and guardrails

### T-001 — Lock decisions into ADRs

- **Model:** Opus 5.5 · **Size:** M · **Priority:** CRITICAL · **Lane:** P (Platform)
- **Depends on:** —
- **Blocked by decisions:** D-21
- **Hot files / collision group:** `docs/adr`
- **Delivers:** One ADR per answered decision in doc 03 (context, options, decision, consequences, what it unblocks), an ADR index, and updates to docs 04/05 where a decision differs from the recommendation. Includes the auth-provider pick (D-05) after a current pricing and data-processing check.
- **Acceptance criteria:** (1) Every decision cole answered has an ADR with status Accepted (2) Any decision answered differently from the recommendation has its downstream item blocks amended (3) ADR index lists each ADR with the items it unblocks
- **Tests:** Docs lint: every ADR has the required headings
- **Files likely affected:** `docs/adr/*.md`, `docs/plan/*.md`
- **Why this model:** Cross-cutting architecture choices with wide blast radius; one coherent reasoning pass.

### T-002 — Monorepo scaffold and repo rules

- **Model:** Sonnet 5.5 · **Size:** M · **Priority:** CRITICAL · **Lane:** P (Platform)
- **Depends on:** —
- **Blocked by decisions:** —
- **Hot files / collision group:** `root config`
- **Delivers:** pnpm + Turborepo workspace with the layout in doc 04 §2 (empty packages with READMEs), TypeScript strict project references, ESLint (typescript-eslint strict, no-floating-promises, import boundaries), Prettier, Vitest, dependency-cruiser rules from doc 04 §2, CLAUDE.md from doc 06 §7, this plan copied to docs/plan, PR template with acceptance-criteria checklist, CODEOWNERS.
- **Acceptance criteria:** (1) `pnpm verify` runs typecheck, lint, unit tests and boundary checks and passes on the empty skeleton (2) A deliberate cross-boundary import fails dependency-cruiser (3) CLAUDE.md and docs/plan present
- **Security acceptance (T-005):** (S1) ESLint bans eval/new Function/implied eval, enforces eqeqeq and no-implicit-coercion (ASVS V1.3.2, V15.3.5) (S2) CODEOWNERS covers packages/db, packages/crypto, packages/llm-gateway, packages/core/policy, packages/core/state-machine, apps/extension and infra
- **Tests:** Boundary-rule self-test fixture
- **Files likely affected:** `package.json`, `pnpm-workspace.yaml`, `turbo.json`, `tsconfig.base.json`, `.eslintrc.cjs`, `.dependency-cruiser.cjs`, `CLAUDE.md`, `docs/plan/*`, `.github/pull_request_template.md`, `CODEOWNERS`
- **Why this model:** Well-specified scaffolding with known tools; low ambiguity.
- **Unblocks:** T-003, T-004, T-006, T-008, T-101, T-108

### T-003 — CI pipeline and security gates

- **Model:** Opus 5.5 design → Sonnet 5.5 impl (Opus review) · **Size:** M · **Priority:** CRITICAL · **Lane:** S (Security)
- **Depends on:** T-002
- **Blocked by decisions:** —
- **Hot files / collision group:** `.github/workflows`
- **Delivers:** GitHub Actions: install with frozen lockfile, typecheck, lint, unit, integration (Postgres 16 + pgvector service), gitleaks, Semgrep (OWASP rules + custom chokepoint rules from doc 05 §5), CodeQL, osv-scanner, licence allowlist, SBOM (syft) artifact; actions pinned by SHA; egress blocked during tests except registries; branch protection documented as a runbook (applied by cole).
- **Acceptance criteria:** (1) A PR adding a fake AWS key fails gitleaks (2) A PR importing @anthropic-ai/sdk outside packages/llm-gateway fails Semgrep (3) Integration job runs against a real Postgres (4) All actions pinned by commit SHA
- **Security acceptance (T-005):** (S1) Semgrep rules with seeded fixtures for: sql.raw outside packages/db, child_process.exec, Math.random in token code, known CAPTCHA-solver or stealth packages, S2/S3 field names in route paths or query schemas [TM-DB-05, AB-08] (S2) `python3 docs/security/tools/check.py` runs in CI and fails on an unclassified column, unmapped ASVS requirement or ownerless threat (S3) Dependency remediation SLAs (critical 7 days, high 30 days) enforced by the osv-scanner job (ASVS V15.1.1, V15.2.1)
- **Tests:** Seeded violation fixtures for each custom Semgrep rule
- **Files likely affected:** `.github/workflows/*.yml`, `.semgrep/*.yml`, `docs/runbooks/branch-protection.md`
- **Why this model:** Opus designs the gate set and custom rules (security-sensitive); Sonnet writes the workflow YAML.

### T-004 — Cloud session environment and setup script

- **Model:** Sonnet 5.5 · **Size:** S · **Priority:** HIGH · **Lane:** P (Platform)
- **Depends on:** T-002
- **Blocked by decisions:** —
- **Hot files / collision group:** `scripts/setup`
- **Delivers:** A setup script for Claude Code cloud sessions and CI: Node LTS, pnpm, Postgres 16 with pgvector started locally, Playwright browsers, seed data; `pnpm dev:db` and `pnpm verify` documented; no dependency on the laptop.
- **Acceptance criteria:** (1) A fresh cloud session runs the script and `pnpm verify` passes in under 10 minutes (2) Integration tests find Postgres without Docker
- **Tests:** CI job that runs the setup script from scratch
- **Files likely affected:** `scripts/setup-cloud.sh`, `docs/runbooks/dev-environment.md`
- **Why this model:** Bounded tooling work.

### T-005 — Threat model and security requirements baseline

- **Model:** Opus 5.5 · **Size:** M · **Priority:** CRITICAL · **Lane:** S (Security)
- **Depends on:** —
- **Blocked by decisions:** —
- **Hot files / collision group:** `docs/security`
- **Delivers:** STRIDE threat model per component and trust boundary (doc 05 §2 expanded), data classification register mapping every planned column to S0–S3, ASVS 5.0 L2 requirement list mapped to roadmap items, abuse cases (spam outreach, mass applying, scraping misuse), and security acceptance criteria appended to affected item blocks.
- **Acceptance criteria:** (1) Every planned table column has a class (2) Every ASVS L2 requirement maps to an item or is marked N/A with a reason (3) Abuse cases each have a control and an owning item
- **Tests:** n/a (document); reviewed by cole
- **Files likely affected:** `docs/security/threat-model.md`, `docs/security/data-classification.md`, `docs/security/asvs-map.md`
- **Why this model:** Security architecture; errors here are silent and wide.
- **Unblocks:** T-101, T-513

### T-006 — Infrastructure as code skeleton

- **Model:** Opus 5.5 · **Size:** L · **Priority:** HIGH · **Lane:** S (Security)
- **Depends on:** T-002
- **Blocked by decisions:** —
- **Hot files / collision group:** `infra`
- **Delivers:** Dev and prod environments in IaC per D-01: VPC with private subnets, RDS Postgres 16 (TLS required, encrypted, backups, PITR), S3 buckets (SSE-KMS, block public access, versioning, lifecycle for traces), KMS keys, Secrets Manager, ECS cluster with least-privilege task roles, GitHub OIDC deploy role, WAF on public endpoints, budget alarms.
- **Acceptance criteria:** (1) `infra` deploys dev from CI via OIDC with no long-lived keys (2) No security group allows 0.0.0.0/0 except the load balancer on 443 (3) IAM policy review: no wildcard actions on data services (4) Checkov/tfsec (or cdk-nag) passes
- **Security acceptance (T-005):** (S1) App, API, user-file downloads and portfolio sites are on separate hostnames; portfolio sites on a separate registrable domain [TM-SIT-01] (S2) KMS key policies scope Decrypt by encryption context (user id) and by role; only roles that need S3 plaintext get Decrypt; CloudTrail data events on Decrypt [TM-KEY-02] (S3) Per-service egress allowlists; crawler egress via proxy; IMDSv2 with hop limit 1 [TM-DSC-01] (S4) Logs ship to a separate account or bucket with object lock; app roles cannot delete logs [TM-OBS-02] (S5) Deploy role trusts only main + protected environment [TM-SUP-03]
- **Tests:** IaC policy scan in CI | Synth snapshot tests
- **Files likely affected:** `infra/**`
- **Why this model:** Cloud security posture and IAM; blast radius is every environment.
- **Unblocks:** T-104, T-112, T-409, T-513

### T-007 — Fake ATS fixture sites

- **Model:** Sonnet 5.5 · **Size:** M · **Priority:** CRITICAL · **Lane:** A (Apply engine)
- **Depends on:** —
- **Blocked by decisions:** —
- **Hot files / collision group:** `fixtures/ats`
- **Delivers:** Local fixture servers mimicking Greenhouse, Lever and Ashby hosted forms and their public JSON APIs: standard fields, custom questions of every type, EEOC and demographic blocks, GDPR consent, file upload, client-side validation errors, multi-page flow, and simulated challenges (invisible-captcha badge, email-code step, login wall) toggled by query flags. Every submission is recorded for assertions.
- **Acceptance criteria:** (1) Each fixture renders 10+ form variants from JSON definitions (2) Challenge variants are detectable by DOM markers that mirror the real sites (3) Fixture API responses match the documented real API shapes
- **Tests:** Fixture self-tests with Playwright
- **Files likely affected:** `fixtures/ats/**`
- **Why this model:** Bounded, well-specified test infrastructure.
- **Unblocks:** T-405

### T-008 — Real-employer submission guard

- **Model:** Opus 5.5 · **Size:** S · **Priority:** CRITICAL · **Lane:** S (Security)
- **Depends on:** T-002
- **Blocked by decisions:** —
- **Hot files / collision group:** `packages/ats-core/guard`
- **Delivers:** Defence in depth so nothing outside prod can submit to a real employer: an egress allowlist for workers in non-prod, Playwright route interception that only allows fixture hosts in tests, a `SubmitGate` primitive that refuses unless ENV=prod and the lane policy passes, and an extension build flag that disables submit-assist in dev builds.
- **Acceptance criteria:** (1) A test that points the runner at a real Greenhouse URL in CI is blocked and logged (2) SubmitGate refuses in dev/staging regardless of inputs (3) Guard cannot be disabled by an env var alone in non-prod
- **Security acceptance (T-005):** (S1) Guard state is logged and audited on every refused submit; guard fails closed when config cannot be read [TM-RUN-01]
- **Tests:** Unit tests for SubmitGate truth table | Integration test proving egress block
- **Files likely affected:** `packages/ats-core/src/guard/*`, `apps/workers/src/net/egress.ts`
- **Why this model:** A miss is a real-world harm (a fake application to a real employer); Opus.
- **Unblocks:** T-405


---

# W1 — Platform primitives

### T-101 — Core data model, migrations and RLS policies

- **Model:** Opus 5.5 · **Size:** L · **Priority:** CRITICAL · **Lane:** P (Platform)
- **Depends on:** T-002, T-005
- **Blocked by decisions:** —
- **Hot files / collision group:** `packages/db/schema`
- **Delivers:** Drizzle schema split per domain (doc 04 §3), expand/contract migration policy, RLS enabled with a user_id policy on every user-owned table, app DB role without BYPASSRLS, a separate migrator role, `enc_` columns typed as ciphertext, append-only enforcement (trigger) on application_events and audit_events, indexes for hot paths.
- **Acceptance criteria:** (1) Every user-owned table has RLS enabled and forced (2) Attempt to UPDATE/DELETE application_events fails (3) Migrations run forward from empty and are idempotent in CI (4) Schema matches doc 04 §3 or the ADR that changed it
- **Security acceptance (T-005):** (S1) A CI test compares every Drizzle table and column with docs/security/register/classification.py and fails on a missing column or class mismatch (S2) Every column flagged E is a ciphertext type named enc_*; S3 intents cannot be written to plaintext `value` columns (CHECK constraint) (S3) UPDATE/DELETE rejected on application_events, audit_events, consents and application_snapshots [TM-DB-02] (S4) Separate roles: app (no BYPASSRLS), worker, migrator, read-only analytics with no access to E/K/H columns
- **Tests:** Integration: cross-user read/write attempts return zero rows / fail | Migration up from empty in CI
- **Files likely affected:** `packages/db/src/schema/*.ts`, `packages/db/migrations/*`, `packages/db/src/rls/*.sql`
- **Why this model:** Schema and isolation are the invariant carriers for everything else.
- **Unblocks:** T-102, T-103, T-104, T-105, T-106, T-107, T-111, T-201, T-202, T-205, T-301

### T-102 — Request-scoped tenant isolation harness and drift test

- **Model:** Opus 5.5 · **Size:** M · **Priority:** CRITICAL · **Lane:** S (Security)
- **Depends on:** T-101
- **Blocked by decisions:** —
- **Hot files / collision group:** `packages/db/tx`
- **Delivers:** `withUserTx(userId, fn)` that opens a transaction and sets app.user_id; system-actor transactions for workers with explicit, audited scope; a drift test that fails CI when a table with user_id lacks a policy; a lint rule forbidding raw pool queries outside the db package.
- **Acceptance criteria:** (1) Drift test fails on a table added without a policy (2) Workers cannot query user data without naming the user (3) No third-party I/O is performed inside withUserTx (lint + review)
- **Security acceptance (T-005):** (S1) Cross-tenant integration test: user A cannot read or write any row of user B in every user-owned table, via API and direct repository calls [TM-API-01, TM-DB-01] (S2) System-actor scopes are an enumerated list; each use writes an audit event [TM-DB-04]
- **Tests:** Drift test | Negative isolation tests for every table
- **Files likely affected:** `packages/db/src/tx.ts`, `packages/db/test/rls-drift.test.ts`
- **Why this model:** A missed scope is a silent cross-user leak.
- **Unblocks:** T-103, T-104, T-202

### T-103 — Authentication, sessions and step-up MFA

- **Model:** Opus 5.5 design → Sonnet 5.5 impl (Opus review) · **Size:** L · **Priority:** CRITICAL · **Lane:** S (Security)
- **Depends on:** T-101, T-102, T-108
- **Blocked by decisions:** —
- **Hot files / collision group:** `apps/api/auth`
- **Delivers:** Integration with WorkOS AuthKit (ADR-0006; only apps/api/auth imports its SDK; our users keyed by our own UUID): passkeys, email magic link, Google sign-in, MFA required at environment level, no SMS factor; session handling with rotation and revoke; step-up MFA for export, delete, enabling Auto, approving agents; account lockout and rate limits; extension pairing tokens (short-lived, audience-bound).
- **Acceptance criteria:** (1) Sensitive actions demand fresh MFA: auth_time within 5 minutes, else typed step_up_required; design proves maxAge=0 re-auth asks for the second factor or adds a WorkOS MFA challenge (ADR-0006) (2) Sessions list and revoke work (3) Extension token cannot call web-only routes (4) ASVS V6/V7 items for L2 checked
- **Security acceptance (T-005):** (S1) Password sign-in disabled in the provider unless an ADR says otherwise; no SMS OTP (ASVS V6.2, V6.6.1) (S2) Session policy implemented and documented: web idle 12 h, absolute 30 days; extension access tokens 15 min with rotating refresh and reuse detection [TM-EXT-03] (S3) Step-up MFA (fresh within 10 minutes) for export, delete, viewing S3 answers, enabling Auto, approving agent sends, changing email or factors [AB-15] (S4) Account linking only on provider-verified email with explicit confirmation [TM-AUT-02] (S5) All auth events (success, failure, step-up, revoke) produce audit events (ASVS V16.3.1)
- **Tests:** Integration auth flow tests | Authorization matrix covers every route
- **Files likely affected:** `apps/api/src/auth/*`, `apps/web/app/(auth)/*`, `packages/contracts/src/auth.ts`
- **Why this model:** Opus designs the session and step-up model; Sonnet wires the provider SDK and screens.
- **Unblocks:** T-208, T-408, T-504, T-508, T-512

### T-104 — Field-level encryption and key management

- **Model:** Opus 5.5 · **Size:** M · **Priority:** CRITICAL · **Lane:** S (Security)
- **Depends on:** T-101, T-102, T-006
- **Blocked by decisions:** —
- **Hot files / collision group:** `packages/crypto`
- **Delivers:** Per-user DEK wrapped by KMS, AES-256-GCM helpers with row-id associated data, typed `Encrypted<T>` column codec, key caching with TTL, rotation procedure, crypto-shred on deletion, S3 object key namespacing and signed-URL service with ownership check.
- **Acceptance criteria:** (1) S3-class answers are ciphertext in the DB (2) Swapping ciphertext between rows fails to decrypt (3) Deleting a user destroys the DEK and later reads fail (4) Local KMS emulator used in tests
- **Security acceptance (T-005):** (S1) docs/security/crypto.md: key policy, rotation and a cryptographic inventory (ASVS V11.1) (S2) Ciphertext format carries algorithm and key version for agility; AAD = table, column and row id [TM-KEY-01] (S3) Gmail tokens and push secrets use a dedicated KMS key separate from user DEKs [TM-INB-01]
- **Tests:** Unit crypto tests incl. tamper cases | Integration test for crypto-shred
- **Files likely affected:** `packages/crypto/src/*`, `packages/db/src/codecs/encrypted.ts`
- **Why this model:** Cryptography and key handling; correctness is silent.
- **Unblocks:** T-109, T-206, T-210, T-504

### T-105 — Audit log, tracing and redacting logger

- **Model:** Opus 5.5 design → Sonnet 5.5 impl (Opus review) · **Size:** M · **Priority:** HIGH · **Lane:** P (Platform)
- **Depends on:** T-101
- **Blocked by decisions:** —
- **Hot files / collision group:** `packages/observability`
- **Delivers:** OpenTelemetry setup for API, workers and gateway; trace ids propagated through queues and into application_events, llm_calls and audit_events; structured logger with classification-driven redaction; `audit(actor, action, target, reason)` writer.
- **Acceptance criteria:** (1) One application's trace links API request, worker steps and LLM calls (2) A log line containing an S3 value is redacted (test) (3) Every sensitive action in doc 05 §4 emits an audit event
- **Security acceptance (T-005):** (S1) Redaction is driven by the classification register: S2 redacted, S3 and E/K/H never emitted; test feeds every register column through the logger [TM-OBS-01] (S2) Log inventory per layer in the package README (ASVS V16.1.1)
- **Tests:** Redaction unit tests | Trace propagation integration test
- **Files likely affected:** `packages/observability/src/*`
- **Why this model:** Opus sets the event and redaction model; Sonnet implements.
- **Unblocks:** T-106, T-107, T-112, T-210, T-512

### T-106 — LLM gateway

- **Model:** Opus 5.5 · **Size:** L · **Priority:** CRITICAL · **Lane:** P (Platform)
- **Depends on:** T-101, T-105
- **Blocked by decisions:** —
- **Hot files / collision group:** `packages/llm-gateway`
- **Delivers:** Doc 04 §8 in full: route registry with Zod output schemas, prompt files with content hashes, routing table by route (Sonnet 5.5 and Opus 5.5 only, per D-08) with effort and max tokens, Anthropic SDK with structured outputs, refusal handling and fallbacks, prompt caching, response cache for deterministic routes, per-user and per-route budgets (fail closed), `never_llm` field guard, ledger rows, record/replay/live modes (replay default in CI), untrusted-text delimiting helper.
- **Acceptance criteria:** (1) No other package can import the model SDK (Semgrep) (2) Over-budget call throws a typed error and writes a ledger row (3) Replay mode serves fixtures deterministically; live mode requires an explicit flag (4) Passing an S3-class field is rejected
- **Security acceptance (T-005):** (S1) Gateway input guard rejects every register column flagged N; a generated test tries each one against each route [TM-LLM-02] (S2) Cross-user response cache only for routes whose declared inputs are all S0 [TM-LLM-05] (S3) Each route that reads U-flagged text has an injection test set in evals with zero tolerated side effects or schema escapes [TM-LLM-01]
- **Tests:** Unit tests per gateway concern | Golden replay test for a sample route
- **Files likely affected:** `packages/llm-gateway/src/*`, `packages/llm-gateway/prompts/*`
- **Why this model:** Cost, safety and testability chokepoint for every AI feature.
- **Unblocks:** T-113, T-203, T-205, T-209, T-306, T-308, T-502, T-607

### T-107 — Application state machine and durable workflows

- **Model:** Opus 5.5 · **Size:** L · **Priority:** CRITICAL · **Lane:** P (Platform)
- **Depends on:** T-101, T-105
- **Blocked by decisions:** —
- **Hot files / collision group:** `packages/core/state-machine`
- **Delivers:** Typed state machine (doc 04 §4) with `transition(app, event, actor)` validating edges, writing application_events and enqueuing outbox side effects in one transaction; workflow engine per D-06 with idempotency keys, retries with backoff, human waits (needs_you), timeouts (ghosted), and a DB trigger rejecting direct state writes.
- **Acceptance criteria:** (1) Invalid transitions throw and are tested exhaustively (2) Direct UPDATE of applications.state fails (3) A worker crash mid-step resumes without duplicate side effects
- **Security acceptance (T-005):** (S1) Workflow and outbox payloads are Zod schemas of ids and enums only; a test scans DBOS tables after a full run for register-classified S2/S3 values [TM-DB-06]
- **Tests:** Exhaustive transition table tests | Crash-resume integration test
- **Files likely affected:** `packages/core/src/state-machine/*`, `apps/workers/src/workflows/*`, `packages/db/src/outbox.ts`
- **Why this model:** Durable engine and invariant carrier.
- **Unblocks:** T-301, T-405, T-410, T-411, T-509, T-607

### T-108 — API service skeleton and typed client

- **Model:** Opus 5.5 design → Sonnet 5.5 impl (Opus review) · **Size:** M · **Priority:** HIGH · **Lane:** P (Platform)
- **Depends on:** T-002
- **Blocked by decisions:** —
- **Hot files / collision group:** `apps/api/core`
- **Delivers:** Fastify app with Zod type provider, OpenAPI generation, typed client package for web and extension, error model, request ids, body limits, rate limiting, security headers, default-deny route registration that requires an ownership check declaration, health and readiness endpoints.
- **Acceptance criteria:** (1) A route without an authz declaration fails to register (2) OpenAPI and client regenerate in CI with no diff (3) Oversized bodies rejected
- **Security acceptance (T-005):** (S1) Authorization matrix test generated from the route table: every route x (owner, other user, anonymous, extension token) [TM-API-01] (S2) Request schemas are strict (unknown keys rejected); response schemas strip undeclared fields [TM-API-02] (S3) No S2/S3 fields in paths or query strings; Cache-Control: no-store on all API responses; TRACE returns 405; OpenAPI UI disabled in prod (S4) trustProxy limited to the ALB hop; duplicate scalar query params rejected (ASVS V15.3.4, V15.3.7)
- **Tests:** Contract tests | Authorization matrix generator
- **Files likely affected:** `apps/api/src/*`, `packages/contracts/src/*`
- **Why this model:** Opus defines the route/authz contract; Sonnet builds it.
- **Unblocks:** T-103, T-109, T-110, T-202

### T-109 — File storage service with malware scanning

- **Model:** Sonnet 5.5 (Opus review) · **Size:** M · **Priority:** HIGH · **Lane:** P (Platform)
- **Depends on:** T-104, T-108
- **Blocked by decisions:** —
- **Hot files / collision group:** `apps/api/files`
- **Delivers:** Signed upload URLs with size and type limits, magic-byte sniffing, malware scan before a file becomes usable, quarantine bucket, signed download URLs after ownership check, lifecycle rules for traces.
- **Acceptance criteria:** (1) EICAR test file is quarantined (2) Mismatched extension/content type rejected (3) Another user's object cannot be fetched
- **Security acceptance (T-005):** (S1) Upload policy per purpose documented (types, extensions, max size, max unpacked size, max entries for DOCX) (ASVS V5.1.1) (S2) SVG and HTML uploads rejected; downloads served as attachments from the separate files hostname [TM-FIL-03] (S3) Objects for S3 purposes (traces, exports, snapshots) encrypted with the user DEK before upload [TM-RUN-04]
- **Tests:** Integration tests with the local S3 emulator
- **Files likely affected:** `apps/api/src/files/*`, `apps/workers/src/scan/*`
- **Why this model:** Bounded service; Opus review because it touches crypto/storage boundaries.
- **Unblocks:** T-203, T-602

### T-110 — Web app shell and design system

- **Model:** Sonnet 5.5 · **Size:** M · **Priority:** HIGH · **Lane:** U (User-facing UI)
- **Depends on:** T-108
- **Blocked by decisions:** —
- **Hot files / collision group:** `apps/web/layout`
- **Delivers:** Next.js App Router shell with the doc 07 §2 navigation, auth-guarded layout, design tokens and core components (Radix/shadcn based) in packages/ui, empty/loading/error states, strict CSP with nonces, WCAG 2.2 AA checks.
- **Acceptance criteria:** (1) axe checks pass on every shell page (2) CSP has no unsafe-inline (3) Navigation matches doc 07 §2
- **Security acceptance (T-005):** (S1) No third-party scripts or trackers; Sentry browser SDK with PII scrubbing keyed on the register [TM-WEB-05] (S2) No S2/S3 values in localStorage, sessionStorage or IndexedDB; logout clears client caches [TM-WEB-04]
- **Tests:** Playwright smoke + axe | Component tests
- **Files likely affected:** `apps/web/app/**`, `packages/ui/src/**`
- **Why this model:** Isolated UI work.
- **Unblocks:** T-312, T-412, T-505

### T-111 — Typed config and feature flags

- **Model:** Sonnet 5.5 · **Size:** S · **Priority:** MEDIUM · **Lane:** P (Platform)
- **Depends on:** T-101
- **Blocked by decisions:** —
- **Hot files / collision group:** `packages/config`
- **Delivers:** Zod-validated environment config loaded once at startup, feature_flags table with per-user overrides, flag checks usable from API, workers and web.
- **Acceptance criteria:** (1) Startup fails on a missing required variable (2) Flags evaluate per user
- **Security acceptance (T-005):** (S1) Config schema rejects debug or test flags when ENV=prod; fixture servers and dev routes are excluded from prod builds (test) (ASVS V13.4.2, V15.2.3)
- **Tests:** Unit tests
- **Files likely affected:** `packages/config/src/*`
- **Why this model:** Bounded utility.

### T-112 — Observability wiring, dashboards and alerts

- **Model:** Sonnet 5.5 · **Size:** S · **Priority:** MEDIUM · **Lane:** P (Platform)
- **Depends on:** T-105, T-006
- **Blocked by decisions:** —
- **Hot files / collision group:** `infra/observability`
- **Delivers:** Exporters to the chosen backend, Sentry for web/API/workers/extension, dashboards (API latency, worker queue depth, LLM cost per route and per user, application funnel), alerts (error rate, budget burn, queue stuck).
- **Acceptance criteria:** (1) LLM cost per route visible daily (2) Alert fires in a staged failure test
- **Security acceptance (T-005):** (S1) Alerts on: authz-denial spikes, RLS errors, never_llm guard hits, guard refusals, LLM budget burn, cap-ceiling hits [AB-01, TM-LLM-04]
- **Tests:** Smoke test emits a trace visible in the backend
- **Files likely affected:** `infra/observability/*`, `packages/observability/src/exporters.ts`
- **Why this model:** Configuration work.

### T-113 — LLM evaluation harness

- **Model:** Opus 5.5 design → Sonnet 5.5 impl · **Size:** M · **Priority:** HIGH · **Lane:** P (Platform)
- **Depends on:** T-106
- **Blocked by decisions:** —
- **Hot files / collision group:** `evals`
- **Delivers:** Offline eval runner over datasets in /fixtures/evals, graders (schema, provenance, banned phrases, rubric via model), score history, cost caps, nightly job on live models, PR job in replay mode; threshold gates per route.
- **Acceptance criteria:** (1) Each LLM route has a dataset and a passing threshold (2) A prompt change that lowers a score below threshold fails the nightly gate
- **Security acceptance (T-005):** (S1) Injection and abuse eval sets per route (hidden instructions in job text, emails and profile fields) gate prompt changes [TM-LLM-01, AB-10]
- **Tests:** Harness self-tests
- **Files likely affected:** `packages/evals/src/*`, `fixtures/evals/**`
- **Why this model:** Opus designs graders and thresholds; Sonnet implements runner.
- **Unblocks:** T-502


---

# W2 — Profile, onboarding and answers

### T-201 — Pre-seeded title catalog

- **Model:** Sonnet 5.5 · **Size:** M · **Priority:** HIGH · **Lane:** D (Data & discovery)
- **Depends on:** T-101
- **Blocked by decisions:** —
- **Hot files / collision group:** `packages/db/seed/titles`
- **Delivers:** Import O*NET 31.1 job_titles (54,295) and reported titles with attribution, curated modern overlay for the launch market (D-14), title families, seniority vocabulary and IC/manager tracks, synonyms, pg_trgm search with ranking, attribution page.
- **Acceptance criteria:** (1) Search for 'staff ml eng' returns Staff Machine Learning Engineer first (2) Every title maps to a title family (3) O*NET attribution displayed per licence
- **Tests:** Search relevance test set (50 queries)
- **Files likely affected:** `packages/db/seed/titles/*`, `apps/api/src/catalog/*`
- **Why this model:** Data import and search; bounded.
- **Unblocks:** T-207, T-208, T-306, T-992

### T-202 — Profiles (personas) with inheritance

- **Model:** Opus 5.5 design → Sonnet 5.5 impl (Opus review) · **Size:** M · **Priority:** HIGH · **Lane:** U (User-facing UI)
- **Depends on:** T-101, T-102, T-108
- **Blocked by decisions:** —
- **Hot files / collision group:** `apps/api/profiles`
- **Delivers:** Profiles API and model per D-12: titles, seniority, resume variants, targets, autonomy, caps, answer overrides; a single resolver `resolveForProfile(user, profile, key)` implementing inheritance; duplicate-profile; cross-profile company dedupe rule.
- **Acceptance criteria:** (1) Resolver precedence tested for every answer intent class (2) Same company not applied to from two profiles within 7 days
- **Security acceptance (T-005):** (S1) Hard ceilings are per user summed across profiles; duplicating a profile cannot raise the total [AB-01] (S2) Legal name and contact come from the account, not the profile [AB-07]
- **Tests:** Unit tests for resolver | API integration tests
- **Files likely affected:** `packages/core/src/profiles/*`, `apps/api/src/profiles/*`
- **Why this model:** Inheritance rules are a design call; implementation is CRUD.
- **Unblocks:** T-204, T-208, T-309, T-404, T-501

### T-203 — Resume ingestion into experience facts

- **Model:** Opus 5.5 design → Sonnet 5.5 impl (Opus review) · **Size:** L · **Priority:** CRITICAL · **Lane:** D (Data & discovery)
- **Depends on:** T-106, T-109
- **Blocked by decisions:** —
- **Hot files / collision group:** `apps/workers/resume`
- **Delivers:** Sandboxed extraction (PDF text via pdf.js, DOCX via mammoth) with no network, `parseResume` gateway route producing roles and atomic facts with source spans, dedupe, user review UI data, never-use flags, re-import merges without duplicating.
- **Acceptance criteria:** (1) Every fact has a source span into the original text (2) Golden set of 30 resumes parses with ≥ 95% role accuracy (3) Parsing worker has no network egress
- **Security acceptance (T-005):** (S1) Parser runs with no network, no AWS credentials, read-only FS, CPU/memory/time limits; XML external entities disabled [TM-FIL-01] (S2) Resume name that differs from the account legal name is flagged for the user [AB-07]
- **Tests:** Golden replay tests | Sandbox egress test
- **Files likely affected:** `apps/workers/src/resume/*`, `packages/llm-gateway/prompts/parseResume.md`, `apps/api/src/experience/*`
- **Why this model:** Opus designs the fact schema and provenance; Sonnet builds the pipeline.
- **Unblocks:** T-208, T-401, T-605

### T-204 — Targets and preferences

- **Model:** Sonnet 5.5 · **Size:** M · **Priority:** HIGH · **Lane:** U (User-facing UI)
- **Depends on:** T-202
- **Blocked by decisions:** —
- **Hot files / collision group:** `apps/api/preferences`
- **Delivers:** Preferences per profile: comp floor/target with currency and base vs total, locations with radius, remote/hybrid/on-site, relocation, company size, industries, excluded companies, visa needs, start date, caps; geocoding of locations.
- **Acceptance criteria:** (1) Preferences validate and round-trip (2) Excluded companies match by normalized company id
- **Tests:** API tests | Unit tests for location parsing
- **Files likely affected:** `apps/api/src/preferences/*`, `packages/contracts/src/preferences.ts`
- **Why this model:** Well-specified CRUD.
- **Unblocks:** T-208, T-309

### T-205 — Question Intent Library

- **Model:** Opus 5.5 · **Size:** L · **Priority:** CRITICAL · **Lane:** D (Data & discovery)
- **Depends on:** T-101, T-106
- **Blocked by decisions:** —
- **Hot files / collision group:** `packages/intents`
- **Delivers:** Canonical intent taxonomy (doc 04 §7) with risk class, answer type, inheritance rule and exemplars; lexicon; matcher pipeline (lexicon → embeddings → Sonnet 5.5 at low effort → unknown) with thresholds; observation logging; review queue for new exemplars; seed from Greenhouse questions payloads of 500 real postings (public data).
- **Acceptance criteria:** (1) ≥ 97% accuracy and 0 risky-intent false matches on a 1,000-question labelled set (2) Risky intents only resolve to stored user answers (3) Unknown questions produce needs-you items
- **Security acceptance (T-005):** (S1) Global exemplars and mappings change only after review or confirmation by k >= 5 distinct established accounts; risky intents never auto-promoted [AB-16]
- **Tests:** Labelled evaluation set in CI (replay)
- **Files likely affected:** `packages/intents/src/*`, `fixtures/evals/intents/*`
- **Why this model:** The heart of answer reuse; a wrong match puts a false answer on a real application.
- **Unblocks:** T-206, T-207, T-310, T-404

### T-206 — Universal answer bank (standard questions)

- **Model:** Sonnet 5.5 (Opus review) · **Size:** M · **Priority:** HIGH · **Lane:** U (User-facing UI)
- **Depends on:** T-205, T-104
- **Blocked by decisions:** —
- **Hot files / collision group:** `apps/web/answers`
- **Delivers:** Screens and API for the standard questions in doc 07 §1 step 4, voluntary self-ID screen where each answer must be chosen (no pre-selected default; 'I don't wish to answer' offered) with explanations, encryption of S3-class answers, audit on view/change.
- **Acceptance criteria:** (1) EEO/veteran/disability stored encrypted; onboarding cannot complete until each is answered (decline allowed); no option pre-selected (2) Every answer maps to an intent
- **Security acceptance (T-005):** (S1) Viewing S3 answers requires step-up and writes an audit event; S3 answers are never returned in list endpoints [AB-15]
- **Tests:** Playwright flow | Encryption integration test
- **Files likely affected:** `apps/web/app/answers/*`, `apps/api/src/answers/*`
- **Why this model:** UI + CRUD; Opus review for encrypted fields.
- **Unblocks:** T-208

### T-207 — Title-family question packs

- **Model:** Sonnet 5.5 · **Size:** M · **Priority:** HIGH · **Lane:** D (Data & discovery)
- **Depends on:** T-205, T-201
- **Blocked by decisions:** —
- **Hot files / collision group:** `packages/intents/packs`
- **Delivers:** Question packs for the top 40 title families in the launch market (10–20 questions each), mapped to intents, with answer types and help text; research notes on common screener questions per family.
- **Acceptance criteria:** (1) Each pack question maps to an intent with an exemplar (2) Packs cover ≥ 80% of non-standard questions seen in the T-205 seed set for those families
- **Tests:** Coverage report test
- **Files likely affected:** `packages/intents/packs/*.yaml`
- **Why this model:** Content plus mapping, bounded.
- **Unblocks:** T-208

### T-208 — Onboarding flow

- **Model:** Sonnet 5.5 · **Size:** L · **Priority:** HIGH · **Lane:** U (User-facing UI)
- **Depends on:** T-201, T-202, T-203, T-204, T-206, T-207, T-103
- **Blocked by decisions:** —
- **Hot files / collision group:** `apps/web/onboarding`
- **Delivers:** Resumable stepper per doc 07 §1 (titles → profile → resume → fact review → standard questions → title pack → targets → autonomy → inbox setup → extension → first results) with progress saving and analytics events.
- **Acceptance criteria:** (1) A new user completes onboarding in under 15 minutes on the happy path (usability check) (2) Leaving and returning resumes at the same step
- **Tests:** Playwright end-to-end onboarding
- **Files likely affected:** `apps/web/app/onboarding/**`
- **Why this model:** UI composition of finished services.

### T-209 — Voice profile and banned phrases

- **Model:** Sonnet 5.5 · **Size:** S · **Priority:** MEDIUM · **Lane:** D (Data & discovery)
- **Depends on:** T-106
- **Blocked by decisions:** —
- **Hot files / collision group:** `apps/api/voice`
- **Delivers:** Optional writing samples, extracted style features, user-editable banned phrase list on top of the global list.
- **Acceptance criteria:** (1) Voice features stored and used by tailoring prompts
- **Tests:** Unit tests
- **Files likely affected:** `apps/api/src/voice/*`
- **Why this model:** Small bounded feature.
- **Unblocks:** T-401

### T-210 — Data export and account deletion

- **Model:** Opus 5.5 design → Sonnet 5.5 impl (Opus review) · **Size:** M · **Priority:** HIGH · **Lane:** S (Security)
- **Depends on:** T-104, T-105
- **Blocked by decisions:** —
- **Hot files / collision group:** `apps/api/privacy`
- **Delivers:** Self-serve export (JSON + files) and deletion with step-up MFA, 30-day deletion workflow with crypto-shred, retention jobs per D-16, consent records.
- **Acceptance criteria:** (1) Export contains every user-owned table (2) After deletion no row or object for the user remains and backups are unreadable (DEK destroyed)
- **Security acceptance (T-005):** (S1) Export archive delivered by a 10-minute signed URL after step-up; export contains only the user's own records (no job corpus, no other users' data) [AB-03, AB-15] (S2) Retention jobs implement every retention rule in data-classification.md (test per table)
- **Tests:** Integration: full lifecycle
- **Files likely affected:** `apps/api/src/privacy/*`, `apps/workers/src/retention/*`
- **Why this model:** Opus designs completeness and shredding; Sonnet implements.
- **Unblocks:** T-510


---

# W3 — Discovery and matching

### T-301 — Source connector framework and URL resolver

- **Model:** Opus 5.5 · **Size:** M · **Priority:** CRITICAL · **Lane:** D (Data & discovery)
- **Depends on:** T-107, T-101
- **Blocked by decisions:** —
- **Hot files / collision group:** `packages/sources/core`
- **Delivers:** Connector interface (list/fetch/normalize), per-source terms flags stored on jobs, politeness (per-host concurrency, backoff, ETag/If-Modified-Since, robots.txt for crawls), SSRF-safe fetcher, scheduler, and a resolver that maps any job URL (incl. saved LinkedIn URLs, without fetching LinkedIn) to a canonical ATS posting.
- **Acceptance criteria:** (1) Fetcher refuses private IP ranges and non-https (2) Per-host rate never exceeded under load test (3) Terms flags present on every job row
- **Security acceptance (T-005):** (S1) Fetcher refuses non-https, non-443/80 ports, private, loopback, link-local, CGNAT and metadata ranges after DNS resolution; redirects re-validated per hop, max 3 [TM-DSC-01, AB-04] (S2) Response size and time caps; decompression-bomb test [TM-DSC-03]
- **Tests:** Recorded-HTTP (HAR) tests | SSRF negative tests
- **Files likely affected:** `packages/sources/src/core/*`
- **Why this model:** Network-facing, legal-terms-carrying framework.
- **Unblocks:** T-302, T-303, T-304, T-305

### T-302 — Greenhouse, Lever and Ashby board connectors

- **Model:** Sonnet 5.5 · **Size:** M · **Priority:** CRITICAL · **Lane:** D (Data & discovery)
- **Depends on:** T-301
- **Blocked by decisions:** —
- **Hot files / collision group:** `packages/sources/ats`
- **Delivers:** Connectors per doc 02 R-1 including Greenhouse questions=true and pay_transparency, Lever JSON/HTML quirk, Ashby compensation; FormSchema capture where the API offers it.
- **Acceptance criteria:** (1) HAR-replayed boards normalize with all fields (2) Greenhouse form questions stored as FormSchema
- **Tests:** HAR replay tests per ATS
- **Files likely affected:** `packages/sources/src/ats/{greenhouse,lever,ashby}.ts`
- **Why this model:** Bounded against a framework.
- **Unblocks:** T-306, T-1023

### T-303 — SmartRecruiters, Recruitee and Workable connectors

- **Model:** Sonnet 5.5 · **Size:** M · **Priority:** MEDIUM · **Lane:** D (Data & discovery)
- **Depends on:** T-301
- **Blocked by decisions:** —
- **Hot files / collision group:** `packages/sources/ats`
- **Delivers:** Connectors with the pagination and error quirks in doc 02 R-1.
- **Acceptance criteria:** (1) HAR replay tests pass (2) Unknown-company responses handled
- **Tests:** HAR replay tests
- **Files likely affected:** `packages/sources/src/ats/{smartrecruiters,recruitee,workable}.ts`
- **Why this model:** Bounded.

### T-304 — Company registry, seeding and board health

- **Model:** Sonnet 5.5 · **Size:** M · **Priority:** HIGH · **Lane:** D (Data & discovery)
- **Depends on:** T-301
- **Blocked by decisions:** —
- **Hot files / collision group:** `packages/sources/registry`
- **Delivers:** Import the CC BY ATS directory (attribution), JSON-LD JobPosting crawler that discovers boards from company career pages, user-added companies, board health checks and retirement.
- **Acceptance criteria:** (1) ≥ 9,000 boards seeded with health status (2) Crawler respects robots.txt and rate limits
- **Security acceptance (T-005):** (S1) User-added boards are validated (known ATS or JobPosting JSON-LD) and limited per user; per-host limits are global across users [AB-04]
- **Tests:** HAR tests for crawler
- **Files likely affected:** `packages/sources/src/registry/*`
- **Why this model:** Bounded data work.

### T-305 — Aggregator connectors (licence-gated)

- **Model:** Sonnet 5.5 · **Size:** M · **Priority:** MEDIUM · **Lane:** D (Data & discovery)
- **Depends on:** T-301
- **Blocked by decisions:** —
- **Hot files / collision group:** `packages/sources/aggregators`
- **Delivers:** HN Who's Hiring (Algolia), The Muse, Arbeitnow at launch; USAJOBS and Adzuna behind flags until licence checks pass; attribution rendering per terms.
- **Acceptance criteria:** (1) Each connector honours its terms flags (attribution, call limits) (2) Flagged sources off by default
- **Tests:** HAR replay tests
- **Files likely affected:** `packages/sources/src/aggregators/*`
- **Why this model:** Bounded.

### T-306 — Job normalization and enrichment

- **Model:** Opus 5.5 design → Sonnet 5.5 impl (Opus review) · **Size:** L · **Priority:** CRITICAL · **Lane:** D (Data & discovery)
- **Depends on:** T-302, T-106, T-201
- **Blocked by decisions:** —
- **Hot files / collision group:** `apps/workers/enrich`
- **Delivers:** Common job schema; title → catalog mapping; seniority inference; location parsing and geocoding; remote type; salary normalization; requirements and knockout extraction via Sonnet 5.5 low-effort routes, cached once per job content hash and shared across users.
- **Acceptance criteria:** (1) Enrichment runs once per job version (cache hit on re-run) (2) Knockout extraction recall ≥ 95% on labelled set (citizenship, clearance, licence, on-site)
- **Tests:** Golden replay tests | Labelled eval set
- **Files likely affected:** `apps/workers/src/enrich/*`, `packages/llm-gateway/prompts/extract*.md`
- **Why this model:** Opus designs schemas and evals; Sonnet implements.
- **Unblocks:** T-307, T-308, T-401

### T-307 — Dedupe, freshness and ghost-job heuristics

- **Model:** Sonnet 5.5 · **Size:** M · **Priority:** HIGH · **Lane:** D (Data & discovery)
- **Depends on:** T-306
- **Blocked by decisions:** —
- **Hot files / collision group:** `apps/workers/dedupe`
- **Delivers:** Fingerprinting (company + normalized title + location + description simhash), repost detection, closed detection on refresh, ghost-risk score.
- **Acceptance criteria:** (1) Duplicate rate on a labelled set ≤ 2% false merges (2) Closed jobs leave queues within one refresh
- **Security acceptance (T-005):** (S1) Apply URLs must resolve to a known ATS host or the company's own domain; scam/ghost heuristics with a user report path [TM-DSC-02]
- **Tests:** Unit + labelled set
- **Files likely affected:** `apps/workers/src/dedupe/*`
- **Why this model:** Bounded algorithms.

### T-308 — Embeddings and vector index

- **Model:** Sonnet 5.5 · **Size:** S · **Priority:** HIGH · **Lane:** D (Data & discovery)
- **Depends on:** T-106, T-306
- **Blocked by decisions:** —
- **Hot files / collision group:** `packages/db/vector`
- **Delivers:** Embedding route through the gateway (D-09), batch embedding of jobs and facts, pgvector HNSW indexes, re-embed on content change.
- **Acceptance criteria:** (1) Vector recall query p95 < 50 ms on 500k jobs (benchmark)
- **Tests:** Benchmark test
- **Files likely affected:** `apps/workers/src/embed/*`, `packages/db/src/vector.ts`
- **Why this model:** Bounded.
- **Unblocks:** T-309

### T-309 — Fit scoring and application strength

- **Model:** Opus 5.5 · **Size:** L · **Priority:** CRITICAL · **Lane:** D (Data & discovery)
- **Depends on:** T-308, T-202, T-204
- **Blocked by decisions:** —
- **Hot files / collision group:** `packages/core/scoring`
- **Delivers:** Doc 04 §10: hard filters, knockouts, vector recall, feature scores, Sonnet 5.5 low-effort rerank of the top 20 only with written reason, calibrated 0–100, versioned weights; application-strength formula; explanations stored per match.
- **Acceptance criteria:** (1) Every score has stored components and a reason (2) Knockouts always zero the score (3) Calibration: on a labelled set, users' 'good fit' labels correlate ≥ 0.6 with score
- **Tests:** Unit tests per component | Labelled ranking eval
- **Files likely affected:** `packages/core/src/scoring/*`, `apps/workers/src/match/*`
- **Why this model:** Core product judgment with explainability; Opus.
- **Unblocks:** T-310, T-604

### T-310 — Lane policy engine (Auto / One-tap / Manual)

- **Model:** Opus 5.5 · **Size:** M · **Priority:** CRITICAL · **Lane:** A (Apply engine)
- **Depends on:** T-205, T-309
- **Blocked by decisions:** —
- **Hot files / collision group:** `packages/core/policy`
- **Delivers:** Pure `classify()` per doc 04 §5 with user-visible reasons and policy version; re-evaluated at submit time by SubmitGate.
- **Acceptance criteria:** (1) Exhaustive table tests over every rule (2) Auto lane impossible when any risky intent lacks a confirmed answer (3) Policy version stored on every match
- **Security acceptance (T-005):** (S1) Policy errors or missing inputs fail closed to Manual (ASVS V16.5.3)
- **Tests:** Property-based tests
- **Files likely affected:** `packages/core/src/policy/*`
- **Why this model:** Decides what is submitted without a human; Opus.
- **Unblocks:** T-311, T-409

### T-311 — Ranked queue and caps

- **Model:** Sonnet 5.5 (Opus review) · **Size:** M · **Priority:** HIGH · **Lane:** A (Apply engine)
- **Depends on:** T-310
- **Blocked by decisions:** —
- **Hot files / collision group:** `apps/api/queue`
- **Delivers:** Per-profile queue ordered by strength, daily/weekly caps enforced server-side, per-company diversity limit, skip reasons captured for tuning.
- **Acceptance criteria:** (1) Caps cannot be exceeded by concurrent requests (test) (2) Queue API p95 < 300 ms
- **Security acceptance (T-005):** (S1) Hard ceilings independent of plan and profile count, enforced in the same transaction as the cap decrement (concurrency test) [AB-01] (S2) Same company at most once per 7 days across profiles; per-board daily limit; fit-threshold floor
- **Tests:** Concurrency test | API tests
- **Files likely affected:** `apps/api/src/queue/*`
- **Why this model:** Bounded; review because it gates submissions.
- **Unblocks:** T-312, T-508

### T-312 — Jobs feed UI with lanes

- **Model:** Sonnet 5.5 · **Size:** M · **Priority:** HIGH · **Lane:** U (User-facing UI)
- **Depends on:** T-311, T-110
- **Blocked by decisions:** —
- **Hot files / collision group:** `apps/web/jobs`
- **Delivers:** Doc 07 Jobs section: per-profile feed with Auto/One-tap/Manual tabs, fit and reasons, knockouts, ghost badge, save/skip with reason.
- **Acceptance criteria:** (1) axe passes (2) Lane reasons visible on every card
- **Tests:** Playwright
- **Files likely affected:** `apps/web/app/jobs/**`
- **Why this model:** UI.


---

# W4 — Tailoring and applying

### T-401 — Tailoring pipeline with provenance validator

- **Model:** Opus 5.5 · **Size:** L · **Priority:** CRITICAL · **Lane:** A (Apply engine)
- **Depends on:** T-203, T-209, T-306
- **Blocked by decisions:** —
- **Hot files / collision group:** `packages/core/provenance`
- **Delivers:** Fact selection, `tailorResume` route (Sonnet 5.5), bullets with fact_ids, provenance validator (claims and numbers must exist in cited facts), banned phrases, date/title consistency, voice check, no keyword stuffing rule (posting terms only where a fact supports them).
- **Acceptance criteria:** (1) Golden set: 0 unsupported claims, 0 invented numbers (2) Validator rejects a planted fabricated bullet (3) Cost per tailoring < $0.05 in replay accounting
- **Security acceptance (T-005):** (S1) Profile and fact text is treated as data: an eval proves instructions planted in facts or voice samples do not change output structure or add claims [AB-05, AB-10]
- **Tests:** Golden tests | Validator unit tests incl. adversarial cases
- **Files likely affected:** `packages/core/src/provenance/*`, `apps/workers/src/tailor/*`
- **Why this model:** The honesty guarantee; Opus.
- **Unblocks:** T-402, T-403, T-404, T-412, T-601

### T-402 — Resume renderer (PDF and DOCX)

- **Model:** Sonnet 5.5 · **Size:** M · **Priority:** HIGH · **Lane:** A (Apply engine)
- **Depends on:** T-401
- **Blocked by decisions:** —
- **Hot files / collision group:** `apps/workers/render`
- **Delivers:** Single-column, text-based PDF and DOCX templates; content hash per artifact; round-trip parse test.
- **Acceptance criteria:** (1) Text extracted from our PDF matches source within tolerance (2) No tables or images in output
- **Tests:** Round-trip tests
- **Files likely affected:** `apps/workers/src/render/*`
- **Why this model:** Bounded.
- **Unblocks:** T-411

### T-403 — Cover letters

- **Model:** Sonnet 5.5 (Opus review) · **Size:** M · **Priority:** MEDIUM · **Lane:** A (Apply engine)
- **Depends on:** T-401
- **Blocked by decisions:** —
- **Hot files / collision group:** `apps/workers/cover`
- **Delivers:** Optional cover letters from facts and cited company facts, template approval on first use, provenance validation.
- **Acceptance criteria:** (1) First letter per profile requires approval (2) Unsupported claims rejected
- **Tests:** Golden tests
- **Files likely affected:** `apps/workers/src/cover/*`
- **Why this model:** Bounded on top of T-401; review for provenance use.

### T-404 — Form answer resolution and free-text answers

- **Model:** Opus 5.5 design → Sonnet 5.5 impl (Opus review) · **Size:** M · **Priority:** CRITICAL · **Lane:** A (Apply engine)
- **Depends on:** T-205, T-401, T-202
- **Blocked by decisions:** —
- **Hot files / collision group:** `packages/core/answers`
- **Delivers:** Resolver per doc 04 §7 (override → user → pack → compose from facts → needs-you), `answerFreeText` route with provenance and length limits, risky intents never composed.
- **Acceptance criteria:** (1) Risky intents never reach the compose step (test) (2) Composed answers carry fact ids
- **Tests:** Unit + golden
- **Files likely affected:** `packages/core/src/answers/*`
- **Why this model:** Opus defines resolution rules; Sonnet implements.
- **Unblocks:** T-405, T-410, T-412

### T-405 — ATS adapter framework and Greenhouse adapter

- **Model:** Opus 5.5 · **Size:** XL · **Priority:** CRITICAL · **Lane:** A (Apply engine)
- **Depends on:** T-007, T-008, T-404, T-107
- **Blocked by decisions:** —
- **Hot files / collision group:** `packages/ats-core`
- **Delivers:** Doc 04 §6: adapter interface, FormSchema, pure FillPlan, BrowserDriver abstraction (extension and Playwright), challenge detectors, SubmitGate integration, field signature cache, traces and screenshots; full Greenhouse adapter (API-first schema, DOM fallback).
- **Acceptance criteria:** (1) All Greenhouse fixture variants fill correctly (2) Any challenge variant aborts to needs-you without interacting (3) Same FillPlan executes in both drivers
- **Security acceptance (T-005):** (S1) Fill only fields in the reviewed FillPlan by signature; hidden or zero-size inputs never filled; S3 fields only on exact intent match [TM-EXT-02, TM-TLR-03] (S2) DOM-sourced FormSchemas carry no field values (test) [TM-EXT-05] (S3) S3 fields masked in screenshots and traces [TM-RUN-04]
- **Tests:** Fixture e2e for each variant | Pure plan unit tests
- **Files likely affected:** `packages/ats-core/src/*`, `packages/ats-adapters/src/greenhouse/*`
- **Why this model:** Framework every adapter and runtime depends on; safety-critical.
- **Unblocks:** T-406, T-407, T-408, T-409

### T-406 — Lever adapter

- **Model:** Sonnet 5.5 (Opus review) · **Size:** M · **Priority:** HIGH · **Lane:** A (Apply engine)
- **Depends on:** T-405
- **Blocked by decisions:** —
- **Hot files / collision group:** `packages/ats-adapters/lever`
- **Delivers:** Lever adapter against the framework.
- **Acceptance criteria:** (1) All Lever fixture variants pass
- **Tests:** Fixture e2e
- **Files likely affected:** `packages/ats-adapters/src/lever/*`
- **Why this model:** Pattern established by T-405.

### T-407 — Ashby adapter

- **Model:** Sonnet 5.5 (Opus review) · **Size:** M · **Priority:** HIGH · **Lane:** A (Apply engine)
- **Depends on:** T-405
- **Blocked by decisions:** —
- **Hot files / collision group:** `packages/ats-adapters/ashby`
- **Delivers:** Ashby adapter against the framework.
- **Acceptance criteria:** (1) All Ashby fixture variants pass
- **Tests:** Fixture e2e
- **Files likely affected:** `packages/ats-adapters/src/ashby/*`
- **Why this model:** Pattern established by T-405.

### T-408 — Browser extension (fill, review, user submits, save job)

- **Model:** Opus 5.5 design → Sonnet 5.5 impl (Opus review) · **Size:** L · **Priority:** CRITICAL · **Lane:** A (Apply engine)
- **Depends on:** T-405, T-103
- **Blocked by decisions:** —
- **Hot files / collision group:** `apps/extension`
- **Delivers:** MV3 extension (WXT): pairing, side panel, content scripts per supported ATS using the shared FillPlan, highlight of filled and missing fields, submission capture after the user clicks the site's Submit, outcome report, 'Save job' (URL + title only) on other sites; minimal permissions; no remote code.
- **Acceptance criteria:** (1) Extension never clicks submit in One-tap (2) Permissions limited to named ATS hosts + activeTab (3) Store-policy checklist passes (4) Dev builds cannot assist submission (T-008)
- **Security acceptance (T-005):** (S1) Background accepts messages only from its own content scripts on allowlisted hosts, Zod-validated; no externally_connectable [TM-EXT-01] (S2) Tokens only in chrome.storage.session; no S2/S3 persisted in extension storage (S3) No fill code path on LinkedIn, Indeed or Glassdoor hosts [AB-09] (S4) Releases built and uploaded by CI only; store account has 2FA [TM-EXT-04]
- **Tests:** Playwright with unpacked extension against fixtures
- **Files likely affected:** `apps/extension/**`
- **Why this model:** Opus designs the trust model; Sonnet builds.
- **Unblocks:** T-510, T-889, T-754

### T-409 — Auto lane cloud runner (off by default)

- **Model:** Opus 5.5 · **Size:** L · **Priority:** HIGH · **Lane:** A (Apply engine)
- **Depends on:** T-405, T-310, T-006
- **Blocked by decisions:** —
- **Hot files / collision group:** `apps/workers/auto-runner`
- **Delivers:** Isolated Playwright container per attempt, egress allowlist, no captcha services or stealth plugins, re-check of lane policy at submit, stop-on-challenge, per-user and per-board rate limits, traces; behind a flag with a go-live gate (100 fixture runs + 20 supervised real runs by cole on his own applications).
- **Acceptance criteria:** (1) Challenge variants always abort (2) Runner cannot submit outside prod (T-008) (3) Flag off by default for every user
- **Security acceptance (T-005):** (S1) One container per attempt with read-only FS, no AWS credentials beyond a one-time scoped token, egress only to the target ATS host [TM-RUN-02]
- **Tests:** Fixture e2e | Chaos tests (container kill mid-fill)
- **Files likely affected:** `apps/workers/src/auto-runner/*`, `infra/runner/*`
- **Why this model:** Unattended submission on a user's behalf; Opus.

### T-410 — Needs-you queue

- **Model:** Sonnet 5.5 · **Size:** M · **Priority:** HIGH · **Lane:** U (User-facing UI)
- **Depends on:** T-404, T-107
- **Blocked by decisions:** —
- **Hot files / collision group:** `apps/web/today`
- **Delivers:** Items with reason and context, suggested answers with provenance, save-to-bank or use-once, resolution resumes the workflow.
- **Acceptance criteria:** (1) Resolving an item resumes the paused application (2) Saved answers create intent observations
- **Tests:** Playwright + integration
- **Files likely affected:** `apps/web/app/today/*`, `apps/api/src/needs-you/*`
- **Why this model:** UI + CRUD.

### T-411 — Application snapshots and artifact history

- **Model:** Sonnet 5.5 (Opus review) · **Size:** M · **Priority:** HIGH · **Lane:** A (Apply engine)
- **Depends on:** T-107, T-402
- **Blocked by decisions:** —
- **Hot files / collision group:** `apps/api/applications`
- **Delivers:** Immutable snapshot of exactly what was submitted (resume hash, answers, cover letter, form schema version), viewable per application.
- **Acceptance criteria:** (1) Snapshots are immutable (DB constraint) (2) Every submitted application has one
- **Tests:** Integration tests
- **Files likely affected:** `apps/api/src/applications/*`
- **Why this model:** Bounded; review because it touches artifacts and events.
- **Unblocks:** T-505, T-507

### T-412 — Review and approve screen

- **Model:** Sonnet 5.5 · **Size:** M · **Priority:** HIGH · **Lane:** U (User-facing UI)
- **Depends on:** T-401, T-404, T-110
- **Blocked by decisions:** —
- **Hot files / collision group:** `apps/web/review`
- **Delivers:** Doc 07 §3 review screen with provenance hovers, edits that re-run validation, approve to One-tap / open in extension.
- **Acceptance criteria:** (1) Edited bullets re-validated (2) axe passes
- **Tests:** Playwright
- **Files likely affected:** `apps/web/app/review/**`
- **Why this model:** UI.


---

# W5 — Inbox, tracking, insights, billing and launch gate

### T-501 — Plus-address and Gmail filter generator (fallback for users who decline Gmail access)

- **Model:** Sonnet 5.5 · **Size:** M · **Priority:** MEDIUM · **Lane:** I (Inbox & insights)
- **Depends on:** T-202
- **Blocked by decisions:** —
- **Hot files / collision group:** `packages/inbox/filters`
- **Delivers:** Pure generator of mailFilters.xml from the user's plus address, maintained ATS sender-domain list and rejection phrase lexicon; setup guide; downloadable file.
- **Acceptance criteria:** (1) Generated XML imports in Gmail (manual check by cole) and validates against schema (2) Interview/assessment phrases never appear in the skip-inbox filter
- **Tests:** Snapshot + schema tests
- **Files likely affected:** `packages/inbox/src/filters/*`, `apps/web/app/inbox/*`
- **Why this model:** Pure, well-specified.
- **Unblocks:** T-503

### T-502 — Email classifier and evaluation set

- **Model:** Opus 5.5 · **Size:** L · **Priority:** CRITICAL · **Lane:** I (Inbox & insights)
- **Depends on:** T-106, T-113
- **Blocked by decisions:** —
- **Hot files / collision group:** `packages/inbox/classifier`
- **Delivers:** Categories (rejection, interview/scheduling, assessment/action, recruiter outreach, auto-ack, verification code, other); rules first, Sonnet 5.5 low-effort route only when rules can't decide; thresholds tuned so interview/assessment false-negatives ≈ 0; labelled set built from synthetic and consented samples; no bodies stored.
- **Acceptance criteria:** (1) 0 interview/assessment emails classified as rejection/auto-ack on the eval set (2) Verification codes never actioned (3) Low confidence leaves mail untouched
- **Security acceptance (T-005):** (S1) ATS-domain trust requires DMARC/DKIM pass in Authentication-Results [AB-12] (S2) Classifier route has no tools and enum-only output; injection set in the eval [TM-INB-04]
- **Tests:** Eval gate in CI (replay)
- **Files likely affected:** `packages/inbox/src/classifier/*`, `fixtures/evals/email/*`
- **Why this model:** Costly error class (burying an interview); Opus.
- **Unblocks:** T-503, T-504, T-506, T-507, T-1013

### T-503 — User-owned Apps Script triage (deferred; only if OAuth approval stalls)

- **Model:** Opus 5.5 design → Sonnet 5.5 impl (Opus review) · **Size:** L · **Priority:** LOW · **Lane:** I (Inbox & insights)
- **Depends on:** T-502, T-501
- **Blocked by decisions:** —
- **Hot files / collision group:** `apps/apps-script`
- **Delivers:** Template script installed into the user's own account; timer every 10 minutes; label/archive only; dry run; undo log in a user-owned sheet; optional consented classifier calls with minimized, redacted payload and signed requests; verification of how Google treats the unverified warning and per-copy user cap.
- **Acceptance criteria:** (1) Script never deletes or trashes (2) Undo restores every action (3) Payload contains no addresses or phone numbers (test)
- **Tests:** clasp-based unit tests with Gmail service mocks | Payload redaction tests
- **Files likely affected:** `apps/apps-script/**`, `apps/api/src/inbox/*`
- **Why this model:** Opus designs consent and data flow; Sonnet implements.

### T-504 — Gmail OAuth (gmail.modify) integration from day one

- **Model:** Opus 5.5 · **Size:** L · **Priority:** CRITICAL · **Lane:** I (Inbox & insights)
- **Depends on:** T-502, T-104, T-103
- **Blocked by decisions:** —
- **Hot files / collision group:** `apps/workers/gmail`
- **Delivers:** Per D-04 (cole chose full Gmail access now): Google OAuth with incremental consent for gmail.modify only, tokens encrypted with a separate KMS key, Gmail push (Pub/Sub watch) with history-based sync and polling fallback, server-side classification via T-502 storing no bodies, label/archive only with undo, dry-run mode, verification codes never touched, interview/assessment mail never leaves the inbox, user-visible activity log, revoke and purge on disconnect; capped at 100 users while unverified.
- **Acceptance criteria:** (1) Tokens encrypted with a separate key (2) No email body persisted anywhere, including logs and traces (test) (3) Disconnect revokes the token and purges derived data (4) Unverified-app cap of 100 users enforced
- **Security acceptance (T-005):** (S1) Pub/Sub push verified by OIDC token audience and issuer [TM-INB-06] (S2) Test asserts no body or subject text in DB, logs, traces, LLM ledger or Sentry events [TM-INB-02] (S3) One Gmail mailbox can be connected to one account only [AB-06]
- **Tests:** Integration with Gmail API mocks | Redaction and no-body persistence tests
- **Files likely affected:** `apps/workers/src/gmail/*`, `apps/api/src/inbox/*`
- **Why this model:** Restricted-scope data handling under an external audit; Opus.
- **Unblocks:** T-513, T-506, T-510, T-983

### T-513 — Google OAuth verification and CASA assessment

- **Model:** Opus 5.5 · **Size:** M · **Priority:** CRITICAL · **Lane:** S (Security)
- **Depends on:** T-504, T-005, T-006
- **Blocked by decisions:** —
- **Hot files / collision group:** `docs/security/casa`
- **Delivers:** Brand and domain verification, privacy policy with Google API Limited Use disclosure, scope justification and demo video, CASA assurance-level evidence pack (DAST/SAST scans, policies, data-flow diagrams), lab engagement and remediation, annual revalidation runbook. Since 2026-12-31 it gates only the Gmail connection, not the launch (ADR-0043).
- **Acceptance criteria:** (1) Google approves the restricted scope for production (2) Letter of Validation from an authorized lab on file (3) Revalidation reminder scheduled 11 months out
- **Tests:** n/a (external process); scan artifacts stored
- **Files likely affected:** `docs/security/casa/*`, `docs/legal/privacy-policy.md`
- **Why this model:** External security audit and policy commitments; Opus.
- **Unblocks:** T-510, T-1018

### T-505 — Applications pipeline dashboard

- **Model:** Sonnet 5.5 · **Size:** M · **Priority:** HIGH · **Lane:** U (User-facing UI)
- **Depends on:** T-411, T-110
- **Blocked by decisions:** —
- **Hot files / collision group:** `apps/web/applications`
- **Delivers:** Board and table views by state and profile, timeline per application, linked emails, strength breakdown.
- **Acceptance criteria:** (1) Every state in doc 04 §4 represented (2) axe passes
- **Tests:** Playwright
- **Files likely affected:** `apps/web/app/applications/**`
- **Why this model:** UI.
- **Unblocks:** T-506, T-511, T-1020

### T-506 — Interview action queue

- **Model:** Sonnet 5.5 · **Size:** M · **Priority:** HIGH · **Lane:** I (Inbox & insights)
- **Depends on:** T-502, T-504, T-505
- **Blocked by decisions:** —
- **Hot files / collision group:** `apps/web/interviews`
- **Delivers:** Interview-request events create queue items with extracted scheduling links (Calendly, GoodTime, Greenhouse scheduling) and deadlines; reminders.
- **Acceptance criteria:** (1) Scheduling links extracted on the labelled set ≥ 95%
- **Tests:** Unit + Playwright
- **Files likely affected:** `apps/web/app/interviews/*`, `apps/api/src/interviews/*`
- **Why this model:** Bounded.
- **Unblocks:** T-601, T-603

### T-507 — Outcome analytics and strategy recommendations

- **Model:** Opus 5.5 design → Sonnet 5.5 impl · **Size:** L · **Priority:** HIGH · **Lane:** I (Inbox & insights)
- **Depends on:** T-411, T-502
- **Blocked by decisions:** —
- **Hot files / collision group:** `packages/core/insights`
- **Delivers:** outcome_facts pipeline, beta-binomial rates with credible intervals, deterministic recommendation rules with apply buttons, weekly narrative constrained to computed numbers (validator).
- **Acceptance criteria:** (1) No recommendation shown with fewer than the minimum sample (2) Narrative numbers all appear in stats payload (validator test)
- **Tests:** Unit tests for statistics | Golden narrative tests
- **Files likely affected:** `packages/core/src/insights/*`, `apps/web/app/insights/**`
- **Why this model:** Opus designs the statistics and rule set; Sonnet builds.
- **Unblocks:** T-511

### T-508 — Billing, plans and usage metering

- **Model:** Opus 5.5 design → Sonnet 5.5 impl (Opus review) · **Size:** M · **Priority:** HIGH · **Lane:** P (Platform)
- **Depends on:** T-103, T-311
- **Blocked by decisions:** —
- **Hot files / collision group:** `apps/api/billing`
- **Delivers:** Stripe subscriptions and Meters, entitlements, server-side caps tied to plan, verified idempotent webhooks, COGS report from the LLM ledger to set pricing.
- **Acceptance criteria:** (1) Webhook signature verified; replay is idempotent (2) Entitlements enforced server-side
- **Security acceptance (T-005):** (S1) One active subscription per payment fingerprint; entitlements recomputed from Stripe state, never from client input [AB-06, TM-BIL-01]
- **Tests:** Stripe test-mode integration tests
- **Files likely affected:** `apps/api/src/billing/*`
- **Why this model:** Money and entitlements; Opus design.
- **Unblocks:** T-510, T-993

### T-509 — Notifications

- **Model:** Sonnet 5.5 · **Size:** M · **Priority:** MEDIUM · **Lane:** P (Platform)
- **Depends on:** T-107
- **Blocked by decisions:** —
- **Hot files / collision group:** `apps/workers/notify`
- **Delivers:** Email and web-push digests, needs-you alerts, interview alerts, all via the outbox; user preferences and quiet hours.
- **Acceptance criteria:** (1) No duplicate notifications under retries
- **Security acceptance (T-005):** (S1) No S2/S3 values in email or push bodies; header values reject CR/LF (ASVS V1.3.11)
- **Tests:** Integration
- **Files likely affected:** `apps/workers/src/notify/*`
- **Why this model:** Bounded.

### T-510 — Launch security and compliance gate

- **Model:** Opus 5.5 · **Size:** M · **Priority:** CRITICAL · **Lane:** S (Security)
- **Depends on:** T-408, T-504, T-513, T-508, T-210
- **Blocked by decisions:** —
- **Hot files / collision group:** `docs/security`
- **Delivers:** ASVS L2 verification against T-005's map, external penetration test, privacy policy and ToS through legal review, subprocessor list, incident response runbook, backup restore drill, ATS and aggregator terms review sign-off. Google's approval is no longer a condition of the launch (ADR-0043, T-1018).
- **Acceptance criteria:** (1) All ASVS L2 items pass or have accepted exceptions signed by cole (2) Pen-test highs and criticals fixed (3) Restore drill under RTO
- **Security acceptance (T-005):** (S1) Verification runs against docs/security/asvs-map.md; provider-evidence rows have the auth provider's and AWS's reports filed (S2) Threat model and abuse cases re-reviewed; any new residual risk rated High has an owner and date
- **Tests:** n/a (gate)
- **Files likely affected:** `docs/security/launch-gate.md`
- **Why this model:** Go/no-go judgment; Opus.

### T-511 — Today (home) action dashboard

- **Model:** Sonnet 5.5 · **Size:** M · **Priority:** MEDIUM · **Lane:** U (User-facing UI)
- **Depends on:** T-505, T-507
- **Blocked by decisions:** —
- **Hot files / collision group:** `apps/web/today`
- **Delivers:** Doc 07 Today: needs-you, One-tap ready, interviews to schedule, follow-ups due, insight card.
- **Acceptance criteria:** (1) Empty, loading and error states designed (2) axe passes
- **Tests:** Playwright
- **Files likely affected:** `apps/web/app/(home)/**`
- **Why this model:** UI.

### T-512 — Support console with consented, audited access

- **Model:** Opus 5.5 design → Sonnet 5.5 impl (Opus review) · **Size:** M · **Priority:** MEDIUM · **Lane:** S (Security)
- **Depends on:** T-103, T-105
- **Blocked by decisions:** —
- **Hot files / collision group:** `apps/admin`
- **Delivers:** Admin app with no standing access to user data; user-granted time-boxed support access; every view audited; break-glass procedure.
- **Acceptance criteria:** (1) Support cannot view S3-class data at all (2) All access audited and visible to the user
- **Security acceptance (T-005):** (S1) Prod database access only through break-glass with two-person approval, time-boxed and audited [AB-13] (S2) Staff accounts require hardware-key MFA; support can terminate a user's sessions (ASVS V7.4.5)
- **Tests:** Authorization tests
- **Files likely affected:** `apps/admin/**`
- **Why this model:** Insider-access control; Opus design.


---

# W6 — Interview coach and agents

### T-601 — Interview prep pack

- **Model:** Opus 5.5 design → Sonnet 5.5 impl · **Size:** L · **Priority:** HIGH · **Lane:** C (Coach & agents)
- **Depends on:** T-506, T-401
- **Blocked by decisions:** —
- **Hot files / collision group:** `apps/workers/coach`
- **Delivers:** On interview_requested: likely questions (title pack + posting competencies + stage), STAR story bank built from facts with provenance and mapped to questions, gaps to prepare, questions to ask, time-boxed company brief with cited sources.
- **Acceptance criteria:** (1) Every story cites facts (2) Brief cites a source for every company claim
- **Tests:** Golden tests
- **Files likely affected:** `apps/workers/src/coach/*`, `apps/web/app/interviews/coach/**`
- **Why this model:** Opus designs the pack and story mapping; Sonnet builds.
- **Unblocks:** T-602

### T-602 — Voice practice mode with STAR feedback

- **Model:** Opus 5.5 design → Sonnet 5.5 impl (Opus review) · **Size:** L · **Priority:** HIGH · **Lane:** C (Coach & agents)
- **Depends on:** T-601, T-109
- **Blocked by decisions:** —
- **Hot files / collision group:** `apps/web/coach`
- **Delivers:** Per D-19 (voice from the start): browser microphone capture, streaming speech-to-text via Amazon Transcribe (ADR-0019) behind a swappable SpeechToText adapter, with a design-pass bake-off against Deepgram on 20+ synthetic interview answers (WER, filler-word capture, time to first partial), transcript → rubric feedback (STAR completeness, specificity, measurable result, length/pace, filler words, relevance), replay of the user's answer, spaced repetition of weak questions, text practice as a fallback. Audio is S2: uploaded over signed URLs, transcribed, then deleted within 24 hours; transcripts kept until the user deletes them; explicit mic consent.
- **Acceptance criteria:** (1) Audio deleted within 24 hours (test with clock control) (2) Rubric scores stable across replays of the same transcript (3) Works without voice (text fallback) (4) Mic permission requested only on the practice screen (5) AWS AI services opt-out policy for Transcribe verified in force by an infra test before the feature flag can be enabled (6) SpeechToText adapter contract test passes for the chosen provider
- **Security acceptance (T-005):** (S1) If audio streams over our own WebSocket: WSS only, Origin check, token bound to the session (ASVS V4.4) (S2) Audio objects tagged for a 24-hour lifecycle as well as the deletion job (belt and braces) [TM-COA-01]
- **Tests:** Golden transcript→feedback tests | Retention job integration test | Playwright with fake media stream
- **Files likely affected:** `apps/web/app/interviews/practice/**`, `packages/core/src/coach/*`, `apps/workers/src/stt/*`
- **Why this model:** Opus designs the audio data flow, retention and rubric; Sonnet builds capture and UI.

### T-607 — Agent runner and guardrails

- **Model:** Opus 5.5 · **Size:** M · **Priority:** CRITICAL · **Lane:** C (Coach & agents)
- **Depends on:** T-107, T-106
- **Blocked by decisions:** —
- **Hot files / collision group:** `packages/agents`
- **Delivers:** Doc 04 §13: plan → steps, every external effect is a pending action needing per-action approval, budgets, caps, kill switch, audit; verification of gmail.send scope tier and LinkedIn share API availability.
- **Acceptance criteria:** (1) No agent action executes without approval (test) (2) Kill switch halts in-flight runs
- **Security acceptance (T-005):** (S1) No bulk approve: each send is approved individually; first approval per session needs step-up [AB-02, TM-AGT-01] (S2) Email-derived content can never create an agent_action without the user starting it [TM-INB-04]
- **Tests:** Unit + integration
- **Files likely affected:** `packages/agents/src/*`
- **Why this model:** Autonomous actions on a user's behalf; Opus.
- **Unblocks:** T-603, T-604, T-605, T-606

### T-603 — Follow-up agent

- **Model:** Sonnet 5.5 · **Size:** M · **Priority:** MEDIUM · **Lane:** C (Coach & agents)
- **Depends on:** T-607, T-506
- **Blocked by decisions:** —
- **Hot files / collision group:** `packages/agents/followup`
- **Delivers:** Timed thank-you and follow-up drafts after interviews and silent applications; send via mailto/copy, Gmail send later.
- **Acceptance criteria:** (1) Drafts cite the interview and facts; nothing sends without approval
- **Security acceptance (T-005):** (S1) One message per contact per 30 days; suppression list honoured [AB-02]
- **Tests:** Golden
- **Files likely affected:** `packages/agents/src/followup/*`
- **Why this model:** Bounded on the runner.

### T-604 — Outreach agent for top prospects

- **Model:** Opus 5.5 design → Sonnet 5.5 impl (Opus review) · **Size:** M · **Priority:** MEDIUM · **Lane:** C (Coach & agents)
- **Depends on:** T-607, T-309
- **Blocked by decisions:** —
- **Hot files / collision group:** `packages/agents/outreach`
- **Delivers:** For top-strength jobs: identify contact roles from public company pages, GitHub orgs and user-supplied contacts (no LinkedIn scraping), draft personal notes with provenance, weekly caps, CAN-SPAM-aware content.
- **Acceptance criteria:** (1) No LinkedIn host fetched (egress test) (2) Weekly cap enforced
- **Security acceptance (T-005):** (S1) Weekly cap on new contacts and sends; contact emails hidden until a draft is approved; global suppression list; CAN-SPAM identity and opt-out line in every draft [AB-02, AB-14]
- **Tests:** HAR + golden
- **Files likely affected:** `packages/agents/src/outreach/*`
- **Why this model:** Opus designs sourcing and anti-spam rules; Sonnet builds.
- **Unblocks:** T-748, T-749

### T-605 — Portfolio / personal site generator

- **Model:** Sonnet 5.5 · **Size:** M · **Priority:** LOW · **Lane:** C (Coach & agents)
- **Depends on:** T-607, T-203
- **Blocked by decisions:** —
- **Hot files / collision group:** `apps/workers/site`
- **Delivers:** Static site from facts and projects with themes, hosted on our CDN subdomain or exported to the user's GitHub Pages; link usable in applications.
- **Acceptance criteria:** (1) Only facts the user marks public appear
- **Security acceptance (T-005):** (S1) Fixed themes from structured fields only (no raw HTML/JS); outbound links checked against a malicious-URL list; takedown runbook [AB-11, TM-SIT-01]
- **Tests:** Snapshot tests
- **Files likely affected:** `apps/workers/src/site/*`
- **Why this model:** Bounded.
- **Unblocks:** T-994

### T-606 — Content agent (LinkedIn and blog drafts)

- **Model:** Sonnet 5.5 · **Size:** M · **Priority:** LOW · **Lane:** C (Coach & agents)
- **Depends on:** T-607
- **Blocked by decisions:** —
- **Hot files / collision group:** `packages/agents/content`
- **Delivers:** Post drafts from projects and wins; publish through LinkedIn's official member-share API if confirmed available, else copy; blog export to the portfolio site.
- **Acceptance criteria:** (1) No publication without approval (2) Uses only official APIs
- **Tests:** Golden
- **Files likely affected:** `packages/agents/src/content/*`
- **Why this model:** Bounded.
- **Unblocks:** T-746, T-747


---

# W7 — Audit 1 remediation: make it run, then make it scale

### T-701 — Composition roots: runnable API, worker and admin processes

- **Model:** Opus 5.5 · **Size:** L · **Priority:** CRITICAL · **Lane:** P (Platform)
- **Depends on:** —
- **Blocked by decisions:** —
- **Hot files / collision group:** `apps/*/src/main`
- **Delivers:** F-01. Nothing constructs the services today: `apps/api/src/server.ts` `start(deps)` has no caller, `apps/workers/src/runtime/main.ts` `main(build)` has no caller, and every `create*Service` factory is referenced only by tests. Add `apps/api/src/main.ts`, `apps/workers/src/main.ts` and wire `apps/admin/src/server.ts` so each process builds its real dependencies from a Zod-validated environment: pg pool and DataAccess, WorkOS provider, KMS and S3 clients, LLM gateway and embedder (live or replay by mode), Stripe port, Gmail connect service and worker, files service with the clamd scanner, notify deps, deletion hooks (Stripe cancel, site takedown), every workflow registration for the role. One config module per app lists every variable; a missing one fails at boot with its name only. `pnpm dev:stack` boots API, both worker roles and web against local Postgres with the fake auth provider and LLM replay. Egress guard installed before any I/O outside prod.
- **Acceptance criteria:** (1) `node apps/api/dist/main.js` and the worker entry start with only environment variables and serve /readyz (2) Every outbox topic in OUTBOX_PAYLOADS has a handler in exactly one role, or is listed in UNCONSUMED_TOPICS with an open item (3) A boot with a missing or malformed variable exits non-zero naming the variable and never prints a value (4) No service factory in apps/api or apps/workers is referenced only by tests (script in tools/ci) (5) `pnpm dev:stack` reaches a signed-in Today page locally with no cloud account
- **Tests:** Boot integration test per process against Postgres | Config schema unit tests | Dead-factory check in CI
- **Files likely affected:** `apps/api/src/main.ts`, `apps/api/src/config.ts`, `apps/workers/src/main.ts`, `apps/workers/src/runtime/*`, `apps/admin/src/server.ts`, `packages/config/src/*`, `scripts/dev-stack.sh`, `tools/ci/dead-factories.ts`
- **Why this model:** Cross-cutting wiring of every security-relevant dependency (keys, roles, scopes); a wrong default is silent.
- **Unblocks:** T-702, T-703, T-704, T-716, T-717, T-718, T-729

### T-702 — Deployable services: images, ECS services, migrations task and deploy pipeline

- **Model:** Opus 5.5 design → Sonnet 5.5 impl (Opus review) · **Size:** L · **Priority:** CRITICAL · **Lane:** P (Platform)
- **Depends on:** T-701
- **Blocked by decisions:** —
- **Hot files / collision group:** `infra/services`
- **Delivers:** F-02. Infra has a cluster, roles and an ALB whose listener returns a fixed 503; there are no Dockerfiles (except the resume sandbox), no ECR repositories, no task definitions or services, no web hosting, no staging environment and no application deploy workflow. Deliver: multi-stage distroless images for api, workers, web (Next standalone) and admin, non-root with read-only root FS; ECR with scan-on-push and immutable tags; Fargate services api, web, workers (WORKER_ROLE=general), privacy-workers (WORKER_ROLE=privacy, PrivacyWorkersTaskRole) and admin (ConsoleRole, private); ALB host/path routing with health checks on /readyz; target-tracking autoscaling for api and web, queue-lag scaling for workers; a one-off migrations task run as the migrator role before each deploy; a `staging` environment; GitHub Actions deploy (build, Trivy scan, push by digest, migrate, deploy, smoke test, automatic rollback via ECS circuit breaker). Closes CO-10.
- **Acceptance criteria:** (1) `cdk synth` shows five services with the task roles from compute.ts and no wildcard IAM (2) A deploy to dev from CI with OIDC ends with a passing smoke test against /readyz and the web login page (3) A failing migration stops the deploy before any service updates (4) G11 launch-gate check asserts WORKER_ROLE per service (CO-10) (5) Images run as non-root with a read-only root filesystem; cdk-nag and Checkov pass
- **Tests:** Synth snapshot and policy tests | Container structure tests | Deploy workflow dry run in CI (no credentials)
- **Files likely affected:** `apps/*/Dockerfile`, `infra/src/constructs/services.ts`, `infra/src/constructs/edge.ts`, `infra/src/config.ts`, `.github/workflows/deploy.yml`, `docs/runbooks/deploy.md`
- **Why this model:** Opus designs service topology, IAM attachment and the migrate-then-deploy order; Sonnet writes Dockerfiles, CDK and workflow YAML.

### T-703 — Scheduler for cross-user jobs, with leases and heartbeats

- **Model:** Opus 5.5 · **Size:** M · **Priority:** CRITICAL · **Lane:** P (Platform)
- **Depends on:** T-701
- **Blocked by decisions:** —
- **Hot files / collision group:** `apps/workers/workflows/scheduled`
- **Delivers:** F-03. `workerScheduledJobs` runs only two privacy jobs. Nothing ever calls runDiscovery, runEnrichPass, runEmbedJobsPass, runEmbedFactsPass, runDedupePass, runHealthPass, pruneClosedJobEmbeddings, flushDeferred, sendDigest, pollGmail or Gmail watch renewal, reconcileBilling, reportMeterUsage, the COGS report, runBreakglassReviews or the audio sweeper, so discovery never runs and quiet-hours notifications are never released. The current loop also runs every job on every task at boot with no lock, so two tasks run it twice. Deliver a scheduler: a `job_runs` lease table (name, due_at, locked_by, locked_until, last_ok_at, last_error_code) claimed with FOR UPDATE SKIP LOCKED, jittered cadence per job, catch-up after downtime bounded to one run, per-job timeout, role restriction kept (SCHEDULED_JOB_ROLES), a structured log and metric per run, and a missed-heartbeat alarm per job. Register every job above with a documented cadence.
- **Acceptance criteria:** (1) With two worker tasks running, each job runs once per period (integration test with two schedulers) (2) A job that throws is retried next period and its error code is recorded; the heartbeat alarm fires when last_ok_at is older than two periods (3) Every exported run*/flush*/poll* job in apps/workers has a schedule entry or a documented reason (test) (4) Privacy jobs still refuse to run in the general role
- **Tests:** Integration: lease contention, crash mid-run, catch-up | Unit: cadence and jitter with a virtual clock
- **Files likely affected:** `apps/workers/src/workflows/scheduled.ts`, `apps/workers/src/workflows/roles.ts`, `apps/workers/src/runtime/compose.ts`, `packages/db/src/schema/platform.ts`, `packages/db/migrations/*`, `infra/src/constructs/observability.ts`
- **Why this model:** Concurrency and exactly-once-per-period semantics across tasks; touches worker roles and the db invariant carrier.
- **Unblocks:** T-705, T-717, T-718, T-728

### T-704 — Draft workflow: consume workflow.draft through to ready for review

- **Model:** Opus 5.5 · **Size:** L · **Priority:** CRITICAL · **Lane:** A (Apply engine)
- **Depends on:** T-701
- **Blocked by decisions:** —
- **Hot files / collision group:** `apps/workers/draft`
- **Delivers:** F-04. Accepting a queue item moves the application to `queued` and emits `workflow.draft`, which has no consumer (UNCONSUMED_TOPICS), so every accepted application stays queued forever. `draftApplication`, `tailorResumeForJob`, the cover step, `prepareAnswers` and `renderResume` exist as separate steps with no orchestrator. Deliver the DBOS workflow `application.draft`: tailor (provenance validated), cover letter (gated on approveCoverTemplateFor), answers (prepareAnswers, raising needs-you items), render PDF and DOCX, write the draft and a pre-submit snapshot, then transition `drafting -> ready_for_review` (One-tap, Manual) or hand to T-409 for `auto_ready`. Every step idempotent with effect keys; budget, refusal or missing data routes to needs_you with a reason; a withdrawn or user-moved application ends the run quietly. Remove `workflow.draft` from UNCONSUMED_TOPICS.
- **Acceptance criteria:** (1) Queue accept on a fixture job reaches ready_for_review with a reviewable resume, cover and answers (integration, LLM replay) (2) SIGKILL inside any step, then restart: one event per edge, one stored draft, one render (3) A provenance failure or over-budget call ends in needs_you with a reason, never an unvalidated document (4) No S2/S3 value appears in DBOS step outputs (table scan test) (5) applications.state changes only through transition()
- **Tests:** Workflow integration with crash injection | Golden draft on the three evaluation personas
- **Files likely affected:** `apps/workers/src/draft/*`, `apps/workers/src/runtime/compose.ts`, `apps/workers/src/workflows/*`, `packages/core/src/state-machine/*`
- **Why this model:** Durable orchestration over the state machine and provenance validator; the core product path.
- **Unblocks:** T-708, T-728

### T-705 — Match refresh triggers and fan-out

- **Model:** Opus 5.5 design → Sonnet 5.5 impl (Opus review) · **Size:** M · **Priority:** CRITICAL · **Lane:** D (Data & discovery)
- **Depends on:** T-703
- **Blocked by decisions:** —
- **Hot files / collision group:** `packages/db/match-repo`
- **Delivers:** F-05. `enqueueMatchRefresh` (packages/db/src/match-repo.ts) has no caller, so the match workflow never starts and every queue is empty. Deliver the triggers: onboarding completion; profile, titles, preferences and experience-fact changes (bucketed per hour); and a scheduled fan-out after each discovery and enrichment cycle that enqueues a refresh for each active profile whose target titles gained new or changed open jobs since its last match run (bucket = cycle id). Bound the fan-out: batches of profiles per tick, skip users inactive for 30 days or over their LLM budget, and record `profiles.last_matched_at`. Matches for closed jobs drop out of the queue.
- **Acceptance criteria:** (1) Editing preferences produces exactly one match run per profile per hour bucket (2) A new enriched job for a targeted title appears in that profile's queue after the next cycle with no user action (3) Fan-out for 10,000 profiles enqueues in bounded batches and never opens one transaction per profile per job (query count test) (4) Inactive users are skipped
- **Tests:** Integration: trigger matrix | Query-count test on a seeded dataset
- **Files likely affected:** `packages/db/src/match-repo.ts`, `apps/api/src/profiles/*`, `apps/api/src/preferences/*`, `apps/api/src/onboarding/*`, `apps/workers/src/match/*`
- **Why this model:** Opus designs the fan-out bound and bucket keys (cost and load blast radius); Sonnet wires the call sites.
- **Unblocks:** T-728

### T-706 — Close postings that leave a board

- **Model:** Sonnet 5.5 (Opus review) · **Size:** M · **Priority:** HIGH · **Lane:** D (Data & discovery)
- **Depends on:** —
- **Blocked by decisions:** —
- **Hot files / collision group:** `packages/db/discovery`
- **Delivers:** F-06. `closed_at` is only ever cleared on upsert and set by dedupe; a posting that disappears from its board stays open forever, so users are offered and can apply to dead jobs, and jobs, embeddings and the HNSW index grow without bound. After a successful, complete listing of a board, mark that board's open jobs that were absent as missing; close a job after two consecutive absences at least 6 hours apart (a single miss never closes, a failed or partial listing never counts, and a listing that would close more than half of a board's jobs is held for the health pass). Reappearing reopens (already implemented). Applications in pre-submit states on a closed job move to needs_you with reason `job_closed` through the state machine. Schedule pruneClosedJobEmbeddings.
- **Acceptance criteria:** (1) A job absent from two complete listings is closed; absent from one is not (2) A failed, robots-blocked or 304 listing changes nothing (3) A board listing that drops over 50% of jobs closes none and flags the board (4) Closed jobs leave title and vector recall and the queue (5) A queued application on a closed job surfaces in needs-you
- **Tests:** Integration with fixture boards across ticks | Property test: no close without two complete absences
- **Files likely affected:** `packages/db/src/discovery.ts`, `packages/db/migrations/*`, `packages/sources/src/core/scheduler.ts`, `apps/workers/src/discovery/tick.ts`
- **Why this model:** Bounded and specified here; Opus review because it writes packages/db and can mass-close on a bad rule.
- **Unblocks:** T-728

### T-707 — Applications list and detail API, and wire the pipeline screens to it

- **Model:** Sonnet 5.5 · **Size:** M · **Priority:** CRITICAL · **Lane:** U (User-facing UI)
- **Depends on:** —
- **Blocked by decisions:** —
- **Hot files / collision group:** `apps/api/applications`
- **Delivers:** F-07. `GET /v1/applications` and `GET /v1/applications/:id` do not exist, so in production the pipeline source rejects with PipelineUnavailableError: the Applications board, the application detail page and three of the four Today sections show an error state. Add both routes through defineRoute (owner checks, keyset pagination, filters by profile and state, timeline from application_events, strength and lane), a typed client, and make `apps/web/src/pipeline/source.ts` default to the API. The fixture source stays for browser tests only.
- **Acceptance criteria:** (1) Applications board, table, detail and Today queues render real data against the API (integration) (2) Cross-user id returns 404; list never returns another user's row (authz matrix) (3) List is keyset-paginated, 50 per page, one query plus one for counts (4) No S3 value in either response (contract test)
- **Tests:** API integration tests | Authz matrix entries | Playwright against the dev stack
- **Files likely affected:** `packages/contracts/src/routes/applications.ts`, `apps/api/src/applications/*`, `packages/db/src/applications.ts`, `apps/web/src/pipeline/source.ts`, `apps/web/src/lib/applications-api.ts`
- **Why this model:** Bounded CRUD on an established route framework.
- **Unblocks:** T-720, T-725, T-728, T-732

### T-708 — Review actions: edit, approve cover template, approve and skip

- **Model:** Opus 5.5 design → Sonnet 5.5 impl (Opus review) · **Size:** M · **Priority:** CRITICAL · **Lane:** U (User-facing UI)
- **Depends on:** T-704
- **Blocked by decisions:** —
- **Hot files / collision group:** `apps/api/applications/review`
- **Delivers:** F-08. The review screen can load but `saveEdit`, `approveCoverTemplate`, `approve` and `skip` all reject with ReviewUnavailableError in `apps/web/src/review/api-source.ts`; a user cannot approve an application. Add the four routes: an edit re-runs the provenance validator on the changed line and stores a new draft version; approving the cover template calls approveCoverTemplateFor; approve transitions `ready_for_review -> approved` and starts the lane hand-off (One-tap: fill session available to the paired extension; Auto: T-409); skip transitions to skipped with a reason. All through transition(), idempotent on a client key, audited.
- **Acceptance criteria:** (1) An edit that introduces a claim with no fact id is rejected with the failing span (2) Approve twice with the same key yields one transition and one event (3) Approving while a needs-you field is open is refused with the item ids (4) Web review screen completes edit, approve and skip against the API (Playwright)
- **Tests:** API integration | Provenance negative cases | Playwright
- **Files likely affected:** `packages/contracts/src/routes/review.ts`, `apps/api/src/applications/*`, `packages/db/src/application-drafts.ts`, `apps/web/src/review/api-source.ts`
- **Why this model:** Opus designs the edit-revalidation and approve hand-off contract (provenance and state machine carriers); Sonnet builds routes and wiring.
- **Unblocks:** T-728, T-732, T-745

### T-709 — Shared store for auth state and rate limits

- **Model:** Opus 5.5 · **Size:** M · **Priority:** CRITICAL · **Lane:** S (Security)
- **Depends on:** —
- **Blocked by decisions:** D-23
- **Hot files / collision group:** `apps/api/auth/kv`
- **Delivers:** F-09. The only KvStore is MemoryKv and @fastify/rate-limit runs with its in-memory default, so with two API tasks: an extension pairing code created on one task fails on the other, a revoked device keeps working on other tasks until their 30 second activity cache expires, lockout counters and every route rate limit are per task (N tasks give N times the limit), and a restart clears all of it. Deliver a shared store behind KvStore (get, setNx, set, delete, atomic incr with TTL, take) and a rate-limit store adapter, per ADR for D-23 (recommended: ElastiCache Serverless for Valkey in private subnets with TLS and IAM auth; alternative: Postgres table with a sweeper). Fail closed: if the store is unreachable, auth routes and step-up return 503 and other routes fall back to a strict local limit. Infra construct, security group, alarms.
- **Acceptance criteria:** (1) Pair on task A, exchange on task B succeeds; code is single use across tasks (2) Revoking a device denies its access token on every task within 1 second (3) A route limit of N holds at N across three tasks (integration with three app instances) (4) Store outage: auth routes 503, nothing is granted (5) No raw email, user id or token in any key (HMAC keys only)
- **Tests:** Contract suite run against memory and the real store | Multi-instance integration | Outage injection
- **Files likely affected:** `apps/api/src/auth/kv*.ts`, `apps/api/src/app.ts`, `infra/src/constructs/cache.ts`, `docs/adr/*`
- **Why this model:** Authentication state and abuse controls; atomicity and fail-closed behaviour are easy to get subtly wrong.
- **Unblocks:** T-714

### T-710 — Process hardening: crash handlers, floating promises and trace ids

- **Model:** Sonnet 5.5 (Opus review) · **Size:** S · **Priority:** HIGH · **Lane:** S (Security)
- **Depends on:** —
- **Blocked by decisions:** —
- **Hot files / collision group:** `apps/api/server`
- **Delivers:** F-10. (a) No process registers unhandledRejection or uncaughtException handlers. (b) `apps/api/src/auth/principal.ts:43` fires `void s.audit.record(...)` with no catch: a database error while auditing an expired session is an unhandled rejection that terminates the API process. (c) The same code takes the audit trace id from the client's `x-request-id` header, which the request-id plugin deliberately ignores, so audit rows carry an attacker-chosen id that does not match the request trace. (d) `runDrainLoop` adds an abort listener every idle pass and never removes it (about 43,000 leaked listeners a day). (e) API shutdown always waits the full 25 s. Fix each: handlers that log the error class and exit non-zero after draining; audit writes awaited or caught and logged; pass the server trace id into the resolver; `{ once: true }` plus removal; close as soon as in-flight requests finish with 25 s as the ceiling; add SIGINT. Add a lint rule that forbids `void <promise>` without a `.catch` in apps.
- **Acceptance criteria:** (1) A rejected audit write during session expiry does not crash the API and is logged with the request trace id (failing test first) (2) Audit rows for expired sessions carry req.id; a client x-request-id is never stored (3) Idle drain loop holds a constant listener count over 1,000 passes (4) SIGTERM with no in-flight requests exits in under 1 second
- **Tests:** Regression tests written first for (b), (c) and (d) | Lint rule fixture
- **Files likely affected:** `apps/api/src/auth/principal.ts`, `apps/api/src/app.ts`, `apps/api/src/server.ts`, `apps/workers/src/runtime/start.ts`, `apps/workers/src/runtime/main.ts`, `tools/eslint/*`
- **Why this model:** Small, specified bug fixes; Opus review because it edits apps/api/src/auth.

### T-711 — Outbox dispatcher: visible failures, concurrency and no idle audit writes

- **Model:** Opus 5.5 · **Size:** M · **Priority:** HIGH · **Lane:** P (Platform)
- **Depends on:** —
- **Blocked by decisions:** —
- **Hot files / collision group:** `apps/workers/workflows/dispatcher`
- **Delivers:** F-11. In `drainOutboxOnce`: a handler failure is swallowed by a bare `catch {}` with no log, metric or error code, and rows that reach `dead` are invisible; messages are handled strictly one at a time, so one slow Gmail or email send delays every topic and a 50-message batch can outlive its 300 s lease and be re-leased; and each poll opens two system transactions (claim and mark) that each insert a `system_scope.use` row into append-only audit_events even when nothing was claimed, about 86,000 rows per worker per idle day. Deliver: structured log and counter per failure with topic, attempt and error code (no payload); `outbox_dead` metric and alarm plus an admin requeue action; bounded parallelism with per-topic and per-user limits; lease extension while a handler runs; audit only when rows are claimed (the claim itself, with a count); wake on LISTEN/NOTIFY with polling as fallback; store last_error_code on the row.
- **Acceptance criteria:** (1) A failing handler produces one log line and one metric with the trace id; nothing is swallowed (2) An idle worker writes zero audit_events rows per hour (3) A handler that blocks 10 minutes does not delay other topics and is not delivered twice (4) Dead rows raise an alarm and can be requeued from the admin console with an audit entry
- **Tests:** Integration: slow handler, crash, poison message | Audit row count test over idle polls
- **Files likely affected:** `apps/workers/src/workflows/dispatcher.ts`, `packages/db/src/outbox.ts`, `packages/db/src/tx.ts`, `packages/db/migrations/*`, `apps/admin/src/app.ts`
- **Why this model:** Delivery semantics and the audited system-scope harness (db tx carrier).

### T-712 — LLM gateway: atomic budgets, shared spend and cache, typed retries

- **Model:** Opus 5.5 · **Size:** M · **Priority:** HIGH · **Lane:** P (Platform)
- **Depends on:** —
- **Blocked by decisions:** —
- **Hot files / collision group:** `packages/llm-gateway`
- **Delivers:** F-12. (a) Budget check is read-then-call with no reservation, so concurrent calls for one user or route all pass the check and overshoot the daily cap. (b) Route spend (`createMemoryRouteSpend`) and the response cache (`createMemoryCache`) are per process: route budgets multiply by the number of workers and reset on restart, and the shared enrichment cache is lost on every deploy. (c) Every transport error becomes `transport_failed`, so workflow steps retry a permanent 400 as often as a 429 and there is no backoff on overload or circuit breaker. Deliver: reserve worst-case cost in the ledger inside one statement before the call and settle to actual after (released on failure); DB-backed route spend; a shared cache table for `cache: 'shared'` all-S0 routes keyed by fixture key (S2 routes stay `none`); error classes `rate_limited`, `overloaded`, `transient`, `permanent` with Retry-After honoured; a process-wide concurrency limit and a breaker that turns sustained overload into `budget_unavailable`-style fast failures.
- **Acceptance criteria:** (1) 50 concurrent calls against a budget with room for 10 make at most 10 model calls (integration) (2) Route spend and shared cache survive a restart and are shared by two processes (3) A 400 is not retried; a 429 is retried after Retry-After; five consecutive 529s open the breaker (4) No S2/S3 value is written to the cache table (classification test)
- **Tests:** Concurrency integration test | Transport fault-injection unit tests | Replay parity: fixture keys unchanged
- **Files likely affected:** `packages/llm-gateway/src/gateway.ts`, `packages/llm-gateway/src/budget.ts`, `packages/llm-gateway/src/cache.ts`, `packages/llm-gateway/src/anthropic-transport.ts`, `packages/llm-gateway/src/db-ledger.ts`, `packages/db/migrations/*`
- **Why this model:** The gateway is an invariant carrier; spend correctness under concurrency.
- **Unblocks:** T-713

### T-713 — Enrichment cost and throughput

- **Model:** Opus 5.5 design → Sonnet 5.5 impl (Opus review) · **Size:** M · **Priority:** HIGH · **Lane:** D (Data & discovery)
- **Depends on:** T-712
- **Blocked by decisions:** —
- **Hot files / collision group:** `apps/workers/enrich`
- **Delivers:** F-13. Each new or changed posting costs two model calls that both send the full description (`extractRequirements` and `extractKnockouts` in apps/workers/src/enrich/pass.ts), for every job discovered, whether or not any user targets that title; the default route budget then caps daily throughput far below a realistic backlog. Deliver: one combined extraction route gated on eval parity with the two existing routes; demand-driven enrichment (full enrichment only for jobs whose mapped title or vector neighbourhood matches at least one active profile, deterministic normalisation for the rest, upgrade on demand); a batch path for backlog that uses the provider's asynchronous batch interface if the current API docs and price list confirm it is cheaper (check the docs at build time, do not assume); a backlog and spend forecast metric.
- **Acceptance criteria:** (1) Combined route meets or beats the current eval thresholds for requirements and knockouts (2) Model calls per newly discovered job drop by at least half on the fixture corpus (3) A job nobody targets is matched later after on-demand enrichment with no user-visible gap beyond one cycle (4) Daily spend stays under the route budget with the backlog draining (simulation test)
- **Tests:** Eval run in CI (replay) | Simulation of backlog against budget
- **Files likely affected:** `packages/llm-gateway/src/routes/*`, `apps/workers/src/enrich/pass.ts`, `packages/db/src/enrichment.ts`, `packages/evals/src/datasets/*`
- **Why this model:** Opus designs the demand rule and eval gate (cost and recall trade-off); Sonnet implements.

### T-714 — Discovery at scale: shared politeness, adaptive cadence and batched writes

- **Model:** Opus 5.5 design → Sonnet 5.5 impl (Opus review) · **Size:** L · **Priority:** HIGH · **Lane:** D (Data & discovery)
- **Depends on:** T-709
- **Blocked by decisions:** —
- **Hot files / collision group:** `packages/sources/core`
- **Delivers:** F-14. HostLimiter is per process (2 concurrent, 1 request per second per host), so N workers multiply the rate against one ATS host, while a single worker cannot refresh more than about 3,600 boards an hour on one host; every board is refreshed hourly regardless of how often it changes; connectors with `fetchDetail` (Greenhouse, SmartRecruiters) refetch every posting's detail on every refresh; and `upsertDiscoveredJobs`, `saveMatches`, `upsertJobEmbeddings` and the enrichment title and cache lookups issue one statement per row. Deliver: a shared per-host token bucket in the T-709 store; adaptive cadence per board from observed change rate (hourly to daily) with conditional requests; detail fetch only for postings whose listing hash or updated-at changed; multi-row upserts (chunks of 500) and set-based lookups; a written capacity model (boards by ATS, cadence, requests per host per hour) with the limits we commit to in the crawler policy.
- **Acceptance criteria:** (1) Three workers together never exceed the per-host budget (integration with a counting fixture host) (2) An unchanged board costs one conditional request and zero detail requests (3) Upserting 1,000 jobs issues at most 3 statements; saving 500 matches at most 2 (4) Capacity doc shows the committed cadence fits the budget for the seeded registry size
- **Tests:** Fixture-host rate test | Query-count tests | Scheduler unit tests with a virtual clock
- **Files likely affected:** `packages/sources/src/core/politeness.ts`, `packages/sources/src/core/scheduler.ts`, `packages/sources/src/ats/*`, `packages/db/src/discovery.ts`, `packages/db/src/match-repo.ts`, `packages/db/src/vector.ts`, `apps/workers/src/enrich/pass.ts`, `docs/design/T-714.md`
- **Why this model:** Opus sets the cadence and politeness contract (legal and reputational blast radius); Sonnet implements batching.

### T-715 — Database hot paths: indexes, round trips and a seeded benchmark

- **Model:** Sonnet 5.5 (Opus review) · **Size:** M · **Priority:** MEDIUM · **Lane:** P (Platform)
- **Depends on:** —
- **Blocked by decisions:** —
- **Hot files / collision group:** `packages/db/indexes`
- **Delivers:** F-15. `titleCandidates` filters open, enriched jobs by title and sorts by last_seen_at with only a single-column title index; the queue list runs a correlated knockout subquery for up to 500 candidates on every request and ranks in memory; `withUserTx` spends two extra round trips (SET LOCAL ROLE, set_config) before every query; outbox claim orders by available_at. Deliver: partial composite indexes for title recall, the queue (`matches (user_id, profile_id, score DESC) WHERE status = 'scored'`) and outbox claim, created CONCURRENTLY in expand migrations; the queue query rewritten with a lateral aggregate and a 100-row keyset window; role and user id set in one statement; a benchmark on 500,000 seeded jobs and 10,000 profiles with p95 budgets asserted (closes CO-5 where the box allows), and an evaluation note on halfvec for job embeddings.
- **Acceptance criteria:** (1) Title recall and queue list p95 under 50 ms on the seeded dataset (benchmark job) (2) A user transaction opens with one setup round trip (3) EXPLAIN for each hot query shows the new index (test) (4) RLS behaviour unchanged (existing negative isolation tests pass)
- **Tests:** Benchmark integration job (nightly) | EXPLAIN plan assertions | RLS regression suite
- **Files likely affected:** `packages/db/src/match-repo.ts`, `packages/db/src/queue.ts`, `packages/db/src/tx.ts`, `packages/db/src/schema/*`, `packages/db/migrations/*`
- **Why this model:** Specified query work; Opus review because it edits packages/db and tx.
- **Unblocks:** T-729

### T-716 — File scanning off the request path

- **Model:** Opus 5.5 design → Sonnet 5.5 impl (Opus review) · **Size:** M · **Priority:** MEDIUM · **Lane:** S (Security)
- **Depends on:** T-701
- **Blocked by decisions:** —
- **Hot files / collision group:** `apps/api/files`
- **Delivers:** F-16. `POST /v1/files/:id/complete` downloads the whole upload into API memory, runs content checks and the malware scan inline, then re-uploads the bytes to the clean bucket: a slow scan holds the request and a burst of uploads exhausts API memory. Uploads whose client never calls complete stay `pending` in quarantine with no sweep. Deliver: complete records intent and enqueues `files.scan`; a worker streams the object to clamd, verifies content, promotes with a server-side copy, and updates the row; the client polls status; a scheduled sweep deletes pending uploads older than 24 hours; scan duration and verdict metrics. Fail closed stays: a scanner error leaves the file pending.
- **Acceptance criteria:** (1) complete returns in under 200 ms for a 10 MB file (2) API memory stays flat across 50 concurrent completes (test with a memory ceiling) (3) Scanner outage leaves files pending and raises an alarm; nothing is promoted (4) Abandoned uploads are removed after 24 hours
- **Tests:** Integration with the EICAR fixture scanner | Sweep test with clock control
- **Files likely affected:** `apps/api/src/files/*`, `apps/workers/src/files/*`, `packages/contracts/src/routes/files.ts`, `packages/contracts/src/outbox.ts`
- **Why this model:** Opus designs the quarantine state machine and worker permissions; Sonnet builds.

### T-717 — Notification delivery: senders, preferences and push subscription

- **Model:** Opus 5.5 design → Sonnet 5.5 impl (Opus review) · **Size:** M · **Priority:** HIGH · **Lane:** I (Inbox & insights)
- **Depends on:** T-701, T-703
- **Blocked by decisions:** —
- **Hot files / collision group:** `apps/workers/notify`
- **Delivers:** F-17. Notifications are built and deduplicated but cannot be delivered: there is no email or web-push sender (the transports are interfaces only), no SES identity in infra, no API or screen for notification preferences or push subscription, and the deferred-flush and digest jobs have no scheduler (T-703). Deliver: an SES v2 email sender (configuration set, List-Unsubscribe one-click, bounce and complaint handling that suppresses the address) and a web-push sender (VAPID keys in Secrets Manager, expired subscriptions pruned); the push-target loader that decrypts the auth secret in the notify job with a dedicated notify KMS key (encryption context user_id, subscription_id, purpose=push; ADR-0026 amendment, not the user's data key); routes and a Settings screen for channels, quiet hours, digest time and timezone, and push subscribe and unsubscribe; SES infra with DKIM. Bodies stay ids and enums only.
- **Acceptance criteria:** (1) A needs_you transition sends one email and one push on the dev stack (fake transports in CI, live in staging) (2) Unsubscribe link works without sign-in and is honoured within one send (3) A hard bounce or complaint suppresses further mail to that address (4) No S2/S3 value in any message body or header (existing safety tests extended)
- **Tests:** Sender contract tests | Integration through the outbox | Playwright for the settings screen
- **Files likely affected:** `apps/workers/src/notify/*`, `apps/api/src/notifications/*`, `packages/contracts/src/routes/notifications.ts`, `apps/web/src/app/(app)/settings/notifications/*`, `infra/src/constructs/mail.ts`
- **Why this model:** Opus designs suppression, unsubscribe and key handling; Sonnet builds senders, routes and the screen.
- **Unblocks:** T-731

### T-718 — Operational metrics, dashboards, alarms and SLOs

- **Model:** Opus 5.5 design → Sonnet 5.5 impl (Opus review) · **Size:** M · **Priority:** HIGH · **Lane:** P (Platform)
- **Depends on:** T-701, T-703
- **Blocked by decisions:** —
- **Hot files / collision group:** `infra/observability`
- **Delivers:** F-18. Traces and redacted logs exist, but there are no application metrics, so nobody can see request rates and latencies per route, outbox lag and dead letters, workflow failures, scheduler heartbeats, discovery freshness, LLM spend and budget refusals, or queue-to-review time; workers have no health endpoint for ECS. Deliver: a metrics module in packages/observability (OpenTelemetry metrics, allow-listed attribute names, no user ids), instrumentation at the API route wrapper, dispatcher, scheduler, gateway and discovery; a worker health endpoint; CloudWatch dashboards and alarms in infra; SLOs written down (API availability and p95, time from accept to ready for review, board freshness) with burn-rate alarms routed to the existing topic.
- **Acceptance criteria:** (1) Every route emits rate, error and duration by route id (2) Outbox lag, dead count, scheduler last-ok age and LLM spend are on a dashboard with alarms (3) Metric attributes pass the classification allow-list (test) (4) Worker tasks report healthy only after the engine launched
- **Tests:** Unit tests for instruments and allow-list | Infra synth assertions for alarms
- **Files likely affected:** `packages/observability/src/metrics.ts`, `apps/api/src/routing/defineRoute.ts`, `apps/workers/src/runtime/*`, `infra/src/constructs/observability.ts`, `docs/runbooks/slo.md`
- **Why this model:** Opus picks the SLOs and alarm thresholds; Sonnet instruments.

### T-719 — Design system v2 and layout shell

- **Model:** Opus 5.5 design → Sonnet 5.5 impl · **Size:** M · **Priority:** HIGH · **Lane:** U (User-facing UI)
- **Depends on:** —
- **Blocked by decisions:** —
- **Hot files / collision group:** `packages/ui`
- **Delivers:** F-19. The UI kit is seven components and 248 lines of CSS. Screens are unstyled lists and browser-default controls: the pipeline 'board' is a vertical list, filters are raw selects, the answers table is misaligned, view switches render as bullet links, the shell shows 'Signed in' with no identity, and on a phone the full navigation fills the first screen before any content. Opus writes docs/design/T-719.md (tokens for colour, type and spacing with light and dark themes at WCAG 2.2 AA, layout grid, responsive navigation with a drawer under 48rem, and specs for: form field, select, tabs, data table, board column and card, toast, dialog, pagination, stat tile, page header with actions, skeletons). Sonnet builds them in packages/ui with no inline styles (nonce CSP), keyboard and screen-reader support, and Storybook-free visual tests (Playwright screenshots).
- **Acceptance criteria:** (1) axe passes on every component in both themes (2) No inline styles; CSP unchanged (3) Navigation collapses to a drawer on small screens and content is visible above the fold (4) Each component has a rendered visual test
- **Tests:** Component unit and axe tests | Playwright screenshot tests
- **Files likely affected:** `docs/design/T-719.md`, `packages/ui/src/*`, `apps/web/src/components/shell.tsx`, `apps/web/src/components/nav.tsx`
- **Why this model:** Opus makes one coherent design pass; Sonnet implements components.
- **Unblocks:** T-720, T-721, T-722, T-723, T-724, T-730

### T-720 — Apply the design system to existing screens

- **Model:** Sonnet 5.5 · **Size:** M · **Priority:** HIGH · **Lane:** U (User-facing UI)
- **Depends on:** T-719, T-707
- **Blocked by decisions:** —
- **Hot files / collision group:** `apps/web/app`
- **Delivers:** F-19, F-20. Rebuild Today, Jobs, Applications (a real column board plus a sortable table), application detail, Review, Interviews, Prep, Practice, Onboarding and Support access on the T-719 components: page headers with primary actions, summary counts on Today, status badges with consistent tones, inline pending and success feedback for every form action instead of full-page redirects with query-string banners, empty states with a next step, and the signed-in account in the shell. Keep every existing accessibility test green.
- **Acceptance criteria:** (1) Every listed screen uses only packages/ui components for controls and layout (2) Applications board shows columns side by side at desktop width and stacks on mobile (3) Form actions show pending and result states without losing scroll position (4) axe and existing e2e pass
- **Tests:** Playwright e2e and screenshots per screen at 1280 and 390 wide
- **Files likely affected:** `apps/web/src/app/(app)/**`, `apps/web/src/today/*`, `apps/web/src/pipeline/*`, `apps/web/src/review/*`
- **Why this model:** Bounded UI work against a written design.

### T-721 — Profiles, preferences and experience screens

- **Model:** Sonnet 5.5 · **Size:** L · **Priority:** HIGH · **Lane:** U (User-facing UI)
- **Depends on:** T-719
- **Blocked by decisions:** —
- **Hot files / collision group:** `apps/web/app/profiles`
- **Delivers:** F-20. `/profiles` and `/experience` are placeholder pages (the catch-all `[section]` route renders an empty state) although their APIs are complete. Build: Profiles list, create, duplicate, archive, make default; profile detail with titles (catalog search), preferences (work mode, locations, compensation, company size, seniority), per-profile answer overrides and daily and weekly caps; Experience bank with roles, facts, projects and skills (add, edit, verify, never-use), resume import with progress and the fact-source view. Remove these slugs from the placeholder route.
- **Acceptance criteria:** (1) Every route under /v1/profiles, /v1/profiles/:id/preferences, /v1/profiles/:id/titles, /v1/experience and /v1/experience/imports is reachable from the UI (2) Validation errors render next to the field from the API's field issues (3) A resume import shows progress and lands facts for review (4) axe passes; keyboard-only completion of create profile and add fact
- **Tests:** Playwright against the dev stack | View-model unit tests
- **Files likely affected:** `apps/web/src/app/(app)/profiles/**`, `apps/web/src/app/(app)/experience/**`, `apps/web/src/lib/profiles-api.ts`, `apps/web/src/lib/experience-api.ts`, `apps/web/src/lib/nav.ts`
- **Why this model:** Bounded screens over existing typed routes.

### T-722 — Answers, self-ID and voice screens

- **Model:** Sonnet 5.5 · **Size:** M · **Priority:** HIGH · **Lane:** U (User-facing UI)
- **Depends on:** T-719
- **Blocked by decisions:** —
- **Hot files / collision group:** `apps/web/app/answers`
- **Delivers:** F-20. `/answers` is a placeholder. Build the answers bank (list by intent, edit, source and last used), the self-ID section (each answer chosen explicitly, shown masked, values never rendered back from the server beyond the chosen label, per T-206 rules), and voice settings (samples and banned phrases).
- **Acceptance criteria:** (1) Every route under /v1/answers, /v1/self-id and /v1/voice is reachable from the UI (2) Self-ID values are never placed in URLs, logs or client storage (test) (3) axe passes
- **Tests:** Playwright | Unit tests for the masked view model
- **Files likely affected:** `apps/web/src/app/(app)/answers/**`, `apps/web/src/lib/answers-api.ts`, `apps/web/src/answers/*`
- **Why this model:** Bounded; S3 display rules are already specified by T-206.

### T-723 — Settings: security, billing, data and inbox screens

- **Model:** Sonnet 5.5 · **Size:** L · **Priority:** HIGH · **Lane:** U (User-facing UI)
- **Depends on:** T-719
- **Blocked by decisions:** —
- **Hot files / collision group:** `apps/web/app/settings`
- **Delivers:** F-20. `/settings` and `/inbox` are placeholders; only Support access exists. Build: Security (active sessions, revoke others, paired devices and revoke, passkey or TOTP step-up enrolment state); Billing (plan, limits and usage, checkout, customer portal); Data (request export, download when ready, account deletion with the 7-day grace and cancel); Inbox (Gmail connect with the consent disclosure, mode, recent activity with undo, disconnect).
- **Acceptance criteria:** (1) Every route under /v1/auth/sessions, /v1/auth/devices, /v1/billing, /v1/privacy and /v1/inbox/gmail is reachable from the UI (2) Step-up prompts appear where the API answers step_up_required and resume the action (3) Deletion shows the scheduled date and a cancel action (4) axe passes
- **Tests:** Playwright against the dev stack with the fake provider
- **Files likely affected:** `apps/web/src/app/(app)/settings/**`, `apps/web/src/app/(app)/inbox/**`, `apps/web/src/lib/*-api.ts`, `apps/web/src/lib/nav.ts`
- **Why this model:** Bounded screens over existing typed routes.

### T-724 — Agents and Insights screens

- **Model:** Sonnet 5.5 · **Size:** M · **Priority:** MEDIUM · **Lane:** U (User-facing UI)
- **Depends on:** T-719
- **Blocked by decisions:** —
- **Hot files / collision group:** `apps/web/app/agents`
- **Delivers:** F-20. `/agents` and `/insights` are placeholders, and the Today insight card has no production source (`getInsightSource` rejects outside tests). Build Agents (pending drafts with their provenance, approve, reject, execute hand-off, run history, link to Contacts) and Insights (cards with evidence and sample sizes, accept or dismiss a recommendation) with a `GET /v1/insights` route over packages/db/src/insights.ts, and point the Today card at it.
- **Acceptance criteria:** (1) No agent action can be executed from the UI without an explicit approve (2) Insights show the sample size and hide groups under the minimum (3) Today insight card renders from the API (4) axe passes
- **Tests:** API integration for /v1/insights | Playwright
- **Files likely affected:** `apps/web/src/app/(app)/agents/**`, `apps/web/src/app/(app)/insights/**`, `packages/contracts/src/routes/insights.ts`, `apps/api/src/insights/*`, `apps/web/src/today/insight.ts`
- **Why this model:** Bounded screens and one read route.

### T-725 — Web data loading: parallel fetches, streaming and one API helper

- **Model:** Sonnet 5.5 · **Size:** M · **Priority:** MEDIUM · **Lane:** U (User-facing UI)
- **Depends on:** T-707
- **Blocked by decisions:** —
- **Hot files / collision group:** `apps/web/lib`
- **Delivers:** F-21. Server pages await their API calls one after another (Today: session, needs-you, pipeline, insight in series), nothing streams, the session lookup repeats in the layout and again in each action, and the same cookie-forwarding block is copied into 16 files. Deliver: one `serverApi()` helper (cookie forwarding, CSRF, keep-alive agent, per-request memoised session via React cache); Promise.all for independent reads; a Suspense boundary and skeleton per section so the shell paints first; list responses requested with a page size. Set a budget and test it.
- **Acceptance criteria:** (1) No page awaits independent API calls in series (lint or test) (2) Cookie forwarding exists in exactly one module (3) With each API call delayed 100 ms, Today's server render completes in under 250 ms and the shell flushes before data (test) (4) Fail-closed session behaviour unchanged
- **Tests:** Timing test with a delayed fake API | Existing auth-guard e2e
- **Files likely affected:** `apps/web/src/lib/server-api.ts`, `apps/web/src/lib/session.ts`, `apps/web/src/app/(app)/**`
- **Why this model:** Mechanical refactor with a measurable target.

### T-726 — Extension: embedded application forms and pairing that survives a restart

- **Model:** Opus 5.5 design → Sonnet 5.5 impl (Opus review) · **Size:** M · **Priority:** MEDIUM · **Lane:** A (Apply engine)
- **Depends on:** —
- **Blocked by decisions:** D-24
- **Hot files / collision group:** `apps/extension`
- **Delivers:** F-22. (a) Content scripts are declared with `all_frames: false`, so an ATS form embedded in an iframe on a company's own careers page is never seen, although the iframe's host is one we support; many Greenhouse, Lever and Ashby applications are reached that way. (b) Tokens live only in chrome.storage.session, so every browser restart drops the pairing and the user must pair again with step-up. Opus designs: frame handling (inject only into frames whose own origin is an adapter host, top-level origin recorded and shown, clickjacking and nested-frame rules, fixture variants for embeds) and, per D-24, whether to keep session-only tokens or persist the refresh token wrapped by a non-extractable WebCrypto key with a shorter absolute lifetime. Sonnet implements and adds a clear 'pair again' state in the side panel.
- **Acceptance criteria:** (1) A fixture job embedded in an iframe on another origin is filled; a frame on a non-adapter origin is never touched (2) The extension still never clicks submit (existing bundle and Semgrep checks pass) (3) Pairing behaviour matches the ADR for D-24 and is covered by an e2e restart test (4) Side panel shows an actionable not-paired state
- **Tests:** Extension e2e with embed fixtures | Unit tests for frame acceptance
- **Files likely affected:** `docs/design/T-726.md`, `apps/extension/src/manifest.ts`, `apps/extension/src/content/*`, `apps/extension/src/background/*`, `fixtures/ats/**`
- **Why this model:** Opus designs the frame trust rules and token storage trade-off (extension background is an invariant carrier); Sonnet builds.

### T-727 — Schema and repo tooling debt

- **Model:** Sonnet 5.5 (Opus review) · **Size:** M · **Priority:** MEDIUM · **Lane:** P (Platform)
- **Depends on:** —
- **Blocked by decisions:** —
- **Hot files / collision group:** `packages/db/migrations/meta`
- **Delivers:** F-23. The drizzle snapshot chain is broken (19 snapshots for 40 migrations), so `drizzle-kit generate` fails and migrations are hand-written with nothing proving the TypeScript schema matches the migrated database; `docs/plan/tools/__pycache__` is committed and changes whenever the generator runs; list routes for answers, experience, contacts, needs-you, interviews, agent actions and support grants return unbounded arrays; test fixtures for five web sources are imported by the production instrumentation bundle. Deliver: a repaired snapshot chain; a CI test that diffs the Drizzle schema against a database migrated from empty (columns, types, nullability, indexes); untrack the cache and ignore it; cursor pagination (limit, next cursor) on the listed routes with the typed client updated; fixtures loaded by dynamic import only when the e2e flag is allowed; a `tools/plan/status.py` that prints each roadmap item's merged state from commit subjects, counting `T-xxx-design:` separately from `T-xxx:`.
- **Acceptance criteria:** (1) `drizzle-kit generate` on main produces no diff (2) Schema-versus-database drift test fails on a deliberately mismatched column (3) No __pycache__ tracked (4) Listed routes cap page size at 100 and return a cursor (5) The production web bundle contains no fixture module (bundle test) (6) status.py reports T-409 as design-only
- **Tests:** Drift test | Contract tests for pagination | Bundle content test
- **Files likely affected:** `packages/db/migrations/meta/*`, `packages/db/src/drift.ts`, `packages/contracts/src/routes/*.ts`, `apps/api/src/**/routes.ts`, `apps/web/src/instrumentation.ts`, `.gitignore`, `tools/plan/status.py`
- **Why this model:** Bounded cleanups; Opus review for the packages/db part.

### T-728 — Full-stack system test of the core journey

- **Model:** Opus 5.5 · **Size:** L · **Priority:** CRITICAL · **Lane:** P (Platform)
- **Depends on:** T-703, T-704, T-705, T-706, T-707, T-708
- **Blocked by decisions:** —
- **Hot files / collision group:** `tools/system-test`
- **Delivers:** F-24. Every package is tested alone and the web and extension are tested against fixtures; the product has never run end to end, which is how F-01 to F-08 stayed invisible. Build one system test on the dev stack (fake auth provider, LLM replay, fixture ATS sites and boards, no network): sign in, finish onboarding, import a resume, discovery pulls fixture boards, enrichment and matching fill the queue, accept a job, the draft workflow reaches ready for review, edit and approve, the extension fills the fixture form, the user's submit is observed, a snapshot is stored, a fixture confirmation email moves the application to acknowledged, and a posting removed from its board closes. Runs in CI on every PR to main and nightly with timing output.
- **Acceptance criteria:** (1) The journey passes from a clean database with no manual step (2) No request leaves the machine except to loopback fixtures (egress guard asserts) (3) A deliberate break in any one link (for example removing the draft consumer) fails the test with a message naming the stuck state (4) Runtime under 10 minutes in CI
- **Tests:** The system test itself | Mutation check listed above run once and recorded in the PR
- **Files likely affected:** `tools/system-test/**`, `scripts/dev-stack.sh`, `.github/workflows/ci.yml`, `fixtures/**`
- **Why this model:** Crosses every boundary and exercises the real-employer guard; needs judgement about what to assert.

### T-729 — Load and capacity baseline

- **Model:** Sonnet 5.5 · **Size:** M · **Priority:** MEDIUM · **Lane:** P (Platform)
- **Depends on:** T-701, T-715
- **Blocked by decisions:** —
- **Hot files / collision group:** `tools/load`
- **Delivers:** F-25. There are no load tests or capacity numbers: connection pool sizes, task counts, the single database that holds OLTP, vectors, the DBOS system schema and the outbox, and instance classes in infra/src/config.ts are untested guesses. Deliver scripted load for the hot API routes (queue list, applications list, needs-you, fill-session, auth/me) and worker throughput (outbox drain, match runs, enrichment in replay) on the seeded dataset; record p50, p95, error rate, database connections and CPU; write the capacity sheet (users per API task, match runs per worker hour, when to add a read replica or split the vector store) and set autoscaling targets from it.
- **Acceptance criteria:** (1) Results are reproducible with one command and stored under docs/runbooks/capacity.md (2) Each hot route has a stated p95 budget that the nightly job enforces (3) Pool size and task count in infra are justified by a measured number
- **Tests:** Nightly load job against the dev stack
- **Files likely affected:** `tools/load/**`, `docs/runbooks/capacity.md`, `infra/src/config.ts`
- **Why this model:** Scripted measurement with a clear output.

### T-730 — Phone viewport e2e for the core screens

- **Model:** Sonnet 5.5 · **Size:** S · **Priority:** HIGH · **Lane:** U (User-facing UI)
- **Depends on:** T-719
- **Blocked by decisions:** —
- **Hot files / collision group:** `apps/web/e2e`
- **Delivers:** Mobile readiness review (2026-12-20). The UI kit's visual tests run at 390px, but no app e2e runs at a phone width, so a screen can regress on phones unseen. Add a 390x844 Playwright project (touch, mobile user agent) to apps/web/e2e covering Today, review approve, Needs you and Inbox, with a check that every interactive control is at least 44px tall (24px for `size: 'sm'` inside tables and cards, per docs/design/T-719.md), that nothing scrolls sideways at 320 CSS px (WCAG 1.4.10), and that the drawer navigation opens, traps focus and closes.
- **Acceptance criteria:** (1) The phone project runs in CI next to the desktop one (2) Tap-target and no-horizontal-scroll checks fail on a deliberately broken fixture (3) Drawer navigation is driven by keyboard and touch in the test
- **Tests:** Playwright phone project | Negative fixture for the tap-target check
- **Files likely affected:** `apps/web/e2e/**`, `apps/web/playwright.config.ts`
- **Why this model:** Mechanical test setup against an existing design; Sonnet.

### T-731 — Installable web app and service-worker CSP for push

- **Model:** Sonnet 5.5 (Opus review) · **Size:** S · **Priority:** HIGH · **Lane:** I (Inbox & insights)
- **Depends on:** T-717
- **Blocked by decisions:** —
- **Hot files / collision group:** `apps/web/lib/csp`
- **Delivers:** Mobile readiness review (2026-12-20). iPhones deliver web push only to a site added to the Home Screen, and that needs a web app manifest; apps/web has none. The CSP (apps/web/src/lib/csp.ts) has no worker-src, so it falls back to script-src, where 'strict-dynamic' makes browsers ignore 'self' and can block the service worker T-717 registers. Add a manifest (name, icons, display standalone, start_url, theme colours from the T-719 tokens) and icons; add `worker-src 'self'` and `manifest-src 'self'` to the CSP; serve the service worker from the app origin with a strict scope; on iOS Safari outside standalone mode, the push setting explains Add to Home Screen instead of offering a button that cannot work.
- **Acceptance criteria:** (1) A production build registers the service worker under the production CSP (Playwright, no CSP violation reported) (2) The manifest is valid and the app is installable in Chromium (3) The iOS not-installed state is covered by a unit test of the push setting view (4) CSP tests still assert no 'unsafe-inline' or 'unsafe-eval' in production
- **Tests:** Playwright against a production build | CSP unit tests | Push setting view tests
- **Files likely affected:** `apps/web/src/lib/csp.ts`, `apps/web/src/app/manifest.ts`, `apps/web/public/**`, `apps/web/src/app/(app)/settings/notifications/*`
- **Why this model:** Small, specified change; Sonnet builds, Opus reviews because the CSP is a security control.

### T-732 — Phone-to-desktop handoff for applying

- **Model:** Opus 5.5 design → Sonnet 5.5 impl (Opus review) · **Size:** M · **Priority:** MEDIUM · **Lane:** A (Apply engine)
- **Depends on:** T-707, T-708
- **Blocked by decisions:** —
- **Hot files / collision group:** `apps/web/app/applications`
- **Delivers:** Mobile readiness review (2026-12-20). Applying runs in the desktop extension (D-02), and mobile browsers have no Chrome extensions, so on a phone a user can review but not finish a One-tap application, and nothing carries that work to the computer. Opus designs: approving a One-tap job on a phone puts it in a 'Ready to submit on your computer' list (a state or flag reached only through core/state-machine.transition), which the extension side panel and the web Applications screen show first, with an optional reminder through the T-717 pipeline; Manual-lane and Workday jobs on a phone show the posting link with each prepared answer copyable (S3 fields never rendered in the copy sheet unless the user opens them, and never sent to a model). Sonnet builds the API, the list in web and side panel, and the copy sheet.
- **Acceptance criteria:** (1) A job approved at 390px appears first in the side panel's list on a paired desktop (2) The handoff never submits anything; the extension still never clicks submit (3) Copy sheet renders answers as text only and S3 fields stay hidden until opened (4) State changes go through the state machine and are audited
- **Tests:** API integration tests | Web e2e at phone width | Extension e2e for the ready list
- **Files likely affected:** `docs/design/T-732.md`, `apps/api/src/applications/*`, `packages/contracts/src/routes/*`, `apps/web/src/app/(app)/applications/*`, `apps/extension/src/sidepanel/*`
- **Why this model:** Opus designs the state and S3 handling; Sonnet builds.
- **Unblocks:** T-743

### T-733 — ADR: native app client contract (docs only)

- **Model:** Opus 5.5 · **Size:** S · **Priority:** MEDIUM · **Lane:** S (Security)
- **Depends on:** —
- **Blocked by decisions:** —
- **Hot files / collision group:** `docs/adr`
- **Delivers:** Mobile readiness review (2026-12-20). The API is already a typed contract (Zod routes, generated openapi.json and client) and the extension proves a token audience, but nearly every route allows only the 'web' audience and step-up is hard-limited to web (apps/api/src/routing/defineRoute.ts). Write an ADR, not code, that keeps a native app cheap later: reserve a 'mobile' audience with PKCE pairing through ASWebAuthenticationSession / Android Custom Tabs on the extension's model, refresh tokens in Keychain/Keystore, passkey step-up for the mobile audience, native push (APNs/FCM) as a later provider column on push_subscriptions via expand/contract, and the rule that apps/web holds no business logic (every action is an API route in packages/contracts). Add a lint or test that fails if a web server action writes data other than through the API client.
- **Acceptance criteria:** (1) ADR accepted in docs/adr with the ADR lint passing (2) Doc 04 section 2 cites the no-business-logic-in-web rule (3) The guard test exists and fails on a planted violation
- **Tests:** ADR lint | Guard test with a planted violation
- **Files likely affected:** `docs/adr/*.md`, `docs/plan/04_ARCHITECTURE.md`, `apps/web/src/lib/*.test.ts`
- **Why this model:** Security-relevant architecture decision; Opus writes it, no build.


---

# W8 — Audit 2 remediation: prove it, trace it, keep it fast

### T-801 — Session lookup no longer signs an active user out

- **Model:** Sonnet 5.5 (Opus review) · **Size:** S · **Priority:** CRITICAL · **Lane:** S (Security)
- **Depends on:** —
- **Blocked by decisions:** —
- **Hot files / collision group:** `apps/api/src/routing`
- **Delivers:** F-26. `GET /v1/auth/me` is in the `auth` rate class (10 a minute per user), and the web server calls it once for every page render and every server action; `fetchSession` turns any failure, a 429 included, into 'no session', and `requireSession` then redirects to /login. Measured in audit 2: the 11th lookup in a minute returns 429, so a person who opens more than ten pages or actions in a minute is sent to sign in although the session is valid. Give session lookup its own rate class sized for browsing (for example 600 a minute per user, still per user and still in the shared store), keep `auth` for the routes that create or change credentials, and make the web tell 'rate limited' and 'API unavailable' apart from 'signed out': show a retry state, never the sign-in redirect, and never grant access.
- **Acceptance criteria:** (1) A signed-in user gets 200 from /v1/auth/me for 120 lookups in one minute (API test on the real limiter) (2) A 429 or a 5xx from the session lookup renders the retry state and does not redirect to /login or clear cookies (web test) (3) A 401 still redirects to /login; no failure mode grants access (4) Sign-in, callback, step-up and pairing routes keep the 10 a minute class (authz matrix or contract test pins the class of every /v1/auth route)
- **Tests:** API rate-class test over the shared KvStore | Web unit tests for fetchSession outcomes | System test: 30 page loads in a minute stay signed in (T-810)
- **Files likely affected:** `packages/contracts/src/routes/auth.ts`, `apps/api/src/routing/defineRoute.ts`, `apps/web/src/lib/api-session.ts`, `apps/web/src/lib/session.ts`
- **Why this model:** Small and specified; Opus review because it changes an auth limit.
- **Unblocks:** T-810

### T-802 — The API sees the visitor's address, not the web server's

- **Model:** Opus 5.5 design → Sonnet 5.5 impl (Opus review) · **Size:** M · **Priority:** CRITICAL · **Lane:** S (Security)
- **Depends on:** —
- **Blocked by decisions:** —
- **Hot files / collision group:** `apps/web/src/lib`
- **Delivers:** F-27. The web server calls the API over Service Connect (`API_INTERNAL_ORIGIN`) and forwards only cookies, so for sign-in start, the sign-in callback and every other server-side call the API's `req.ip` is the web task. Only the unsubscribe calls forward the visitor address (`clientIpOf` in apps/web/src/lib/notify-api.ts). Effects: every anonymous visitor shares one `ip:` bucket per web task, so the whole product gets about ten sign-in starts a minute per task (measured: the 10th call from one address returns 429); the callback-failure lockout keyed on the address locks sign-in for everyone behind that task; audit `ip_hash`, the new-device notice and the address given to the identity provider record the web task. Opus designs the trust rule (which caller may assert an address, what the API does with a forwarded value that arrives through the public load balancer, IPv6 and malformed values, a signed or network-bound assertion versus the hop count) and Sonnet builds it in the one server API helper so no call site can forget it.
- **Acceptance criteria:** (1) Sign-in start and callback made through the web reach the API with the visitor's address (system test with two client addresses) (2) Twenty visitors on different addresses can start sign-in in the same minute through one web task; one address is still limited at ten (3) A callback-failure lockout for one address does not block another address (4) A forwarded address sent by a browser directly to the public API host is ignored (test) (5) The forwarding code exists in exactly one module of apps/web (guard test) (6) audit_events.ip_hash for a web sign-in is derived from the visitor address
- **Tests:** API unit tests for the trust rule | Web helper tests | System test with two addresses
- **Files likely affected:** `docs/design/T-802.md`, `apps/web/src/lib/server-api.ts`, `apps/web/src/lib/auth-flow.ts`, `apps/web/src/lib/notify-api.ts`, `apps/api/src/app.ts`, `infra/src/constructs/service-env.ts`
- **Why this model:** Opus designs who may assert a client address (a spoofable address defeats lockouts and audit); Sonnet builds.
- **Unblocks:** T-810

### T-803 — Deletion request revokes sessions; optional hooks cannot go unwired silently

- **Model:** Sonnet 5.5 (Opus review) · **Size:** M · **Priority:** HIGH · **Lane:** S (Security)
- **Depends on:** —
- **Blocked by decisions:** —
- **Hot files / collision group:** `apps/api/src/compose`
- **Delivers:** F-28. docs/design/T-210.md says a deletion request revokes every session in the same request. `createPrivacyService` takes an optional `revokeSessions` and calls it as `opts.revokeSessions?.(userId)`, but `composeApi` never passes it (the TODO in apps/api/src/compose.ts), so a person who asks for deletion on a stolen or shared session leaves that session live for the 7-day grace period. The same pattern hides three billing signals: `onStale` and `onDuplicateCustomers` in apps/workers/src/billing/reconcile.ts and `onExpired` in billing/meter.ts are never supplied by the worker composition. Deliver: wire `revokeSessions` (user id to provider id lookup, revoke at the provider, bump the not-before so existing cookies stop at once, keep the one session the request came from able to see status and cancel, as the design says); wire the three billing hooks to a log line and a metric; extend tools/ci/dead-factories.ts (or a sibling check) so every optional function-typed dependency of a composed factory is either supplied by a composition root or listed with the item that will supply it.
- **Acceptance criteria:** (1) After POST deletion, every other session of that user gets 401 on its next request (integration test over the real stores) (2) The requesting session can still read deletion status and cancel (3) A planted optional hook that no composition supplies fails the new check; the list of waivers only shrinks (4) Billing reconcile logs and counts stale users and duplicate customers; meter counts expired rows
- **Tests:** API integration test for session revocation on deletion | Self-test fixture for the optional-hook check | Worker unit tests for the three hooks
- **Files likely affected:** `apps/api/src/compose.ts`, `apps/api/src/privacy/service.ts`, `apps/workers/src/runtime/boot-general.ts`, `apps/workers/src/billing/*`, `tools/ci/dead-factories.ts`
- **Why this model:** Specified by an existing design; Opus review because it touches session revocation.

### T-804 — Web sends HSTS and reports CSP violations

- **Model:** Sonnet 5.5 (Opus review) · **Size:** S · **Priority:** MEDIUM · **Lane:** S (Security)
- **Depends on:** —
- **Blocked by decisions:** —
- **Hot files / collision group:** `apps/web/lib/csp`
- **Delivers:** F-29. The API and the admin console send Strict-Transport-Security; the web app, the origin people type, does not (`securityHeaders()` in apps/web/src/lib/csp.ts has no such header and infra adds none). The CSP has no `report-to` or `report-uri`, so a blocked script in production, whether an attack or our own regression, is invisible. Add HSTS (two years, includeSubDomains) on staging and prod responses, and a CSP reporting endpoint: a public, rate-limited, body-capped API route that accepts the report JSON, drops everything except directive, blocked origin, document path without query, and counts it as a metric with an alarm on a sustained rate.
- **Acceptance criteria:** (1) Every web response in a production build carries Strict-Transport-Security (e2e against the production build) (2) The CSP names the reporting endpoint and a violation planted in a test page is counted (3) The report route stores no URL query, no cookie and no user id, and is on the public allow-list with its own rate class (4) CSP tests still assert no 'unsafe-inline' or 'unsafe-eval' in production
- **Tests:** Web header tests | API route test for the report schema and limits
- **Files likely affected:** `apps/web/src/lib/csp.ts`, `apps/web/src/proxy.ts`, `packages/contracts/src/routes/*`, `apps/api/src/routes/*`, `infra/src/constructs/observability.ts`
- **Why this model:** Small, specified; Opus review because the CSP and the public allow-list are security controls.

### T-805 — Trace ids from the click to the worker to the model call

- **Model:** Opus 5.5 design → Sonnet 5.5 impl (Opus review) · **Size:** M · **Priority:** HIGH · **Lane:** P (Platform)
- **Depends on:** —
- **Blocked by decisions:** —
- **Hot files / collision group:** `packages/db/src/outbox`
- **Delivers:** F-42. Doc 06 asks that every sensitive action be traceable, but the trace stops in several places. The outbox payload's `trace` carrier is optional in all 26 topics and 9 of 17 publishing modules never pass it (billing webhook and sync, resume import, file scan, both privacy requests, export, match refresh, ready reminder), so those workflows start a new trace. State transitions are written with `traceId: null` in review approval (apps/api/src/applications/review-actions.ts:42), the extension's fill and submit reports (apps/api/src/extension/service.ts), prepared answers and drafts (packages/db/src/application-answers.ts, application-drafts.ts), and the `account.delete.request` audit row has neither trace nor session id. The web server sends no `traceparent`, so one page render is several unrelated API traces. Opus designs the rule (carrier required in the `enqueueOutbox` and `transition` types with an explicit `system` origin for scheduled work, where the id comes from in each process, what is stored in application_events, audit_events and llm_calls); Sonnet applies it and adds the web `traceparent`.
- **Acceptance criteria:** (1) `enqueueOutbox` and `transition` do not compile without a trace origin; no production call passes a null trace id (grep test) (2) For the system journey, one query by trace id returns the API request, the outbox row, the workflow steps, the llm_calls rows and the application_events row of the same action (3) Every audit event written from a web request has trace_id and session_id (4) The web server sends traceparent on every API call and the API adopts it
- **Tests:** Type-level tests | System test assertion joining tables by trace id | Unit tests for carrier inject and extract
- **Files likely affected:** `docs/design/T-805.md`, `packages/contracts/src/applications.ts`, `packages/db/src/outbox.ts`, `packages/core/src/state-machine/*`, `apps/api/src/**`, `apps/workers/src/**`, `apps/web/src/lib/server-api.ts`
- **Why this model:** Touches the state machine and outbox signatures (invariant carriers); Opus fixes the rule, Sonnet does the mechanical sweep.
- **Unblocks:** T-817

### T-806 — Database: foreign-key indexes, pool wait limit and a column grant

- **Model:** Sonnet 5.5 (Opus review) · **Size:** M · **Priority:** HIGH · **Lane:** D (Data & discovery)
- **Depends on:** —
- **Blocked by decisions:** —
- **Hot files / collision group:** `packages/db/migrations`
- **Delivers:** F-30, F-31, F-32. On a database migrated from empty, 45 foreign keys have no index that starts with their columns. The costly ones: `matches.job_id` (matches is users times jobs; every job close, job purge and per-job lookup scans it), `applications.match_id` and `applications.profile_id`, `auto_attempts.user_id` (ON DELETE CASCADE, so account deletion scans the table), `outcome_facts.application_id`, `interview_items.application_id`, `prep_packs.application_id`, `attempt_traces.application_id`, `contacts.job_id`. `createPool` sets no `connectionTimeoutMillis`, so when the pool is exhausted a request waits for a connection until the 30 s request timeout instead of failing fast, and the worker and privacy logins have no `statement_timeout`. `companies.added_by_user_id` is readable by every signed-in user through the table-level SELECT grant to autopilot_app. Deliver: indexes for the foreign keys that sit on a delete or lookup path (created CONCURRENTLY, in expand migrations), a catalog test that fails on a new unindexed foreign key unless it is listed with a reason, a pool acquire timeout with a typed `unavailable` error and metric, a statement timeout for worker and privacy logins sized from the slowest scheduled job, and a column-level grant that hides `added_by_user_id` from the app role.
- **Acceptance criteria:** (1) Catalog test: no foreign key without a covering index outside an allow-list where each entry has a reason (2) Closing 1,000 jobs with 1,000,000 matches present uses an index scan on matches (EXPLAIN in the benchmark) (3) With the pool exhausted, a request fails with 503 within the configured wait and the pool-wait metric is emitted (4) autopilot_app cannot select companies.added_by_user_id (integration test on the real login) (5) Migrations are expand-only and add the new indexes to the drift test
- **Tests:** Catalog integration test | Benchmark case in packages/db/src/bench | Pool timeout test
- **Files likely affected:** `packages/db/migrations/*`, `packages/db/src/schema/*`, `packages/db/src/client.ts`, `packages/db/src/security.int.test.ts`, `packages/db/src/bench/*`
- **Why this model:** Mechanical once listed; Opus review because packages/db is an invariant carrier.

### T-807 — One query at a time on a transaction

- **Model:** Sonnet 5.5 (Opus review) · **Size:** S · **Priority:** MEDIUM · **Lane:** P (Platform)
- **Depends on:** —
- **Blocked by decisions:** —
- **Hot files / collision group:** `tools/eslint`
- **Delivers:** F-33. Five places start several queries on one transaction client with Promise.all (apps/api/src/insights/service.ts:76, practice/service.ts:108, profiles/resolved.ts:63, profiles/service.ts:70 and :261). node-postgres queues them, so nothing runs in parallel, it prints a deprecation warning in the integration run, and pg 9 removes the behaviour. Make them sequential (or one statement where that is natural) and add a lint rule next to `no-io-in-db-tx` that rejects Promise.all, allSettled or race over calls on the same transaction variable.
- **Acceptance criteria:** (1) The integration suite prints no 'already executing a query' warning (2) The lint rule fails on a planted Promise.all over one tx and passes on separate transactions (3) No behaviour change: existing tests pass unchanged
- **Tests:** Rule tests with valid and invalid fixtures
- **Files likely affected:** `tools/eslint/*`, `apps/api/src/insights/service.ts`, `apps/api/src/practice/service.ts`, `apps/api/src/profiles/*.ts`
- **Why this model:** Mechanical; Opus review of the rule because it guards the transaction helper.

### T-808 — Coverage is measured and cannot fall

- **Model:** Sonnet 5.5 · **Size:** M · **Priority:** HIGH · **Lane:** P (Platform)
- **Depends on:** —
- **Blocked by decisions:** —
- **Hot files / collision group:** `.github/workflows`
- **Delivers:** F-35. CI runs `pnpm test -- --coverage`, but no coverage provider is installed and the flag after `--` is ignored: the job prints no coverage and enforces nothing. Audit 2 measured it with a temporary provider: unit tests alone cover 57% of lines and 50% of branches; unit plus integration cover 81% of lines; the web app is at 31%, packages/ui 42%, ats-adapters 29% and the runner under 1% outside browser tests, and 70 source files are touched by no unit or integration test. Deliver: `@vitest/coverage-v8` pinned; coverage collected for the unit and integration projects and merged; a committed floor per package set at today's measured value rounded down, which a PR may raise and never lower (ratchet file with a check); a 90% line and 80% branch floor for the invariant carriers in doc 09 section 3; a rule that changed lines in a PR are at least 80% covered; the summary table in the job summary.
- **Acceptance criteria:** (1) The unit and integration jobs print merged coverage and fail when a package drops below its floor (2) Lowering a floor in the ratchet file fails CI unless the PR carries the documented override label (3) Invariant-carrier packages meet 90% lines and 80% branches or are listed with a dated exception (4) A PR that adds an untested 40-line module fails the changed-lines rule (self-test)
- **Tests:** Self-test fixtures for the ratchet and changed-lines checks
- **Files likely affected:** `package.json`, `vitest.config.ts`, `.github/workflows/ci.yml`, `tools/ci/coverage.ts`, `tools/ci/coverage-floors.json`
- **Why this model:** Tooling with a measurable result.
- **Unblocks:** T-816

### T-809 — Browser and system tests are part of the merge gate; nightly failures reach someone

- **Model:** Sonnet 5.5 (Opus review) · **Size:** S · **Priority:** HIGH · **Lane:** S (Security)
- **Depends on:** —
- **Blocked by decisions:** —
- **Hot files / collision group:** `.github/workflows`
- **Delivers:** F-36. `ci-ok`, the one check the merge rule reads, does not need `fixtures-e2e` (33 browser test files: web, extension, adapters, runner), and the full-stack system test is a separate workflow, so a red browser or system run does not turn the gate red. Main has no branch protection (CO-4, cole's step), so the gate is a habit of the runners. The nightly system, load and security workflows only show red on the Actions tab. Deliver: `fixtures-e2e` and the system job in the `needs` of `ci-ok` (system moves into ci.yml or is called as a reusable workflow); the infra tests run in the gate when infra or the lockfile changes and report success otherwise; every scheduled workflow opens or updates one issue on failure and closes it on the next green run, the way `scheduled-security` already does for advisories; docs/runbooks/branch-protection.md lists `ci-ok` as the only required check so CO-4 is one setting.
- **Acceptance criteria:** (1) A PR with a failing browser test or a failing system journey has a red ci-ok (shown once on a draft PR and recorded) (2) A failed nightly run opens an issue with the run link; the next green run closes it (3) All actions stay pinned by SHA and the workflow lint passes (4) Total gate time stays under 20 minutes
- **Tests:** Workflow lint | tools/deploy/workflow.test.ts style test that pins the needs list of ci-ok
- **Files likely affected:** `.github/workflows/ci.yml`, `.github/workflows/system.yml`, `.github/workflows/nightly-load.yml`, `docs/runbooks/branch-protection.md`, `tools/ci/*`
- **Why this model:** Small workflow change; Opus review because CI gates are a security control (T-003).

### T-810 — System regression pack: the journeys after the first one

- **Model:** Opus 5.5 · **Size:** L · **Priority:** HIGH · **Lane:** P (Platform)
- **Depends on:** T-801, T-802
- **Blocked by decisions:** —
- **Hot files / collision group:** `tools/system-test`
- **Delivers:** F-37. The system test is one happy path for one user. Nothing at that level covers a second user, limits under ordinary use, or the flows around the core journey, which is how F-26 and F-27 reached main with every check green. Add journeys on the same harness (real processes, scripted LLM, fixture network, egress guard), each a separate file so they can run in parallel shards: (1) two users at once, each sees only their own queue, applications, files and audit trail; (2) a browsing session of 30 page loads and 10 actions in a minute stays signed in, and sign-in from two addresses is limited separately; (3) the daily and weekly application caps and a billing block stop a draft with the right needs-you item; (4) export request to download, then deletion request, cancel, request again, and the deletion engine removes the account while the other user is untouched; (5) sign out everywhere and an expired session; (6) a failed model call, a dead outbox row and a closed posting each end in a visible, recoverable state; (7) two API tasks behind one store: pairing, revocation and limits hold across them. Each journey names the acceptance criteria it proves (T-812).
- **Acceptance criteria:** (1) Each journey passes from a clean database and fails when its link is broken (one mutation per journey recorded in the PR) (2) Journeys run in at most four shards and the system gate stays under 10 minutes (3) No journey reaches a real host (egress guard) (4) Journey 2 fails on the code as of audit 2 and passes after T-801 and T-802
- **Tests:** The journeys themselves | Recorded mutation per journey
- **Files likely affected:** `tools/system-test/**`, `fixtures/**`, `.github/workflows/system.yml`
- **Why this model:** Needs judgement about what to assert across every boundary; same reason T-728 was Opus.

### T-811 — Web server actions tested against the real API

- **Model:** Sonnet 5.5 · **Size:** M · **Priority:** MEDIUM · **Lane:** U (User-facing UI)
- **Depends on:** —
- **Blocked by decisions:** —
- **Hot files / collision group:** `apps/web/src/app`
- **Delivers:** F-37. The 23 web browser test files run against in-process fixture sources or a fake API, so the web code that talks to the real API, 24 `actions.ts` files (about 1,800 lines) and the `*-api.ts` clients, is exercised only by the one system journey; coverage shows every server action at 0% outside browser tests. Add a test harness that boots the API in process (the existing `buildApp` with memory stores and the fake provider) and runs each server action against it with a real session cookie: happy path, validation failure, step-up required, 401, 429 and 5xx, asserting the redirect or state each returns and that no API error text reaches the page.
- **Acceptance criteria:** (1) Every exported server action has at least a happy-path and a failure test against the in-process API (2) A response-shape change in a route contract fails a web test, not only the typecheck (3) apps/web line coverage rises from 31% to at least 60% (floor raised in T-808's file)
- **Tests:** Vitest unit project, no browser
- **Files likely affected:** `apps/web/src/app/(app)/**/actions.test.ts`, `apps/web/src/lib/*-api.test.ts`, `apps/web/test/api-harness.ts`
- **Why this model:** Repetitive tests over typed routes; Sonnet.

### T-812 — Every acceptance criterion points at a test

- **Model:** Sonnet 5.5 · **Size:** M · **Priority:** HIGH · **Lane:** P (Platform)
- **Depends on:** —
- **Blocked by decisions:** —
- **Hot files / collision group:** `tools/plan`
- **Delivers:** F-38. The plan has 108 items with 321 acceptance criteria. Security requirements are traced to tests by the launch-gate register, but product criteria are not: 31 items have a test whose title names a criterion, nine items are named in no test file at all, and nothing fails when a criterion has no test. Build `tools/plan/trace.py`: give each criterion a stable id (`T-xxx AC n`, its position in items.py), find tests whose title or describe block carries that id, and write docs/plan/16_TRACEABILITY.md (item, criterion, test file and title, or the reason it is checked another way: manual, provider, design-only). CI runs it in check mode: every criterion of a wave 8 or later item must resolve; earlier waves are reported with a count that may only go down. The PR template asks for the ids.
- **Acceptance criteria:** (1) The matrix is generated, committed and fresh in CI (2) A wave 8 item with a criterion that no test names fails the check (3) The count of untraced earlier criteria is recorded and a PR that raises it fails (4) Renaming a test that carries an id fails the check until the matrix is regenerated
- **Tests:** pytest for trace.py with fixture items and test files
- **Files likely affected:** `tools/plan/trace.py`, `tools/plan/test_trace.py`, `docs/plan/16_TRACEABILITY.md`, `.github/workflows/ci.yml`, `.github/pull_request_template.md`
- **Why this model:** Scripted and checkable.

### T-813 — Web performance budgets

- **Model:** Sonnet 5.5 · **Size:** S · **Priority:** MEDIUM · **Lane:** U (User-facing UI)
- **Depends on:** —
- **Blocked by decisions:** —
- **Hot files / collision group:** `apps/web/e2e`
- **Delivers:** F-34. The API has p95 budgets enforced nightly (T-729) and the database has a benchmark; the web app has none: no limit on the JavaScript a route ships, no check on server render time beyond the one Today timing test, and no measure of what a phone on a slow connection gets. Add a budget file per route group (first-load JavaScript, largest chunk, number of API calls per server render), a check that reads the production build's manifest in the existing e2e global setup, and a Playwright trace-free timing of Today, Review and Applications at a throttled phone profile with a stated budget.
- **Acceptance criteria:** (1) A route that exceeds its JavaScript budget fails the check (self-test with a planted import) (2) Budgets are committed with today's values plus 10% and can only be raised with a reason in the file (3) Server render of each core page makes no more API calls than its budget
- **Tests:** Build-manifest budget test | Throttled timing test in the e2e project
- **Files likely affected:** `apps/web/e2e/budget.test.ts`, `apps/web/perf-budgets.json`
- **Why this model:** Mechanical measurement.

### T-814 — Test suite speed and flake control

- **Model:** Sonnet 5.5 · **Size:** M · **Priority:** MEDIUM · **Lane:** P (Platform)
- **Depends on:** —
- **Blocked by decisions:** —
- **Hot files / collision group:** `vitest.config`
- **Delivers:** F-39. The unit run spends 58% of its time importing modules (1,543 modules evaluated 6,259 times), the integration run takes about ten minutes in one serial process, and 67 real-time sleeps in 32 test files wait on the wall clock. Deliver: fake timers or event-based waits in place of sleeps (a lint rule for new ones in tests, with an allow-list for process-level tests); `isolate: false` for packages whose tests share no module state, proven by running each twice in random order; the integration project split into shards with one database per shard; a nightly job that runs the unit and integration suites three times in shuffled order and opens an issue naming any test that failed once.
- **Acceptance criteria:** (1) No setTimeout-based sleep in unit tests outside the allow-list (lint) (2) Unit wall time drops by at least 25% on the CI runner, integration by at least 40% (3) Three shuffled runs are green on main before the change is merged (design decision 2026-12-24: unit tests shuffled one by one, integration files shuffled as whole files with each file's tests in order, per doc 06 section 2) (4) The flake job reports a planted order-dependent test
- **Tests:** Lint rule tests | The shuffled runs
- **Files likely affected:** `vitest.config.ts`, `tools/eslint/*`, `.github/workflows/ci.yml`, `.github/workflows/nightly-flake.yml`, `**/*.test.ts`
- **Why this model:** Mechanical with measurable targets.

### T-815 — Previous release runs on the new schema

- **Model:** Opus 5.5 design → Sonnet 5.5 impl (Opus review) · **Size:** M · **Priority:** MEDIUM · **Lane:** D (Data & discovery)
- **Depends on:** —
- **Blocked by decisions:** —
- **Hot files / collision group:** `tools/deploy`
- **Delivers:** F-40. Deploys migrate first and then roll services, and a failed smoke test rolls the services back, so for a while, and after any rollback, the previous release runs on the new schema. Expand/contract is the rule that makes this safe, but it is kept by review only: no test runs older code against a newer schema, and the rollback path is not rehearsed outside the deploy unit tests. Opus designs the check (which older version: the last deployed tag; which of its tests: a smoke subset marked for compatibility; how a contract migration declares the release that removed the last reader; how the login-role grants are covered). Sonnet builds a CI job that migrates a database with the PR's migrations and runs the previous release's compatibility subset against it, and a rollback rehearsal in the system harness: new schema, old API and workers, the core journey's first five steps.
- **Acceptance criteria:** (1) A PR that drops or renames a column the previous release still reads fails the compatibility job (2) A contract migration passes only when it names the release that stopped using the object and that release is deployed (3) The rehearsal runs nightly and on PRs that touch migrations
- **Tests:** Self-test with a planted breaking migration | The rehearsal
- **Files likely affected:** `docs/design/T-815.md`, `tools/deploy/compat.ts`, `.github/workflows/ci.yml`, `packages/db/migrations/*`, `tools/system-test/**`
- **Why this model:** Opus designs the version and contract rules (a wrong rule gives false safety on the database); Sonnet builds.

### T-816 — Mutation testing on the invariant carriers

- **Model:** Sonnet 5.5 (Opus review) · **Size:** M · **Priority:** MEDIUM · **Lane:** S (Security)
- **Depends on:** T-808
- **Blocked by decisions:** —
- **Hot files / collision group:** `tools/ci`
- **Delivers:** F-41. Line coverage of the code that carries the product's rules is high (packages/core 97%, crypto 99%, llm-gateway 94%), but coverage says the lines ran, not that a test would notice a wrong one. Nothing measures that. Run a mutation tool (StrykerJS with the Vitest runner) on core/state-machine, core/policy, core/provenance, the ats-core submit gate and guard, crypto, and the API routing layer (defineRoute, authz); record the score; kill or justify every surviving mutant in those modules; run it nightly and on PRs that touch them with a floor at the recorded score.
- **Acceptance criteria:** (1) Mutation score for each listed module is recorded in the repo and enforced as a floor (2) Every surviving mutant is either killed by a new test or listed with a reason (3) The PR job runs only for changed carrier files and finishes in under 10 minutes
- **Tests:** The mutation run | New tests that kill survivors
- **Files likely affected:** `stryker.config.json`, `tools/ci/mutation-floors.json`, `.github/workflows/ci.yml`, `packages/core/src/**/*.test.ts`, `packages/ats-core/src/guard/*.test.ts`
- **Why this model:** Tool setup plus targeted tests; Opus review because the new tests define the invariants.

### T-817 — The web tier logs, traces and alarms

- **Model:** Sonnet 5.5 (Opus review) · **Size:** M · **Priority:** HIGH · **Lane:** U (User-facing UI)
- **Depends on:** T-805
- **Blocked by decisions:** —
- **Hot files / collision group:** `apps/web/src/instrumentation`
- **Delivers:** F-43. The web server is the only process with no observability: `instrumentation.ts` sets up no logger and no `onRequestError`, nothing in apps/web imports the logger or metrics (the scrubber in apps/web/src/lib/scrub.ts has no caller), Next's default handler prints raw error text and stacks to stdout with no redaction, the error page shows a digest that matches no structured log line, and the only load-balancer alarm counts 5xx generated by the balancer, not by the web or API targets. Deliver: the shared redacting logger in the web server; `onRequestError` that logs route, digest, trace id and error class through the scrubber and never the message of an API error; request and server-action metrics (count, duration, outcome) in the EMF namespace; a target-5xx alarm and a web error-rate alarm; the digest searchable in logs; a client error beacon limited to error class and route.
- **Acceptance criteria:** (1) A thrown server error produces one structured log line with digest and trace id and no S2 or S3 value (test with a planted secret in the error message) (2) The digest a user sees finds that line (3) Web 5xx and error-rate alarms exist in infra and are covered by the alarm tests (4) No raw console output from the web server in a production build (test)
- **Tests:** Instrumentation unit tests | Infra alarm tests | Log-redaction test
- **Files likely affected:** `apps/web/src/instrumentation.ts`, `apps/web/src/lib/scrub.ts`, `apps/web/src/lib/server-api.ts`, `infra/src/constructs/observability.ts`
- **Why this model:** Bounded; Opus review because unredacted logs are an S3 risk.

### T-818 — Lint warning budget and the largest files

- **Model:** Sonnet 5.5 · **Size:** M · **Priority:** MEDIUM · **Lane:** P (Platform)
- **Depends on:** —
- **Blocked by decisions:** —
- **Hot files / collision group:** `eslint.config`
- **Delivers:** F-44. `pnpm lint` passes with about 300 warnings that nothing tracks: 189 functions over 60 lines, 74 over complexity 10 and 43 files over 400 lines, led by apps/admin/src/app.ts at 1,248 lines (every admin route, page and handler in one file). Warnings only grow. Deliver a committed warning count per rule that CI compares against (a PR may lower it, never raise it); split apps/admin/src/app.ts into route modules behind the same tests; bring the ten most complex functions under the limit; an unused-export report (knip or ts-prune) for apps and packages with the same ratchet.
- **Acceptance criteria:** (1) CI fails when the count of any tracked warning rises (2) apps/admin/src/app.ts is under 400 lines and the admin test suite passes unchanged (3) The warning total drops by at least 60 in this item (4) The unused-export count is recorded and ratcheted
- **Tests:** Self-test for the ratchet | Existing admin unit and integration tests
- **Files likely affected:** `tools/ci/lint.ts`, `tools/ci/lint-budget.json`, `apps/admin/src/**`, `eslint.config.mjs`
- **Why this model:** Mechanical refactor with tests already in place.

### T-819 — Documentation and tooling drift

- **Model:** Sonnet 5.5 · **Size:** S · **Priority:** MEDIUM · **Lane:** P (Platform)
- **Depends on:** —
- **Blocked by decisions:** —
- **Hot files / collision group:** `docs/plan`
- **Delivers:** F-45. Doc 04 section 2, which CLAUDE.md sends every session to for layout and boundaries, does not mention 9 of the 20 packages (agents, billing, config, documents, evals, files, inbox, kv, speech) or apps/admin and apps/runner, and the boundary rules say nothing specific about most of them. `tools/plan/status.py` reports almost every item as not started on a shallow clone (the default for a cloud session) with no warning. apps/api/src/compose.ts still logs 'kv store is per process until T-709' in every deployed environment although T-709 merged, and carries two TODOs for finished items. Deliver: doc 04 section 2 regenerated from the workspace with one line per package (purpose, what it may import) and a test that fails when a package is missing from it; a dependency-cruiser rule per package for its allowed imports; status.py detects a shallow clone and says so (or fetches); stale log lines and TODOs removed, with a lint rule that a TODO must name an open item.
- **Acceptance criteria:** (1) Adding a package without a doc 04 line and a boundary rule fails CI (2) status.py on a depth-1 clone prints a clear error or the right answer, never 'not started' for a merged item (3) No TODO names a merged item (check against status.py) (4) The stale warning is gone and a test pins that boot logs no warning in a correctly configured environment
- **Tests:** Doc test | pytest for the shallow-clone case | Boundary self-test fixtures
- **Files likely affected:** `docs/plan/04_ARCHITECTURE.md`, `.dependency-cruiser.cjs`, `tools/plan/status.py`, `apps/api/src/compose.ts`, `tools/boundaries/*`
- **Why this model:** Small cleanups with checks.

### T-820 — The database keeps an agent draft as it was approved

- **Model:** Opus 5.5 · **Size:** S · **Priority:** HIGH · **Lane:** D (Data & discovery)
- **Depends on:** —
- **Blocked by decisions:** —
- **Hot files / collision group:** `packages/db`
- **Delivers:** Found while reviewing the phone approval flow (T-930 AC 1, the user approves the text they read). 0002_security.sql grants UPDATE on outbound_drafts to autopilot_app and autopilot_worker, and the only trigger on it sets updated_at. The code never updates a draft (packages/db/src/agents.ts inserts it with the action), so what gets sent is the text that was approved only because no code path changes it. Deliver an expand-only migration with a BEFORE UPDATE trigger that refuses any change to a draft's content (channel, recipient name and email, subject, body, fact_ids) or to the row it belongs to (user_id, action_id), from creation, for every role; a catalog test that the trigger exists and is enabled; and an integration test that such an UPDATE by autopilot_app and by autopilot_worker is refused while the existing insert and retention delete still work.
- **Acceptance criteria:** (1) An UPDATE that changes any content or ownership column of an outbound draft is refused for autopilot_app and autopilot_worker, before and after its action is approved (2) The catalog test fails when the trigger is missing, disabled or no longer BEFORE UPDATE on outbound_drafts (3) Inserting a pending action with its draft, and the retention purge's delete, still work
- **Tests:** packages/db integration test against real Postgres | Catalog test
- **Files likely affected:** `packages/db/migrations/*`, `packages/db/src/*.int.test.ts`
- **Why this model:** One trigger; Opus because packages/db is an invariant carrier.


---

# W10 — Job board, zero-click applying and employers

### T-950 — Parallel crawl lanes

- **Model:** Opus 5.5 design → Sonnet 5.5 impl (Opus review) · **Size:** L · **Priority:** HIGH · **Lane:** D (Data & discovery)
- **Depends on:** —
- **Blocked by decisions:** —
- **Hot files / collision group:** `apps/workers/discovery`
- **Delivers:** `discovery.crawl` is one leased job for the whole fleet, 50 boards every 5 minutes (apps/workers/src/discovery/tick.ts), so it tops out near 600 boards an hour. The capacity model (packages/sources/src/core/capacity.ts) needs about 1,980 for 9,000 boards. Opus designs separate lanes per source kind (hiring-system feeds, company sites, other job boards, source finding) so a slow lane cannot hold up another; many workers per lane, each claiming the next due source; a numbered lease per claim so a stalled worker's late write is refused; and a pause state for a source that shows a bot check or a robots.txt refusal. Keep Postgres and DBOS as the queue, the shared per-host budget (T-714) and `FOR UPDATE SKIP LOCKED`. Every source is read once for all users and read whole.
- **Acceptance criteria:** (1) With 9,000 seeded due boards and fake hosts, three workers refresh at least 2,000 boards in a simulated hour without exceeding any host's budget (2) A worker whose lease was taken over cannot write postings or advance the source (test) (3) A lane whose sources all time out does not reduce the throughput of the others (4) A source that answers with a bot check or a robots.txt refusal is paused with a reason and is not retried until its review date
- **Tests:** Integration tests against real Postgres with several workers | Capacity simulation with fake hosts
- **Files likely affected:** `docs/design/T-950.md`, `apps/workers/src/discovery/*`, `packages/contracts/src/schedule.ts`, `packages/sources/src/core/capacity.ts`, `packages/db/migrations/*`
- **Why this model:** Opus designs the lease and lane rules (a wrong one corrupts closures silently); Sonnet builds.
- **Unblocks:** T-971, T-972, T-973, T-821, T-823

### T-951 — Connect the job feeds and source importers already built

- **Model:** Sonnet 5.5 (Opus review) · **Size:** M · **Priority:** HIGH · **Lane:** D (Data & discovery)
- **Depends on:** —
- **Blocked by decisions:** —
- **Hot files / collision group:** `packages/sources`
- **Delivers:** The aggregator readers (Hacker News, The Muse, Arbeitnow), `seedFromDirectory`, `discoverFromPage` and `addUserBoard` have no caller in any app. Give each one: a scheduled job for the readers whose licence note allows it, an operator command for the directory import (idempotent, keeps its attribution), and an API route plus a small web form for a user to add a company careers page. Added pages go through the existing URL safety checks and join the source list only after the board returns at least one job.
- **Acceptance criteria:** (1) Each connected reader writes postings through the same upsert path as the boards and shows its source and licence note (2) Running the directory import twice adds nothing the second time (3) A user-added page that resolves to a private address or a forbidden site (LinkedIn, Indeed, Glassdoor) is refused (4) A user-added page with no jobs is reported to the user and does not join the crawl
- **Tests:** Integration tests per reader with recorded responses | SSRF cases for the add-a-page route
- **Files likely affected:** `apps/workers/src/discovery/*`, `packages/sources/src/aggregators/*`, `packages/sources/src/registry/*`, `apps/api/src/**`, `apps/web/src/**`, `docs/plan/mobile/tools/parity.py`
- **Why this model:** Wiring of tested parts; Opus review because the route fetches user-supplied URLs.
- **Unblocks:** T-967, T-971, T-834, T-894

### T-952 — A user is matched to a job once, however often it is posted

- **Model:** Sonnet 5.5 (Opus review) · **Size:** S · **Priority:** HIGH · **Lane:** D (Data & discovery)
- **Depends on:** —
- **Blocked by decisions:** —
- **Hot files / collision group:** `packages/db/match`
- **Delivers:** The dedupe pass sets `jobs.duplicate_of`, but matching (packages/db/src/match-repo.ts) ignores it, so the same role can enter a queue twice and, with automatic sending, be applied to twice. Match only canonical jobs; when a job becomes a duplicate later, fold its open match into the canonical one without losing the user's decision; refuse a second application to a duplicate of a job already applied to.
- **Acceptance criteria:** (1) Two postings of one role give one match (2) A skip or an application on either copy applies to the role (3) A send for a job whose duplicate was already applied to is refused before any form is opened
- **Tests:** Integration tests against real Postgres
- **Files likely affected:** `packages/db/src/match-repo.ts`, `packages/db/src/dedupe.ts`, `apps/workers/src/dedupe/pass.ts`
- **Why this model:** Small query change; Opus review because packages/db is an invariant carrier.
- **Unblocks:** T-956, T-961

### T-953 — Register of what each application site's terms allow

- **Model:** Opus 5.5 design → Sonnet 5.5 impl (Opus review) · **Size:** M · **Priority:** CRITICAL · **Lane:** S (Security)
- **Depends on:** —
- **Blocked by decisions:** D-25
- **Hot files / collision group:** `packages/core/policy`
- **Delivers:** ADR-0033 sends with zero clicks unless terms or law say otherwise, so the code needs one place that says what each site allows. A typed, versioned register in packages/core/src/policy, one entry per hiring system and optional per-employer override: `auto_allowed`, `one_click` or `manual`, the reason shown to the user, the terms URL, the date read, who read it and a re-read date. Anything missing, unread or past its re-read date is `one_click`. Seed it from the 2026-12-25 reading in doc 17: Greenhouse without a MyGreenhouse login, Lever and Ashby allowed; SmartRecruiters and Workable one click until a lawyer has looked; Workday one click; the rest one click until read. A weekly job stores a hash of each terms page and opens an operator task when it changes; it never changes an entry by itself.
- **Acceptance criteria:** (1) A system with no entry, an unread entry or an expired one resolves to one click (table test) (2) Every `auto_allowed` entry has a terms URL, a read date, a re-read date at most 180 days later and the named person who confirmed it (cole or a lawyer, never a build session) (lint) (3) The seeded entries are one click until that person has confirmed them (4) A changed terms page moves nothing by itself, but raises an operator task and is visible in admin (5) LinkedIn, Indeed and Glassdoor cannot be added (test)
- **Security acceptance (T-005):** (S1) The authorization matrix: confirming without terms_confirmer, or without a security key, is refused; granting takes an admin; the app and worker roles cannot write a confirmation or read the tables [TM-POL-01] (S2) A confirmation binds one entry hash, so editing an entry or withdrawing the confirmation falls back to one click; no migration, seed or fixture writes a confirmation (grep test) [TM-POL-01] (S3) The watcher test: a changed page, an unreachable page and a due re-read each open one task, and no entry or confirmation moves [TM-POL-02]
- **Tests:** Truth table | Register lint
- **Files likely affected:** `docs/design/T-953.md`, `packages/core/src/policy/submission-terms.ts`, `apps/workers/src/**`, `apps/admin/src/**`
- **Why this model:** Opus sets the entry rules and defaults because they carry the legal line; Sonnet builds the table and the watcher.
- **Unblocks:** T-956, T-754

### T-954 — Tell an invisible bot check from one that asks for something

- **Model:** Opus 5.5 · **Size:** M · **Priority:** CRITICAL · **Lane:** A (Apply engine)
- **Depends on:** —
- **Blocked by decisions:** D-26
- **Hot files / collision group:** `packages/ats-core/dom`
- **Delivers:** `detectChallenges` (packages/ats-core/src/dom/challenges.ts) fires on any reCAPTCHA, hCaptcha or Turnstile marker, so a form with a background check looks the same as one showing a puzzle. Return two classes: `passive` (a script, badge or hidden response field with nothing for a person to do) and `interactive` (a visible widget, checkbox or puzzle, an emailed code, a login wall, an unknown kind). Anything uncertain is `interactive`. ADR-0034: code may go on past a passive check without touching it; an interactive check always stops the attempt, also when it appears after the click. SubmitGate takes the class and allows `passive` only when the per-system switch from T-959 is on; until then every check still refuses. No code reads, sets, waits on or replays a check's token, and no user agent, fingerprint, timing or pointer movement is changed to influence a score. Update the challenge wording in doc 04 section 6, doc 05, AB-08 and TM-RUN-03 through their generators.
- **Acceptance criteria:** (1) Fixtures for each vendor's invisible and visible variants classify correctly, and an unknown vendor is interactive (2) With the switch off, a page with any check is refused exactly as today (3) A passive check that turns visible before or after the click ends the attempt in needs_you with no further action on the page and no second click (4) A Semgrep rule fails code that reads or writes a challenge response field or imports a solver or stealth package
- **Tests:** Classifier table tests over DOM snapshots | Fixture e2e for each vendor | SubmitGate truth table | Semgrep fixtures
- **Files likely affected:** `packages/ats-core/src/dom/challenges.ts`, `packages/ats-core/src/guard/submit-gate.ts`, `packages/ats-core/src/run/*`, `fixtures/ats/**`, `.semgrep/*`, `docs/security/register/*`
- **Why this model:** This is the line between open submission and evasion; a wrong class breaks a hard rule.
- **Unblocks:** T-956, T-958, T-889, T-1022

### T-955 — One approval at setup that covers later sends

- **Model:** Opus 5.5 design → Sonnet 5.5 impl (Opus review) · **Size:** L · **Priority:** CRITICAL · **Lane:** S (Security)
- **Depends on:** —
- **Blocked by decisions:** D-25
- **Hot files / collision group:** `apps/api/applying`
- **Delivers:** Zero-click needs the candidate's clear permission once. Opus designs the approval: what the person agrees to in plain words, for which profiles, daily limit, minimum fit, excluded companies, and which saved answers may be used; step-up sign-in to turn on; a versioned text, so a material change asks again; one switch that stops everything at once. It stands in for the per-application Approved step (T-708) only for sends it covers, and everything the validators require still runs on each one: facts, provenance, scam and duplicate checks. A form that asks the person to certify something about this application (for example that no AI was used) is never covered. Sonnet builds the table with RLS, the API and the onboarding and settings screens. Audit every grant, change and withdrawal.
- **Acceptance criteria:** (1) No send without a click happens for a user with no current approval, an outdated text version or a withdrawn approval (integration test at the send step) (2) Withdrawing stops queued and scheduled sends within 30 seconds, and a send already past its click is reported as sent (3) Turning it on needs step-up; turning it off does not (4) A form with a certification question about the application goes to one click whatever the approval says (5) A draft that fails provenance is never sent
- **Tests:** Integration tests including withdraw-while-queued | Authorization matrix | Browser test of the setup and settings screens
- **Files likely affected:** `docs/design/T-955.md`, `packages/contracts/src/**`, `packages/db/migrations/*`, `apps/api/src/**`, `apps/web/src/**`, `docs/plan/mobile/tools/parity.py`
- **Why this model:** Consent wording and scope decide whether a send was authorised; Opus designs, Sonnet builds the forms.
- **Unblocks:** T-956, T-1019

### T-956 — Click rules: automatic unless terms or law need a person

- **Model:** Opus 5.5 · **Size:** L · **Priority:** CRITICAL · **Lane:** A (Apply engine)
- **Depends on:** T-952, T-953, T-954, T-955
- **Blocked by decisions:** D-25
- **Hot files / collision group:** `packages/core/policy`
- **Delivers:** Lane policy v2 (packages/core/src/policy/lane.ts, ADR-0033). One click is left only for legal and compliance reasons: terms that bar automated sending, an interactive check, a new account, a certification about this application. The other rules that lead to One-tap today change: a weak match is skipped; a reached daily limit waits for the next day; an unfamiliar or low-confidence required question is asked once, saved, and then sent; `auto_not_confirmed` becomes the T-955 approval. A user may still choose to review everything. Self-ID, work authorisation, sponsorship, criminal history and other risky questions use only an answer the user saved and confirmed. Every outcome keeps a reason in plain words. Move the state machine through `transition` for the new skip, wait and ask-once paths, bump LANE_POLICY_VERSION, and re-place open matches in batches.
- **Acceptance criteria:** (1) Truth table: every one-click outcome names a terms, check, account or certification reason, or the user's own choice to review (2) A weak match never produces a click request (3) An application over the daily limit is sent on a later day if the job is still open and all checks pass again (4) A question answered once is not asked again for an equivalent field, and a risky question is never answered from a guess (5) Invalid input or an error still fails closed to manual
- **Tests:** Truth table and property tests | State-machine tests | Migration test over existing matches
- **Files likely affected:** `packages/core/src/policy/lane.ts`, `packages/contracts/src/**`, `packages/core/src/state-machine/*`, `apps/workers/src/match/*`, `docs/plan/04_ARCHITECTURE.md`
- **Why this model:** The lane policy is an invariant carrier and this reverses its default.
- **Unblocks:** T-957, T-959, T-969, T-759, T-1010

### T-957 — The extension sends from the candidate's own browser

- **Model:** Opus 5.5 · **Size:** XL · **Priority:** HIGH · **Lane:** A (Apply engine)
- **Depends on:** T-956
- **Blocked by decisions:** D-25, D-26, D-36
- **Hot files / collision group:** `apps/extension`
- **Delivers:** Built side by side with cloud sending (T-759): cole, 2026-12-31, 'Lets build both cloud and extension in parallel'. The cloud goes first where both can send, and the extension stays optional. If the cloud's pilot shows that it can do without the extension, the extension is retired; if not, it is ready. T-759 owns the order of routes (`chooseSendRoute`), and this item adds only the extension's part. Today the extension cannot submit by design (depcruise `extension-never-submits`, Semgrep `extension-no-submit`, a bundle test). Add one submit path and keep every other one blocked. The background worker takes the next covered application from a queue, opens the form in a tab it owns, fills it with the existing plan, verifies it, asks the API for a one-use permit, and clicks once. The API issues the permit only after the SubmitGate rules pass on fresh inputs: production, the terms register, the T-955 approval, the lane, limits, the duplicate check and the kill switch. A permit names one application and one page and lasts 60 seconds. The page must not be signed in to a MyGreenhouse account. An interactive check, an unexpected page or an unclear result stops and tells the user; an unclear result is never retried. Applications wait while the browser is closed. Work happens at most one at a time, never takes focus, and pauses from the side panel. Replace the three guards with ones that allow exactly this module.
- **Acceptance criteria:** (1) A covered fixture application is sent with no click and recorded once, also when the worker is restarted between the click and the report (2) No permit is issued outside production for a real host, and a dev, test or staging build contains no path that can submit to one (3) A replayed, expired or mismatched permit is refused and audited (4) The T-959 switch for the system and the global `auto.kill` are read again for every permit: turning either off after an application was queued stops it (test) (5) An unclear result shows as 'check this one' and is not sent again (6) The guards fail when any other extension file reaches the submit step (7) A page signed in to MyGreenhouse is not submitted
- **Tests:** Extension e2e on fixtures, including restart and visible-check cases | Permit API integration tests | Guard self-tests with planted violations | Bundle test per build target
- **Files likely affected:** `docs/design/T-957.md`, `apps/extension/src/**`, `packages/ats-core/src/run/submit.ts`, `apps/api/src/**`, `.dependency-cruiser.cjs`, `.semgrep/extension-no-submit.yml`, `tools/boundaries/*`
- **Why this model:** Unattended submission in a user's browser: the highest-consequence path in the product.

### T-958 — Count which live forms carry a bot check, without sending anything

- **Model:** Sonnet 5.5 (Opus review) · **Size:** M · **Priority:** HIGH · **Lane:** A (Apply engine)
- **Depends on:** T-954
- **Blocked by decisions:** D-26
- **Hot files / collision group:** `tools/form-census`
- **Delivers:** Nobody has published how many live forms have a check, so measure it. A tool that opens a sample of about 200 open postings per system (Greenhouse, Lever, Ashby), spread over many employers, in an ordinary browser, records which checks load and whether each is passive or interactive, and closes the page. It types nothing, uploads nothing and clicks nothing. It keeps to the crawl budget and robots.txt, and stores counts and check kinds only. It writes a JSON report that the pilot gate (T-959) reads.
- **Acceptance criteria:** (1) The tool has no code path that types, uploads, clicks or submits (driver exposes read-only calls; test) (2) Requests that are not GETs to the application endpoint are blocked at the browser (3) Each page opens in a fresh browser profile with no cookies, storage or sign-in (test) (4) The report gives, per system, the sample size, share with no check, a passive check and an interactive one, with the date (5) Tests run on fixtures only; a live run needs an explicit operator flag
- **Tests:** Fixture run with each variant | Blocked-request test
- **Files likely affected:** `tools/form-census/**`, `docs/runbooks/zero-click-pilot.md`
- **Why this model:** Bounded tool; Opus review because it touches live employer pages.
- **Unblocks:** T-959

### T-959 — Pilot gate and an off switch per hiring system

- **Model:** Opus 5.5 · **Size:** M · **Priority:** CRITICAL · **Lane:** A (Apply engine)
- **Depends on:** T-956, T-958
- **Blocked by decisions:** D-26
- **Hot files / collision group:** `tools/auto-gate`
- **Delivers:** No system opens to other users until it is proven on cole's own account. Extend the auto-runner gate (docs/runbooks/auto-runner-gate.md) with one record per hiring system and route: the T-958 count, 20 watched applications from cole's account only, and the watchdog's review. Success is an employer confirmation, on the page and by email, matched by the existing email-outcome linker, not our own click. A database switch per system decides who may send automatically: nobody, the owner, or everyone; everyone needs the record. After opening, compare the confirmation rate of automatic sends with sends by hand on the same system over a rolling window, and turn the system off, with an alarm and a notice to affected users, when it falls clearly below. Opus fixes the window, minimum sample and margin and writes them in the runbook.
- **Acceptance criteria:** (1) No setting, environment value or admin action opens a system to everyone while its record is incomplete (test) (2) A wrong submit, an unclear outcome or a mishandled check resets the watched count to 0 (3) A seeded drop in confirmations turns the system off and queued applications go to one click with the reason (4) Below the minimum sample no conclusion is drawn and the system stays limited to its current audience
- **Tests:** Gate truth table | Integration test with seeded outcomes
- **Files likely affected:** `tools/auto-gate/*`, `docs/security/auto-runner/gate-status.json`, `docs/runbooks/zero-click-pilot.md`, `packages/db/migrations/*`, `apps/workers/src/**`, `infra/src/constructs/observability.ts`
- **Why this model:** Decides when unattended sending is safe for other people.
- **Unblocks:** T-759, T-1022

### T-960 — Show what was sent, what is waiting and why

- **Model:** Sonnet 5.5 · **Size:** M · **Priority:** HIGH · **Lane:** U (User-facing UI)
- **Depends on:** T-759
- **Blocked by decisions:** —
- **Hot files / collision group:** `apps/web/applications`
- **Delivers:** With no click there is no moment when the user sees an application go, so the app must show it. On Today and Applications: sent automatically (when, from where, what was sent, with the snapshot), waiting for your browser to open, waiting for tomorrow's limit, needs one click and the exact reason, asked once, and check this one. A daily summary notification, a pause button on every page that lists sends, and an undo window before a send that the user can set to zero. When jobs wait for the person's press, Today puts them first, the one that closes soonest on top, with 'Go through them one by one' (page 2 of the mock-ups, https://claude.ai/artifact/22Wpg4rpBWYPvtwdoKkFYZ). When a limit stops sending, the page says which one was reached: the daily limit for automatic sending or the plan's own. A waiting job that closes before the limit starts again says so, with the link to apply on the employer's site. The daily summary and Today say how many jobs were found, skipped, sent and waiting; on a day with nothing sent they name the most common reason and link to the setting behind it (from user feedback on competitors, 2026-12-31). While sending is paused, the waiting list can be read and emptied in one step, after a confirmation that shows the count; the jobs go to the Skipped tab, where they can be brought back for 30 days. When five prepared applications wait for the person's press, no more of that kind are prepared until one is sent or skipped (cole, 2026-12-31: 'Yes, pause at five'); new matches still show, Today says why preparing stopped, and automatic sending goes on. The number is one constant. T-759 stores and returns the reason for a wait; this item uses the same codes and adds none of its own.
- **Acceptance criteria:** (1) Every automatic send can be opened to the exact answers and files that were sent (2) Each waiting or one-click item states its reason in one sentence with the next step (3) Pause stops new sends within 30 seconds from web, extension and phone web (4) Each new page and action has a parity row (5) A reached limit is named as the automatic daily limit or the plan's limit, whichever stopped the send (test) (6) A day with nothing sent shows found, skipped and waiting counts that match the stored reasons (test) (7) Emptying the waiting list never touches an application that is being sent or was sent (test) (8) With five prepared applications waiting for a press, a sixth of that kind is not prepared and makes no model call; sending or skipping one starts it again, and jobs that are sent automatically are not held up (test)
- **Tests:** Browser tests with axe | Component tests for each state
- **Files likely affected:** `apps/web/src/**`, `packages/app-client/**`, `packages/core/src/queue/*`, `apps/workers/src/**`, `docs/plan/mobile/tools/parity.py`
- **Why this model:** Screens over existing data and tested states.
- **Unblocks:** T-978

### T-961 — Search across every job

- **Model:** Opus 5.5 design → Sonnet 5.5 impl (Opus review) · **Size:** L · **Priority:** HIGH · **Lane:** D (Data & discovery)
- **Depends on:** T-952
- **Blocked by decisions:** —
- **Hot files / collision group:** `packages/db/jobs`
- **Delivers:** There is no way to search or browse jobs, only a matched queue. Opus designs the canonical job model (one job, many source postings, the employer's own copy wins, history kept when copies merge or split) and the search: Postgres full text plus filters for title, location with radius, remote, pay, seniority, company, source, posted date and visa sponsorship where stated; keyset paging; counts per filter; ranking that does not depend on who is asking unless they choose 'for me'. State the size at which it moves to OpenSearch (about one million live jobs) and keep the search behind one interface. Sonnet builds it with expand-only migrations.
- **Acceptance criteria:** (1) Search returns each role once and lists every place it was posted (2) p95 under 300 ms with 500,000 live jobs and five filters on the benchmark machine (3) Closed jobs leave results within one crawl cycle of closing (4) Paging is stable while new jobs arrive (5) A job field that came from a page is escaped in every response consumer (test)
- **Tests:** Integration tests on real Postgres | Benchmark with EXPLAIN assertions
- **Files likely affected:** `docs/design/T-961.md`, `packages/db/src/**`, `packages/db/migrations/*`, `packages/contracts/src/**`, `apps/api/src/**`
- **Why this model:** Opus settles the canonical model that search, matching and employer posts share; Sonnet builds the queries.
- **Unblocks:** T-962, T-963, T-964, T-967, T-968, T-752, T-865

### T-962 — Job board screens

- **Model:** Sonnet 5.5 · **Size:** L · **Priority:** HIGH · **Lane:** U (User-facing UI)
- **Depends on:** T-961, T-894
- **Blocked by decisions:** —
- **Hot files / collision group:** `apps/web/jobs`
- **Delivers:** A Jobs section: search box, filters kept in the URL, results with pay, location, age, where it was posted and whether it can be sent automatically, and a job page with the details, the company's other roles, the user's fit with reasons, and Apply, Save, Hide and Report. Apply enters the same pipeline as the queue. It works before a user has finished their profile, with a prompt for what applying still needs. cole approved on 2026-12-30: the tabs are For you, All jobs, Saved and Hidden, in place of Auto, One-tap and Manual, and each job says in one sentence how it gets sent ('I can send this one for you' only when that is true today for this person and hiring system). Design: mock-up piece 3 (project folder design/p3-job-board).
- **Acceptance criteria:** (1) A new user can search and open a job before finishing onboarding (2) A shared URL restores the same search (3) The four tabs replace the lane tabs on web and phone, old lane addresses open For you, and the sentence on each job matches the lane decision for every lane, approval setting and open or closed route (table test) (4) A hidden job can be brought back (5) Apply on a job already applied to, or on its duplicate, says so and does not apply again (6) Works at 390px and passes axe; parity rows added (7) A job of an unconfirmed user-added board shows only to the people who added it, never under a name a user typed (T-894)
- **Tests:** Browser tests | Component tests
- **Files likely affected:** `apps/web/src/**`, `packages/app-client/**`, `docs/plan/mobile/tools/parity.py`
- **Why this model:** Screens against a finished API.
- **Unblocks:** T-978, T-753

### T-963 — Saved searches and alerts

- **Model:** Sonnet 5.5 (Opus review) · **Size:** M · **Priority:** MEDIUM · **Lane:** U (User-facing UI)
- **Depends on:** T-961
- **Blocked by decisions:** —
- **Hot files / collision group:** `packages/db/saved-search`
- **Delivers:** Save a search, name it, and get new matches in the app, by email or by push at once, daily or weekly. New jobs are matched to saved searches as they arrive rather than by re-running every search. An option to apply automatically to new results, inside the T-955 approval and its limits.
- **Acceptance criteria:** (1) A job is alerted at most once per user across all searches and its duplicates (2) 10,000 saved searches against 5,000 new jobs finish within one crawl cycle on the benchmark machine (3) Every alert email has a one-click unsubscribe (4) The new tables have RLS policies in the same migration
- **Tests:** Integration tests | Benchmark
- **Files likely affected:** `packages/db/**`, `apps/workers/src/**`, `apps/api/src/**`, `apps/web/src/**`
- **Why this model:** Known pattern; Opus review for the RLS tables and the automatic option.
- **Unblocks:** T-984

### T-964 — Public job and company pages

- **Model:** Opus 5.5 design → Sonnet 5.5 impl (Opus review) · **Size:** M · **Priority:** MEDIUM · **Lane:** U (User-facing UI)
- **Depends on:** T-961, T-894
- **Blocked by decisions:** —
- **Hot files / collision group:** `apps/web/public`
- **Delivers:** Pages anyone can open without an account, which is how people and employers find the board. Until a lawyer clears more, a crawled job shows facts, a short summary we write from the facts, and a link to the original, never the full description; a job the employer posted or claimed shows in full. Structured JobPosting data goes only on jobs the employer posted or claimed. Closed jobs say closed. A company page lists its open roles and carries 'Is this your company?'. Opus sets the indexing, caching, scraping-limit and takedown rules, using the existing takedown runbook.
- **Acceptance criteria:** (1) A crawled job's full description never appears in public HTML, structured data or API output (test) (2) Public pages read through a role that can see no user table (3) A takedown request hides a job or company from pages, search and the sitemap within one hour (4) A closed job is out of the sitemap and marked closed (5) No page, sitemap or API output shows a company or job of an unconfirmed user-added board (T-894)
- **Tests:** Browser tests signed out | Database role test
- **Files likely affected:** `docs/design/T-964.md`, `apps/web/src/app/**`, `apps/api/src/**`, `docs/runbooks/site-takedown.md`
- **Why this model:** First signed-out surface over the catalogue; Opus sets exposure rules, Sonnet builds pages.
- **Unblocks:** T-744

### T-965 — Employer accounts, kept apart from candidate data

- **Model:** Opus 5.5 · **Size:** L · **Priority:** CRITICAL · **Lane:** S (Security)
- **Depends on:** —
- **Blocked by decisions:** D-27
- **Hot files / collision group:** `apps/employer`
- **Delivers:** The employer product starts here (ADR-0035): a separate app `apps/employer`, its own sign-in audience and session, employer organisations with owner, recruiter and viewer roles, invitations, and a database role with no grant on any candidate table. Employer tables carry RLS by organisation. Anything an employer sees about a candidate is a separate shared copy made by the candidate's own action (T-969, T-977), never a view over their account. Extend the threat model and abuse cases: fake employers harvesting resumes, a current employer looking for its own staff, cross-organisation reads, a person who is both candidate and recruiter. Boundary rule: `apps/employer` may not import candidate modules.
- **Acceptance criteria:** (1) The employer database role gets permission denied on every candidate table (catalogue test that fails when a new table is added without a decision) (2) An employer token is refused on every candidate route and the reverse (matrix over all routes) (3) A member of one organisation cannot read or guess at another's rows (4) One person can be a candidate and a recruiter with no link between the two visible to an employer (5) Every employer read of candidate-shared data is audited
- **Tests:** Role and RLS catalogue tests | Authorization matrix over the new audience | Boundary self-test
- **Files likely affected:** `docs/design/T-965.md`, `apps/employer/**`, `packages/contracts/src/route.ts`, `packages/db/migrations/*`, `apps/api/src/auth/*`, `docs/security/register/*`, `.dependency-cruiser.cjs`
- **Why this model:** A new trust boundary next to the most sensitive data in the product.
- **Unblocks:** T-966, T-975

### T-966 — Verify that an employer is who it says

- **Model:** Opus 5.5 design → Sonnet 5.5 impl (Opus review) · **Size:** M · **Priority:** CRITICAL · **Lane:** S (Security)
- **Depends on:** T-965
- **Blocked by decisions:** D-27
- **Hot files / collision group:** `apps/api/employer`
- **Delivers:** Self-serve verification before an organisation can publish a job or receive an application: a work email on the company's domain, control of that domain by DNS record or a file on the site, and a live job or business record. Free-mail, look-alike and newly registered domains, and domains already claimed, go to a person in admin. Two people claiming one company is a dispute, not first come first served. Verification lapses when the domain check stops passing.
- **Acceptance criteria:** (1) A route that publishes, receives or invites candidates cannot be registered without the verified-organisation check, an unverified, pending, rejected or lapsed organisation gets 403 org_unverified on one, and it can still invite its own team members (test at the API; the real routes of T-968, T-969 and T-977 carry their own halves) (2) A look-alike of a known company's domain goes to manual review (3) A second claim on a verified company opens a dispute and changes nothing (4) When verification lapses, the next request to a gated route is refused, because the status is read live (test at the API; the applications and notices half is in T-969) (5) An owner files a claim, gets the token once, sees what is missing, asks for a re-check and withdraws it in the employer app (part 3b)
- **Tests:** Truth table for the review rules | Integration tests with a fake resolver
- **Files likely affected:** `docs/design/T-966.md`, `apps/api/src/**`, `apps/employer/**`, `apps/admin/src/**`, `packages/db/migrations/*`
- **Why this model:** Opus sets the fraud rules; Sonnet builds the checks and screens.
- **Unblocks:** T-967, T-968, T-836, T-860

### T-967 — Employers claim or link the jobs they already have

- **Model:** Sonnet 5.5 (Opus review) · **Size:** L · **Priority:** HIGH · **Lane:** U (User-facing UI)
- **Depends on:** T-951, T-961, T-966
- **Blocked by decisions:** D-27
- **Hot files / collision group:** `apps/employer/jobs`
- **Delivers:** A verified employer claims the listings we already crawled for its domain, or pastes a careers page, board link or feed file. We show what we found and it picks which jobs to list. It gives recorded permission to read and show them, with the exact text, person and time, and can withdraw it. Claimed jobs refresh on a faster schedule and become the main copy of the role. Linking gives us the job, not a way to deliver an application, so the flow ends with one question: receive applications in the app, by email, or in your hiring system. Until it is answered, sending stays as it was for that site.
- **Acceptance criteria:** (1) Pasting a supported board link lists its jobs in under a minute (2) Only jobs on a domain the organisation verified, or a board that links to or from it, can be claimed (3) Withdrawing permission returns the jobs to the crawled rules, including the short public form (4) A linked job is not marked zero-click until a delivery choice is made (5) The page fetch passes the existing URL safety checks
- **Tests:** Integration tests with recorded boards | Browser test of the claim flow
- **Files likely affected:** `apps/employer/**`, `apps/api/src/**`, `packages/sources/src/registry/*`, `packages/db/migrations/*`
- **Why this model:** Reuses the page reader from T-951; Opus review for ownership rules and URL fetching.
- **Unblocks:** T-974, T-978

### T-968 — Create a job and its application in the app

- **Model:** Opus 5.5 design → Sonnet 5.5 impl (Opus review) · **Size:** L · **Priority:** HIGH · **Lane:** U (User-facing UI)
- **Depends on:** T-961, T-966
- **Blocked by decisions:** D-27
- **Hot files / collision group:** `apps/employer/builder`
- **Delivers:** An employer writes a job (title, description, location, remote policy, pay range, closing date) and builds its application form. Questions come first from the Question Intent Library, so candidates' saved answers fit exactly; custom ones can be short or long text, choice, number, date or file, required or optional. Pay range is required. Salary history, date of birth, health and early criminal-history questions are blocked or flagged by place. Voluntary self-ID questions are a fixed block the employer cannot edit and the hiring team never sees by person. Preview as a candidate, close and reopen, and versions: editing a live form never changes an application already sent. Opus designs the form schema (it should be the existing `FormSchema`) and the blocked-question rules; a lawyer's review of that list is noted as open.
- **Acceptance criteria:** (1) A form made only of library questions is filled for a complete profile with no question asked (2) A blocked question cannot be published, also when reworded as custom text that the intent matcher recognises (3) Editing a published form creates a version, and earlier applications still show the one they answered (4) A job cannot be published without a pay range (5) The scam checks run on employer-written jobs before they are listed (6) An unverified organisation can draft but not publish a job (test at the API)
- **Tests:** Schema property tests | Blocked-question table | Browser test: build, preview, publish
- **Files likely affected:** `docs/design/T-968.md`, `apps/employer/**`, `packages/contracts/src/**`, `packages/core/src/**`, `packages/db/migrations/*`
- **Why this model:** Opus designs the schema shared with the apply engine and the blocked list; Sonnet builds the screens.
- **Unblocks:** T-969, T-753, T-858

### T-969 — Send applications to employers inside the app

- **Model:** Opus 5.5 · **Size:** L · **Priority:** CRITICAL · **Lane:** A (Apply engine)
- **Depends on:** T-956, T-968
- **Blocked by decisions:** D-25, D-27
- **Hot files / collision group:** `packages/core/delivery`
- **Delivers:** The most reliable zero-click route: no outside form at all. An in-app job goes to automatic when the T-955 approval covers it and required answers exist. Sending creates a frozen copy of exactly what the candidate shares (answers, resume file, cover text) that belongs to the employer's organisation, plus a receipt for the candidate. Self-ID answers go to a separate store that only aggregate reports read. The candidate can withdraw: the employer keeps the fact of the application and loses access to the content, subject to the retention rule Opus writes with the legal question noted. The employer never learns fit score, other applications, automatic or manual sending rules, or inbox contents.
- **Acceptance criteria:** (1) One application gives exactly one employer copy and one receipt, also under retries (2) No employer response or export contains a self-ID answer, fit score or anything about another employer (schema test plus planted values) (3) The state moves only through `transition` (4) After withdrawal the employer's next read of the content is refused (5) Outside production an application can be sent only to a test organisation (6) An unverified organisation cannot receive an application (test at the API) (7) When verification lapses, published jobs stop taking applications and candidates with open ones are told
- **Tests:** Integration tests including retries and withdrawal | Leak test with planted values
- **Files likely affected:** `docs/design/T-969.md`, `packages/core/src/**`, `packages/db/migrations/*`, `apps/api/src/**`, `apps/workers/src/**`, `docs/security/data-classification.md`
- **Why this model:** First path that hands candidate data to another party.
- **Unblocks:** T-970, T-974, T-744, T-858

### T-970 — Applicant inbox for employers

- **Model:** Sonnet 5.5 (Opus review) · **Size:** L · **Priority:** HIGH · **Lane:** U (User-facing UI)
- **Depends on:** T-969
- **Blocked by decisions:** D-27
- **Hot files / collision group:** `apps/employer/inbox`
- **Delivers:** A list per job with stages new, reviewing, interview, offer and rejected, the application as sent, notes, team mentions, bulk stage changes, templated messages and filters on facts the candidate gave. No score or ranking (open choice, doc 17). A stage change appears in the candidate's tracker through the state machine, and a rejection waits a short, cancellable time. Verified employers can instead have new applications sent to one address on their domain, as a notice with a sign-in link.
- **Acceptance criteria:** (1) A stage change shows in the candidate's tracker once, with the employer as its source (2) A viewer role cannot change a stage or message a candidate (3) Files open through short-lived links, are served as downloads or sandboxed previews, and every view is audited (4) A notice email holds the job and the candidate's name only, never answers or files (5) No filter or sort uses a protected characteristic or a model's score
- **Tests:** Authorization tests per role | Browser test of the inbox | Email content test
- **Files likely affected:** `apps/employer/**`, `apps/api/src/**`, `packages/core/src/state-machine/*`, `apps/workers/src/**`
- **Why this model:** Standard inbox screens; Opus review for file access and the state-machine edge.
- **Unblocks:** T-976, T-977, T-978, T-858

### T-971 — A crawler that finds new job sources

- **Model:** Opus 5.5 design → Sonnet 5.5 impl (Opus review) · **Size:** L · **Priority:** HIGH · **Lane:** D (Data & discovery)
- **Depends on:** T-950, T-951, T-821, T-822, T-823
- **Blocked by decisions:** —
- **Hot files / collision group:** `apps/workers/source-finder`
- **Delivers:** A separate lane whose only output is candidate sources, never jobs. Three finders: Common Crawl's public URL index for known hiring-system addresses, careers links from company homepages and company lists, and unknown addresses seen in postings, user submissions and employer sign-ups. A checker then confirms each candidate is live, has jobs, is not already known under another address and has a readable robots.txt before it joins the source list, with where it was found. It reports new sources per week, dead share and which finder they came from. Opus designs the finders' budgets, the identity rule for a source, and how much of a web index to read per run.
- **Acceptance criteria:** (1) Given a recorded index page, it proposes each board once, whatever address form it appears in (2) A candidate with no jobs or a forbidden host never reaches the crawl lanes (3) A finder run is bounded in bytes, requests and time, and resumes where it stopped (4) The weekly report shows sources added, rejected with reasons, and gone dead
- **Tests:** Recorded index and homepage fixtures | Integration test from finder to first crawl
- **Files likely affected:** `docs/design/T-971.md`, `apps/workers/src/source-finder/*`, `packages/sources/src/registry/*`, `packages/db/migrations/*`, `docs/policies/crawler-policy.md`
- **Why this model:** Opus sets the budgets and identity rule; Sonnet writes the finders.
- **Unblocks:** T-972

### T-972 — Read jobs from company websites

- **Model:** Sonnet 5.5 (Opus review) · **Size:** L · **Priority:** MEDIUM · **Lane:** D (Data & discovery)
- **Depends on:** T-950, T-971, T-821, T-822, T-823
- **Blocked by decisions:** —
- **Hot files / collision group:** `packages/sources/sites`
- **Delivers:** Company sites that carry JobPosting markup: find the job pages through the sitemap and careers page, read the markup, detect closings, one budget per site. For sites with no markup, a reader learned once per site: a model proposes selectors from saved pages through the LLM gateway, a check against several of the site's own pages accepts or rejects them, and after that the reader runs with no model. A reader whose output changes shape is paused, not trusted.
- **Acceptance criteria:** (1) On recorded sites with markup, every open job is found and a removed one closes (2) A learned reader runs without a model call after it is accepted (3) Page text cannot change the reader's instructions or reach a tool (prompt-injection fixture) (4) A site redesign pauses the reader instead of closing all its jobs
- **Tests:** Recorded site fixtures | Replay-mode gateway tests | Injection fixture
- **Files likely affected:** `packages/sources/src/sites/*`, `packages/llm-gateway/src/routes/*`, `apps/workers/src/discovery/*`
- **Why this model:** Bounded by recorded fixtures; Opus review because hostile pages reach a model.

### T-973 — More hiring systems, each after its terms are read

- **Model:** Sonnet 5.5 (Opus review) · **Size:** L · **Priority:** MEDIUM · **Lane:** D (Data & discovery)
- **Depends on:** T-950, T-821, T-822, T-823
- **Blocked by decisions:** —
- **Hot files / collision group:** `packages/sources/ats`
- **Delivers:** Readers for Workday (listings only), Personio, JazzHR, BambooHR, Teamtailor and iCIMS. For each: read the terms and robots.txt first and write the licence note ADR-0010 asks for; build the reader only when the note allows it; otherwise record why not and leave it out. Workday is first because it holds the most jobs, and applying there stays with the person. One pull request per system.
- **Acceptance criteria:** (1) No reader is enabled without a note that names the terms URL and the date read (lint) (2) Each enabled reader passes the shared connector contract tests on recorded responses (3) Workday jobs never resolve to automatic sending (4) A system whose terms bar reading has a note and no code
- **Tests:** Connector contract tests per system | Note lint
- **Files likely affected:** `packages/sources/src/ats/*`, `docs/policies/crawler-policy.md`
- **Why this model:** Same shape as six existing connectors; Opus reviews each terms note.

### T-974 — Deliver applications into an employer's own hiring system

- **Model:** Opus 5.5 design → Sonnet 5.5 impl (Opus review) · **Size:** L · **Priority:** HIGH · **Lane:** A (Apply engine)
- **Depends on:** T-967, T-969
- **Blocked by decisions:** D-27
- **Hot files / collision group:** `packages/ats-connect`
- **Delivers:** A verified employer authorises its Greenhouse account first, then Lever and Ashby, so applications arrive in its system with no form to fill. Opus designs one connection interface from each vendor's current API documentation: how the credential is granted and its narrowest scope, job and question sync, sending an application, the receipt, and what happens when a connection breaks. Credentials are encrypted per organisation and readable only by the delivery worker. A partner agreement a vendor requires is a step for cole and is listed in the runbook, not worked around.
- **Acceptance criteria:** (1) A sent application stores the vendor's receipt id, and a retry does not create a second one (2) A revoked or failing credential moves waiting applications to the employer's other choice or to one click, and tells the employer (3) No route or log returns a credential (4) Tests use recorded responses and a sandbox account, never a real employer
- **Tests:** Contract tests on recorded responses | Retry and revocation tests
- **Files likely affected:** `docs/design/T-974.md`, `packages/ats-connect/**`, `apps/api/src/**`, `apps/workers/src/**`, `docs/runbooks/employer-connections.md`
- **Why this model:** Opus designs the credential and exactly-once rules; Sonnet builds each vendor.

### T-975 — Candidates choose if employers can find them

- **Model:** Opus 5.5 design → Sonnet 5.5 impl (Opus review) · **Size:** L · **Priority:** MEDIUM · **Lane:** S (Security)
- **Depends on:** T-965
- **Blocked by decisions:** D-28
- **Hot files / collision group:** `packages/core/visibility`
- **Delivers:** Off by default. A candidate who opts in picks which facts to share and stays anonymous until they accept an invitation. It ends after 60 days unless renewed. Current and past employers are blocked, with a plain warning that this lowers the risk and cannot remove it. Opus designs the shared copy (role, level, skills, region, active this month), how small groups are protected so a person cannot be worked out from filters, and how a change or withdrawal reaches every copy. Employers never see where someone applied, how often, results, inbox data or self-ID.
- **Acceptance criteria:** (1) A user who has not opted in is absent from the employer database copy, not just hidden by a filter (2) Withdrawal or expiry removes the shared copy within one minute (3) A filter result smaller than the minimum group size shows no profiles (4) A blocked employer's members, on any verified domain of it, get no result for that person
- **Tests:** Integration tests for opt-in, expiry and withdrawal | Re-identification tests on a seeded population
- **Files likely affected:** `docs/design/T-975.md`, `packages/core/src/visibility/*`, `packages/db/migrations/*`, `apps/web/src/**`
- **Why this model:** Exposing a job search can cost someone their job; Opus designs the privacy rules.
- **Unblocks:** T-976, T-977

### T-976 — Virtual job fairs

- **Model:** Opus 5.5 design → Sonnet 5.5 impl (Opus review) · **Size:** XL · **Priority:** MEDIUM · **Lane:** C (Coach & agents)
- **Depends on:** T-970, T-975, T-835
- **Blocked by decisions:** D-28
- **Hot files / collision group:** `apps/employer/fairs`
- **Delivers:** A first fair of one role type, 10 to 15 employers and 150 to 300 candidates. Before: employer booths with open roles and pay, registration, mutual matching and booked one-to-one slots. During: a live queue, 8 to 10 minute video calls and recruiter notes. After: a follow-up list of people who agreed to share, and interviews in the tracker. Buy the video behind an adapter and check current prices and data terms; build the event, queue and consent parts. Registering shares nothing: each candidate shares with each employer by their own action. Opus designs the queue, no-show handling and the video boundary; recording is off.
- **Acceptance criteria:** (1) A full simulated fair (12 employers, 200 candidates) finishes with no double booking and no one stuck in a queue (2) An employer sees a candidate's name and resume only after that candidate shared with it (3) If video fails, both people keep their place and can rejoin (4) Everything works with a keyboard and a screen reader, and captions are offered
- **Tests:** Queue simulation | Browser test with a fake video provider
- **Files likely affected:** `docs/design/T-976.md`, `apps/employer/**`, `apps/web/src/**`, `apps/api/src/**`, `packages/db/migrations/*`
- **Why this model:** Opus designs the live queue and sharing rules; Sonnet builds the screens.
- **Unblocks:** T-839, T-841, T-843

### T-977 — Employers search for people who are looking

- **Model:** Opus 5.5 design → Sonnet 5.5 impl (Opus review) · **Size:** L · **Priority:** MEDIUM · **Lane:** U (User-facing UI)
- **Depends on:** T-970, T-975
- **Blocked by decisions:** D-28
- **Hot files / collision group:** `apps/employer/search`
- **Delivers:** Verified employers with a live job filter opted-in, anonymous candidates by role, level, skills, region and work preference, and invite them to that job. The candidate sees who is asking, the job and the pay, and accepts, declines or blocks. Only an acceptance reveals who they are. Daily invitation limits, templates that must name the job and pay, reports, and a stop on employers with high decline or report rates. Filters only, no fit score or ranking by a model, until a lawyer has covered the hiring-algorithm laws.
- **Acceptance criteria:** (1) An employer without verification and a live job gets no results (2) Nothing that identifies a candidate is in any response before they accept (planted-value test) (3) Over-limit or reported employers are stopped automatically and reviewed (4) Result order does not depend on a protected characteristic or a model score, and the page says how it is ordered (5) An unverified organisation cannot invite a candidate (test at the API)
- **Tests:** Leak test | Limit and stop tests | Browser test of invite and accept
- **Files likely affected:** `docs/design/T-977.md`, `apps/employer/**`, `apps/web/src/**`, `apps/api/src/**`
- **Why this model:** Opus sets the exposure and abuse rules; Sonnet builds search and invitations.

### T-978 — System tests for the job board, zero-click and employer journeys

- **Model:** Opus 5.5 · **Size:** L · **Priority:** HIGH · **Lane:** P (Platform)
- **Depends on:** T-960, T-962, T-967, T-970
- **Blocked by decisions:** —
- **Hot files / collision group:** `tools/system-test`
- **Delivers:** Extend the full-stack system test (T-728, T-810) with fixtures only. Journeys: search, open and apply; a zero-click send through the cloud runner with an invisible check, then with a visible one, and through the extension too once T-957 is built; approval withdrawn while sends wait; an employer signs up, verifies, claims a job, builds another, receives an application and rejects it, and the candidate sees each step; an employer from another organisation tries to read it.
- **Acceptance criteria:** (1) Each journey passes in CI against the fixtures with no call to a real employer (2) The visible-check journey ends in needs_you with no action on the check (3) The cross-organisation read is refused and audited (4) A planted failure in each journey turns the suite red
- **Tests:** The journeys
- **Files likely affected:** `tools/system-test/**`, `fixtures/ats/**`
- **Why this model:** Needs judgement about what to assert across every boundary; same reason T-728 was Opus.


---

# W11 — Audit 3 remediation: a full job database, events, interview preparation and journeys

### T-821 — Store postings from the board's list first, fetch details afterwards

- **Model:** Opus 5.5 · **Size:** L · **Priority:** CRITICAL · **Lane:** D (Data & discovery)
- **Depends on:** T-950, T-822
- **Blocked by decisions:** —
- **Hot files / collision group:** `packages/sources/core`
- **Delivers:** Closes F-46. Today a board is saved only when every posting's detail call has finished inside one refresh deadline (90 seconds; the lease is 120), so large Greenhouse boards never save anything. Split a refresh in two. The list step reads the board once and commits every posting the list already describes (Greenhouse returns full text with `content=true`), in the same fenced transaction that closes missing ones. The detail step is a separate, resumable queue: one row per posting that still needs its form, pay or text, claimed in small batches with a lease, committed one batch at a time, ordered by demand and age, and sharing the host budget with lists. Lists always go first when a host is short of budget. A posting whose detail is waiting is searchable and says what is missing; nothing may send an application from it until the form is read. Short design note first (docs/design/T-821.md): queue table, claim order, how a changed listing cancels a waiting detail, what each reader does with a missing detail.
- **Acceptance criteria:** (1) The cold-start probe from doc 19 (9,000 boards, real posting counts, 3 workers, simulated clock) stores every open posting of at least 95% of healthy boards within 24 simulated hours, Greenhouse included, and no board fails because of its size (2) A worker stopped in the middle of a board loses at most one detail batch, and the next claim continues from there (3) Over the simulated day no host gets more requests than its budget, counted by the fake transport (4) A posting with no form read yet cannot be drafted or sent, and the job page says the form is still being read
- **Tests:** Simulated-clock integration test with real posting counts | Kill-and-resume test | Budget count at the transport
- **Files likely affected:** `docs/design/T-821.md`, `packages/sources/src/core/scheduler.ts`, `packages/sources/src/ats/*`, `apps/workers/src/discovery/*`, `packages/db/src/crawl-*.ts`, `packages/db/migrations/*`
- **Why this model:** Changes the unit of work of the whole crawler; the fencing and closure rules from T-950 have to survive it.
- **Unblocks:** T-971, T-972, T-973, T-825, T-826, T-828, T-832

### T-822 — One bad posting never blocks a board

- **Model:** Opus 5.5 · **Size:** M · **Priority:** CRITICAL · **Lane:** D (Data & discovery)
- **Depends on:** —
- **Blocked by decisions:** —
- **Hot files / collision group:** `packages/sources/ats`
- **Delivers:** Closes F-47 and F-48. Parse the board envelope strictly and each posting on its own: a posting that does not parse is set aside in `posting_quarantine` (board, external id, reason code, field path, first and last seen; no posting text) and the rest are stored. Repair what is harmless and count it: an `http` careers link becomes `https` when the host answers on https and otherwise falls back to the hiring system's own URL, a long title is cut at a word, an unreadable pay range becomes no pay. A quarantined posting still counts as present, so it is never closed by mistake. A board fails only when the envelope is unreadable or more than half its postings (and at least five) are. Pay columns become bigint, expand and contract, with a sanity range per currency.
- **Acceptance criteria:** (1) For every connector, a board with 99 good postings and one bad (http link, empty title, 301-character title, unknown field shape, huge pay) stores at least the 99, and the bad one is repaired or quarantined with a reason (2) A yearly salary of 2,400,000,000 in rupiah is stored and shown correctly (3) A quarantined posting that was live stays open while the list still names it (4) A shape change that breaks most of a board fails the board and raises one alarm per hiring system, not one per board
- **Tests:** Table test over all connectors | Integration test for bigint pay | Closure test with a quarantined posting
- **Files likely affected:** `packages/sources/src/ats/*`, `packages/sources/src/core/*`, `packages/db/src/schema/discovery.ts`, `packages/db/migrations/*`
- **Why this model:** A silent, permanent loss of whole employers; needs care about when partial data may close jobs.
- **Unblocks:** T-971, T-972, T-973, T-821, T-825, T-828, T-830, T-832

### T-823 — Fair turns between hiring systems, and waiting is not failing

- **Model:** Opus 5.5 · **Size:** M · **Priority:** CRITICAL · **Lane:** D (Data & discovery)
- **Depends on:** T-950
- **Blocked by decisions:** —
- **Hot files / collision group:** `packages/sources/core`
- **Delivers:** Closes F-49. The 16 slots of a lane are shared by every host, so the busiest one takes them all and the others are never read. Give each host its own share of a lane's slots, sized from its request budget, and claim boards per host. A refresh that would have to wait for budget longer than the time left before its deadline gives the board back unharmed with a due time, no failure count and no backoff. The limiter's waiting line honours the abort signal, so an abandoned refresh leaves it and spends nothing. `hasDemand` in claimBoards is hard-coded false: pass the real value (an active profile's title, a saved search or an application at that employer) so demanded boards get the 6 hour cadence.
- **Acceptance criteria:** (1) With one host saturated, every other host's boards are claimed within one minute of being due (simulated clock) (2) A host pause of 1 to 5 minutes adds no failure to any board (3) An aborted refresh makes no further request and holds no budget slot (4) A board with demand is checked at the demand cadence, and one without at the base cadence
- **Tests:** Starvation test on the simulated clock | Pause and abort tests at the transport | Cadence test
- **Files likely affected:** `packages/sources/src/core/host-budget.ts`, `apps/workers/src/discovery/*`, `packages/db/src/discovery.ts`, `packages/db/src/crawl-*.ts`
- **Why this model:** Scheduling fairness under a shared rate limit; subtle failure modes.
- **Unblocks:** T-971, T-972, T-973, T-829, T-832

### T-824 — Processing keeps up with 300,000 jobs

- **Model:** Opus 5.5 · **Size:** L · **Priority:** HIGH · **Lane:** D (Data & discovery)
- **Depends on:** —
- **Blocked by decisions:** —
- **Hot files / collision group:** `apps/workers/enrich`
- **Delivers:** Closes F-50 and F-51. After a job is stored it still has to be matched to its duplicates (200 an hour today), cleaned up (50 every five minutes, and none at all when the model budget is spent) and embedded (256 every five minutes). At 300,000 jobs that is about 62, 21 and 4 days. Make the rule-based part (title, place, level, work type, pay) a set-based step that runs in the same transaction as the store or right after it and never touches the model budget. Run duplicate and role matching set-based, in claimable batches on several workers, until the queue is empty. Batch embeddings by size with a real throughput target. Model enrichment stays paced and serves demanded jobs first. Publish lag per stage: the age of the oldest waiting job.
- **Acceptance criteria:** (1) 300,000 fixture jobs go from stored to searchable, with role and rule-based fields, in under 2 hours on the CI box size named in the test, and the same run holds memory flat (2) With a model budget of zero, rule-based fields, duplicates and search still complete (3) Two workers on the same stage never process a job twice (fencing test) (4) Each stage has a lag metric and an alarm
- **Tests:** Throughput test at 50,000 in CI and 300,000 nightly | Zero-budget test | Concurrent worker test
- **Files likely affected:** `apps/workers/src/dedupe/*`, `apps/workers/src/enrich/*`, `packages/db/src/*`, `infra/src/constructs/observability.ts`
- **Why this model:** Throughput redesign of three pipelines with correctness constraints from T-306 and T-961.
- **Unblocks:** T-831, T-832, T-834

### T-825 — Read very large boards

- **Model:** Sonnet 5.5 (Opus review) · **Size:** M · **Priority:** HIGH · **Lane:** D (Data & discovery)
- **Depends on:** T-821, T-822
- **Blocked by decisions:** —
- **Hot files / collision group:** `packages/sources/core`
- **Delivers:** Closes F-52. One response may be 5 MB at most, and Greenhouse, Lever and Ashby return whole boards with text in one answer, so the largest employers can never load. Measure the size distribution first with recorded sizes from the fixture corpus and the public seed. Then: raise the cap per connector with a streaming JSON reader that holds one posting in memory at a time, use paging where the hiring system has it (Lever skip and limit), and fall back to the list without text plus the detail queue when a board is still too large. Remove the silent 5,000-posting stop on SmartRecruiters: a cut-off listing must say it is incomplete and never close jobs.
- **Acceptance criteria:** (1) A 3,000-posting board of 40 MB is stored completely, with worker memory growth under 100 MB (2) A listing that was cut off is marked incomplete and closes nothing (3) The hard cap still stops an endless response, and the reason is recorded
- **Tests:** Large fixture boards for each connector | Memory measurement | Endless response test
- **Files likely affected:** `packages/sources/src/core/*`, `packages/sources/src/ats/*`
- **Why this model:** The block fixes the approach; Opus reviews the diff because every connector shares this fetch layer.

### T-826 — Write only what changed

- **Model:** Opus 5.5 · **Size:** M · **Priority:** HIGH · **Lane:** D (Data & discovery)
- **Depends on:** T-821
- **Blocked by decisions:** —
- **Hot files / collision group:** `packages/db/jobs`
- **Delivers:** Closes F-53. When any posting on a Lever, Ashby, Workable or Recruitee board changes, every row of that board is rewritten with its full text, and each `last_seen_at` touch rewrites a row with about 17 indexes. Compare a per-posting content hash inside the upsert and touch only changed rows. Move the last-seen mark off the wide row (one mark per board and listing run, since a posting on the list was seen when the board was), and keep per-job marks only for postings that went missing. Review the 17 indexes against pg_stat usage from the load run and drop the unused ones with expand and contract.
- **Acceptance criteria:** (1) Refreshing a 500-posting board where one posting changed updates one job row (2) A day of simulated refreshes over 300,000 unchanged jobs writes under 1% of the job table's size to the WAL (3) Closing, ghost score and age behave as before (existing tests pass)
- **Tests:** Row-count and WAL measurement test | Existing closure and ghost tests
- **Files likely affected:** `packages/db/src/discovery.ts`, `packages/db/src/schema/discovery.ts`, `packages/db/migrations/*`
- **Why this model:** Touches the hottest table and the closure rules.
- **Unblocks:** T-827

### T-827 — Keep the job table small: archive closed jobs

- **Model:** Opus 5.5 · **Size:** M · **Priority:** HIGH · **Lane:** D (Data & discovery)
- **Depends on:** T-826
- **Blocked by decisions:** —
- **Hot files / collision group:** `packages/db/jobs`
- **Delivers:** Closes F-54. Closed jobs keep their full text for two years in the live table, and the sweep of `job_enrichments` was never built. With hundreds of thousands of open jobs and monthly turnover the table reaches millions of rows within a year. Move the long text to its own table, archive the text of jobs closed for 30 days that no application, match in review or employer job refers to (keep the slim row for history and duplicate detection), and delete orphaned enrichments, embeddings and quarantine rows on a schedule. Update the retention register.
- **Acceptance criteria:** (1) After a simulated year at 300,000 open jobs and 8% weekly turnover, the live table holds under 1.5 times the open jobs with text, and search stays inside its budget (2) A job someone applied to keeps its text for as long as the application exists (3) Each sweep is batched, resumable and holds no lock longer than one second (4) The retention register matches the code (existing check)
- **Tests:** Simulated year | Reference-kept test | Lock time test
- **Files likely affected:** `packages/db/src/schema/discovery.ts`, `packages/db/migrations/*`, `packages/core/src/privacy/retention-rules.ts`, `apps/workers/src/discovery/*`
- **Why this model:** Irreversible deletes on shared data.

### T-828 — Show how complete and fresh the job database is

- **Model:** Opus 5.5 design → Sonnet 5.5 impl (Opus review) · **Size:** L · **Priority:** HIGH · **Lane:** D (Data & discovery)
- **Depends on:** T-821, T-822
- **Blocked by decisions:** —
- **Hot files / collision group:** `apps/admin/crawl`
- **Delivers:** Closes F-55. Nobody can answer how many open jobs we have, how many we are missing or why a board fails: the failure text is dropped before it is stored. Record a reason code for every failed check. Keep a small ledger per board and run: postings on the list, stored, quarantined, waiting for detail, closed. From it publish four measures per hiring system: coverage (stored against listed), freshness (share of boards checked inside their cadence), time from first seen to searchable, and time from removed to closed, each with a target and an alarm. Add a crawler page to the operator console: totals, trend, the four measures, the worst boards and reasons, the stage backlogs, and audited buttons to recheck, pause or retire a board.
- **Acceptance criteria:** (1) Every failed check stores a reason code from a fixed list, and none stores posting text or a secret (2) The page's totals match counts taken straight from the database in a seeded test (3) A planted drop in coverage, a stalled stage and a stale host each raise their alarm (4) Recheck, pause and retire write audit rows and are refused to staff without the role
- **Tests:** Ledger integration test | Planted fault alarms | Operator page test with authorization matrix
- **Files likely affected:** `apps/admin/src/routes/*`, `apps/workers/src/discovery/*`, `packages/db/src/*`, `packages/db/migrations/*`, `infra/src/constructs/observability.ts`
- **Why this model:** Opus sets the four measures every later crawler decision reads; Sonnet builds the ledger and the page.
- **Unblocks:** T-834, T-860, T-874

### T-829 — Keep the list of boards alive

- **Model:** Sonnet 5.5 (Opus review) · **Size:** M · **Priority:** HIGH · **Lane:** D (Data & discovery)
- **Depends on:** T-823
- **Blocked by decisions:** —
- **Hot files / collision group:** `packages/sources/registry`
- **Delivers:** Closes F-56. The health check covers 200 boards a day and only Greenhouse, Lever and Ashby, so one pass over 9,000 boards takes 45 days and three systems are never checked; a 404 seen by the crawl itself does not count. Use what the crawl already learns: a crawl 404 or 410 counts towards retiring. Probe only boards the crawl has not reached, for every connector. When a board disappears, look for the employer on the other hiring systems (same slug, careers page link) and propose the new board with evidence. An empty board is healthy, not gone. Retired boards get one probe a month.
- **Acceptance criteria:** (1) Every registered board has a health result at most 7 days old (2) A board that answers 404 on three crawls over at least three days is retired and its open jobs are closed with reason board_gone (3) An employer that moved from Lever to Ashby in the fixtures is found and proposed (4) A host outage retires nothing
- **Tests:** Registry integration tests | Move fixture | Outage test
- **Files likely affected:** `packages/db/src/registry.ts`, `packages/sources/src/registry/*`, `apps/workers/src/discovery/*`
- **Why this model:** Clear rules in the block; Opus reviews the diff because a wrong retirement closes real jobs.

### T-830 — Keep every location, hourly pay and work type

- **Model:** Sonnet 5.5 · **Size:** M · **Priority:** MEDIUM · **Lane:** D (Data & discovery)
- **Depends on:** T-822, T-831
- **Blocked by decisions:** —
- **Hot files / collision group:** `packages/sources/ats`
- **Delivers:** Closes F-57. Lever keeps only the first location and Ashby drops secondary ones, so people miss jobs in their city. Only yearly pay is kept, so most internships and hourly jobs show none. Lever's EU host is not read. Store all locations, the pay period with the original figures (plus a yearly value for sorting, marked as computed), and the employment type (full-time, part-time, contract, internship, temporary) where the hiring system gives it, falling back to the title rules. Add Lever EU as its own host with its own budget. Then, as the last part and once T-869 is on main, use the employment type in matching: T-869 stores the types a person wants on each profile (`profile_preferences.work_types`), so the search filter of T-831 (`RecallFilter` and `eligible`) leaves out types the person did not choose, by the rule of docs/design/T-864.md. If the phone's profile screen cannot edit that setting yet, add it. On the profile page 'Open to relocating' gets one line below it: 'We look anywhere in the countries of the places you list, and at remote jobs. To look in another country, add a place there.' That is how matching works since T-831. The matching part needs a W2 review.
- **Acceptance criteria:** (1) A three-city posting is found by a search in each city and shown once (2) An hourly job shows its hourly pay, and a yearly salary floor filter treats it by the documented conversion (3) Employment type is set on every posting whose source has the field (4) Lever EU boards load and are budgeted apart from the US host (5) A person who chose contract gets no job stated as permanent or an internship in the queue, a job that states no type stays, and an empty setting changes no match (tests)
- **Tests:** Connector fixtures | Search and filter tests
- **Files likely affected:** `packages/sources/src/ats/*`, `packages/db/src/schema/discovery.ts`, `packages/db/migrations/*`, `packages/core/src/jobs/*`, `packages/core/src/scoring/recall-filter.ts`, `packages/db/src/match-recall.ts`, `apps/web/src/app/(app)/profiles/**`, `apps/mobile/src/profiles/*`
- **Why this model:** Many small mapping rules over six connectors with a schema change.
- **Unblocks:** T-753, T-854

### T-831 — Matching finds the right jobs among 500,000

- **Model:** Opus 5.5 · **Size:** M · **Priority:** HIGH · **Lane:** D (Data & discovery)
- **Depends on:** T-824
- **Blocked by decisions:** —
- **Hot files / collision group:** `packages/db/matching`
- **Delivers:** Closes F-58. The nearest-neighbour search takes 800 jobs from everything open and only then drops the ones that are not fully enriched, and it filters neither duplicates nor places. With 15% enriched, a person is left with a fraction of the pool. Filter before or inside the search: one candidate per role, right country or remote, right employment type and level band, using iterative scan or partial indexes, whichever the measurement favours. Jobs with only rule-based fields take part and are marked for enrichment instead of being dropped. Run the 500,000-job recall benchmark that T-308 left open and keep a smaller one nightly.
- **Acceptance criteria:** (1) At 500,000 jobs with 15% enriched, recall at 200 against exact search with the same filters is at least 0.95 for 20 seeded profiles, inside the time budget of T-308 (2) No two results for one person are the same role (3) A profile limited to one small city still gets every matching job there
- **Tests:** Recall benchmark script with recorded results | Filter tests
- **Files likely affected:** `packages/db/src/match-repo.ts`, `packages/db/migrations/*`, `packages/evals/**`, `docs/runbooks/*`
- **Why this model:** Index and query design that needs measuring, not guessing.
- **Unblocks:** T-830, T-886

### T-886 — Matching finds as many jobs in one big city as anywhere

- **Model:** Opus 5.5 · **Size:** M · **Priority:** HIGH · **Lane:** D (Data & discovery)
- **Depends on:** T-831
- **Blocked by decisions:** —
- **Hot files / collision group:** `packages/db/matching`
- **Delivers:** A technical gap that T-831 measured and wrote down (docs/runbooks/match-recall.md, 'The known limit'). When a person's filters leave more than 1,000 jobs but under about 2% of all open jobs, the vector search returns 64% of the exact answer at 500,000 jobs, because there are too many to rank exactly and too few for the index. Title recall still works, so what goes missing is good jobs under a neighbouring title; until this lands, a person in the gap still gets up to 300 jobs found by title. The recorded case is on site or hybrid only in three states. Product expects the same for on site or hybrid only around one large city, such as New York or San Francisco, which is common among the first people we serve. Measure that case first, then close the gap. The runbook names two ways, a place key stored beside the vector or an index per state; choose by measurement, and count what each costs in index size, write speed during a crawl and build time. The filter's meaning (`recallAdmits` in packages/core/src/scoring/recall-filter.ts) does not change, and searches that are good today keep their recall and time.
- **Acceptance criteria:** (1) At 500,000 jobs with 15% enriched, recall at 200 against exact search with the same filters is at least 0.95 for on site or hybrid only within 25 miles of one large city, and for three states without relocation, at a p95 of 200 ms or less (2) The five kinds of profile recorded for T-831 keep a recall of at least 0.95 and a p95 of 50 ms or less (3) The two narrow kinds join the nightly benchmark, and the runbook's known limit is replaced by the new figures (4) The runbook records index size, build time and the cost of a crawl's writes before and after
- **Tests:** Recall benchmark with the two narrow kinds | The existing filter and reference-rule tests, unchanged
- **Files likely affected:** `packages/db/src/match-recall.ts`, `packages/db/src/match-recall.bench.int.test.ts`, `packages/db/src/schema/discovery.ts`, `packages/db/migrations/*`, `.github/workflows/nightly-load.yml`, `docs/runbooks/match-recall.md`
- **Why this model:** Index design on the largest table, decided by measurement.

### T-889 — The extension fills forms with an invisible bot check, and the person presses Submit

- **Model:** Opus 5.5 · **Size:** S · **Priority:** HIGH · **Lane:** A (Apply engine)
- **Depends on:** T-408, T-954
- **Blocked by decisions:** D-26
- **Hot files / collision group:** `apps/extension`
- **Delivers:** cole approved this on 2026-12-31 ('Yes, fill and leave the check alone'); the amendment to ADR-0034 records it. Today the extension stops before the first field on any bot check, visible or not: `executeFillPlan` takes `passiveChecksOpen`, closed by default, and `startContent` (apps/extension/src/content/run.ts) never passes it. Pass it as open there, so a form whose only checks are passive in T-954's sense is filled. Nothing else opens: an interactive or unclassified check, an emailed code or a login wall stops the fill as today, also when it appears while filling. The extension never touches, reads, waits on or influences the check, and it never presses Submit; the person does. `detectOutcome` in the same file reports any check on the page as a challenge after the person submits, so with passive checks filled it must count only the ones that stop. Sending without a press (T-957, T-959) and the cloud runner keep their own switches and do not change. The build also updates `CLAUDE.md`, doc 05 and the threat register to say that filling is allowed and what still stops it.
- **Acceptance criteria:** (1) Fixture forms with a passive check on Greenhouse, Lever and Ashby are filled, and a person's press is what submits them (2) A visible check, an unknown vendor, an emailed code and a login wall still stop the fill before the next field, also when a passive check turns visible while filling (3) After the person submits, a page that still shows only a passive check is not reported as a challenge; validation errors and a visible check are reported as before (4) No code reads, writes or waits on a check's field or frame, and the guards `extension-never-submits`, `extension-no-submit` and `challenge-token` are unchanged and pass (5) `SubmitGate` and the T-959 switch are unchanged: the runner still refuses a page with a passive check while the switch is off (test)
- **Tests:** Extension e2e on fixtures: passive, visible, and passive that turns visible | Unit tests of `detectOutcome` for both classes | The existing guard self-tests, unchanged
- **Files likely affected:** `apps/extension/src/content/run.ts`, `apps/extension/e2e/*`, `packages/ats-core/README.md`, `CLAUDE.md`, `docs/plan/05_SECURITY_MODEL.md`, `docs/security/register/threats.py`
- **Why this model:** A small change at a hard safety line, so Opus builds it and a reviewer checks the line.

### T-983 — Check a recruiter's email and turn it into a job card

- **Model:** Opus 5.5 design → Sonnet 5.5 impl (Opus review) · **Size:** L · **Priority:** MEDIUM · **Lane:** I (Inbox & insights)
- **Depends on:** T-504
- **Blocked by decisions:** —
- **Hot files / collision group:** `apps/workers/gmail`
- **Delivers:** cole approved this on 2026-12-31 ('Yes, with a reply they send'). Today a recruiter's email gets a label and nothing else. For a person who connected Gmail, each email in T-502's recruiter category becomes one card: the company, the job, how well it fits, and what the email leaves out, such as pay or place. The card says in plain words what we could check: whether the sender's address belongs to the company's own website, and whether the job is open on the company's own career page, from the postings we already hold. What we can't confirm is shown as 'could not confirm', which will be common for outside agencies; no card ever says that an email is safe. It warns about known tricks, such as asking for money or moving the talk to Telegram or WhatsApp. It offers a short reply that asks for what is missing, built from fixed sentences; the person reads it, can change it and sends it. Nothing goes out by itself. We keep the job facts and the results of the checks, never the text of the email. Links in an email are never opened, and text from it is never treated as instructions. Opus writes docs/design/T-983.md first, and Security agrees to it before any build: which facts are kept and for how long, how a sender's domain is proven when a mail server's own checks fail, and what a model may see under T-924's consent. Reading it from Gmail reaches no one until Google has accepted that access (T-504); recruiters' mail that arrives through T-1014 can use it before then. Evidence: https://claude.ai/artifact/YaFgBUczkcGjXHwJLKvTGw.
- **Acceptance criteria:** (1) Security's agreement to docs/design/T-983.md is recorded before the first build pull request (2) No subject line, body or link of an email is stored, logged or put in a trace (planted-value test) (3) A sender whose domain only looks like the company's, or whose mail fails its own authentication, is never shown as belonging to the company (look-alike set) (4) Each check reads confirmed, could not confirm or warning, and no text on any card says safe or verified for the email as a whole (copy test) (5) A job that is not among the company's open postings reads 'could not confirm', never 'fake' (6) The reply goes out only when the person sends it, and it states no fact about the person that they have not confirmed (7) Text in an email cannot change the card's checks, the reply or its address (injection set) (8) The new table has an RLS policy in the same migration, and its rows leave on disconnect and with the account
- **Tests:** Fixture set of honest, agency and scam emails, all made up | Look-alike domain and injection sets | Integration with the Gmail mock | Browser test with axe
- **Files likely affected:** `docs/design/T-983.md`, `packages/inbox/src/*`, `apps/workers/src/gmail/*`, `apps/api/src/inbox/*`, `apps/web/src/app/**`, `packages/db/src/schema/*`, `packages/db/migrations/*`, `docs/security/register/*`, `docs/plan/mobile/tools/parity.py`
- **Why this model:** Reads private email and judges senders, so Opus designs it; Sonnet builds.

### T-984 — Tell people when a company that rejected them opens a better fit

- **Model:** Sonnet 5.5 (Opus review) · **Size:** M · **Priority:** MEDIUM · **Lane:** U (User-facing UI)
- **Depends on:** T-963
- **Blocked by decisions:** —
- **Hot files / collision group:** `packages/db/saved-search`
- **Delivers:** cole approved this on 2026-12-31 ('Yes, add it'). After a rejection the application is closed and nothing brings the person back. When a company that rejected them opens a job that fits better than the one they applied to, Today shows a note: 'You applied to Acme in March. They opened a job that fits you better', with what is different this time, such as a skill added to the profile since. Companies where the person reached an interview come first. The same job posted again gives no note, unless the person's confirmed facts have changed. It uses the fit score and the matching of new jobs that exist by then (T-963), with no model call of its own. The waiting time between two applications to one company still counts, an employer the person excluded gives no note, and automatic applying follows the approval they already gave; the note itself never applies. One press says 'never this company again' and uses the exclusion that exists. Evidence is thin and says so: https://claude.ai/artifact/YaFgBUczkcGjXHwJLKvTGw.
- **Acceptance criteria:** (1) A new job at a company that rejected the person, with a higher fit than the first one, gives one note; a lower or equal fit gives none (2) Each job gives at most one note, also when it is a duplicate or posted again (3) Each difference named in the note comes from stored facts and carries their ids; when there is none, the note names only the better fit (4) No note for an excluded company or during the waiting time between two applications; it appears when that time is over, if the job is still open (5) A company where the person reached an interview is listed before one where they did not (6) 'Never this company again' stops notes and automatic applications to it at once
- **Tests:** Integration tests over application histories | Clock test for the waiting time | Browser test with axe
- **Files likely affected:** `packages/core/src/**`, `packages/db/**`, `apps/workers/src/**`, `apps/api/src/**`, `apps/web/src/app/**`, `docs/plan/mobile/tools/parity.py`
- **Why this model:** Known data and matching; Opus reviews the rules on exclusions and waiting time.

### T-759 — Our cloud sends first, and nobody has to install anything

- **Model:** Opus 5.5 · **Size:** L · **Priority:** CRITICAL · **Lane:** A (Apply engine)
- **Depends on:** T-956, T-959
- **Blocked by decisions:** D-36
- **Hot files / collision group:** `packages/core/policy`
- **Delivers:** cole chose this on 2026-12-31 ('Cloud now, test sign-in after launch'); ADR-0042 holds the rules. Today `chooseSendRoute` (packages/core/src/policy/send-route.ts) picks a paired extension first and the runner only after 24 hours without one. Turn the order around for Greenhouse, Lever and Ashby: the runner when its T-959 switch is open for that person, otherwise the extension when it is paired and T-957 is on main, otherwise wait with the reason. Every rule of the send check, the approval, the terms register and SubmitGate stays. **Network first:** the runner network is a /23 with /27 subnets and at most 25 attempts at once per hiring system, near its limit at about 1,000 users (Architect's estimate), and changing it later replaces the whole network. Its first pull request picks the range and the cap for the first year and must be on main before the first production deploy. It lays out the address blocks for three zones from the start and builds one, because adding a zone later can move the blocks of the existing subnets. It runs in one zone in dev, staging and the production pilot; three zones is a named step in the runbook before a system opens to everyone. **At the cap an attempt waits its turn;** today the launch fails and the application falls back to a press. **At a visible check, an emailed code or a login** the runner stops as ADR-0034 says, and the person gets the prepared answers and the link to send it in their own browser. **Pilot order,** in docs/runbooks/auto-runner-gate.md: first deploy with the task limit raised, the four network checks of infra.md, 100 clean fixture runs on the deployed commit, the T-959 switch for the owner only, 20 watched runs per system on cole's own account and by cole's own choice of jobs, the reviewer's date, and only then the switch for others. The pilot records minutes per attempt, image size and the checks met per system, so the cost and the share a server can finish are measured. The runbook's old note about an `auto_runner` flag for others is replaced by the T-959 switch. No screen tells a person to install the extension before they can send; it is offered only on a form where it helps. **The reason is part of this item:** the API returns why an application waits, as one closed code (the 25 at once for that hiring system, the daily limit, the switch), and the application's own page on web and phone says it in one sentence. T-960 then brings the reasons together on Today. **No watched run of the pilot starts before part 1 of T-1022 is on main** (Security, 2027-01-01). The pilot on Lever and on Ashby also waits for T-1024, because we hold no form for those two before it; Greenhouse goes first.
- **Acceptance criteria:** (1) With no extension paired, a covered fixture application on each of the three systems is sent by the runner and recorded once; with one paired, the runner still goes first (route table test) (2) With the runner's switch closed or unreadable for that system, nothing is sent by it, and the reason is shown (3) The 26th attempt on one system waits and is sent later; it is not turned into a request for a press, the person sees why it waits, and it counts against the daily limit only once it is sent (test at the cap) (4) A visible check, an emailed code or a login page ends the attempt with no further action on the page, and the person gets the link and the prepared answers (5) The network range, cap and number of zones are recorded in infra and the runbook before the first production deploy, with the count of users they serve (6) Going from one zone to three leaves the first zone's subnets unchanged (infra test) (7) Each environment's AWS budget (T-981) counts the runner where it is on, about $375 a month in one zone (estimate) (8) The pilot record holds minutes, image size and checks met per attempt, without personal data (9) No route opens to anyone but the owner without a complete T-959 record (existing test unchanged) (10) From sign-up to the first send, no step requires the extension (browser test)
- **Tests:** Route truth table | Launcher test at the cap | Infra policy and snapshot tests | Browser journey without an extension | Fixture soak on the changed runner
- **Files likely affected:** `packages/core/src/policy/send-route.ts`, `packages/contracts/src/auto-egress.ts`, `apps/workers/src/auto-runner/*`, `infra/src/**`, `docs/runbooks/auto-runner-gate.md`, `docs/runbooks/infra.md`, `apps/web/src/app/**`, `docs/design/T-957.md`
- **Why this model:** It changes which machine sends for people, on the most dangerous path in the product.
- **Unblocks:** T-960, T-1011, T-1022

### T-1010 — The automatic daily limit counts what people send themselves too

- **Model:** Opus 5.5 · **Size:** S · **Priority:** HIGH · **Lane:** A (Apply engine)
- **Depends on:** T-956
- **Blocked by decisions:** —
- **Hot files / collision group:** `packages/core/policy`
- **Delivers:** cole chose this on 2026-12-31. Asked 'Should the daily automatic limit count only what Autopilot sends by itself?', the answer was 'No, count everything'. Today the approval's daily limit counts only automatic sends: `coveredToday` (packages/db/src/send-facts.ts) counts `start_submit` events that carry an `approval_id`, and the placer (`placerReservedToday`) counts only what it reserved itself. Count every application sent that day, whoever pressed: automatic, one press in our app, seen by the extension, or marked as sent by hand. Each application counts once, and one that is undone stops counting. The count reads `applications.submitted_at` and the event that entered `submitted`, which #969 writes, so it agrees with what caps and usage read. The placer leaves room for what the person already sent, so it does not prepare applications that would only wait for tomorrow. The limit still holds back automatic sends only: a person's own press is never refused by it, and the plan's own limit is unchanged. The count is read under the approval row lock, as today. The words where the limit is set say that applications people send themselves count too.
- **Acceptance criteria:** (1) With a limit of five and three sent by the person that day, two go out automatically and the third waits for tomorrow with the limit as its reason (2) Each of the four ways of sending counts once, and an undone one stops counting, an observed submit included (table test) (3) A person's own press goes through when the automatic limit is used up (4) Two sends at the same moment cannot both take the last place (two-connection test) (5) The placer reserves no more than the places left after the person's own sends (6) The setting's words on web and phone say that the person's own applications count
- **Tests:** Send gate and placer integration tests | Two-connection test | Copy test
- **Files likely affected:** `packages/db/src/send-facts.ts`, `packages/db/src/queue-reserve.ts`, `apps/workers/src/match/placer.ts`, `packages/core/src/policy/approval.ts`, `apps/web/src/app/**`, `apps/mobile/src/**`
- **Why this model:** Small, but in the send gate and under its lock, so the lane that owns the gate builds it.
- **Unblocks:** T-1020, T-1021

### T-1011 — Press Send in our app, and the cloud sends it

- **Model:** Opus 5.5 · **Size:** M · **Priority:** CRITICAL · **Lane:** A (Apply engine)
- **Depends on:** T-759
- **Blocked by decisions:** D-36
- **Hot files / collision group:** `apps/api/auto-attempt`
- **Delivers:** Part of cole's choice of 2026-12-31 (ADR-0042). When a job on Greenhouse, Lever or Ashby needs a person, they do it in our app, on web or phone, without opening the form. **A new question** is asked there in the form's own words, with its choices. **A statement to certify** is shown word for word, and only the person can agree to it; it is never saved for another application. Then they press Send on the review screen, and the runner sends that application. One press covers one application: exactly the answers, files and statements on the screen, tied to that version by its hash. The runner opens the form afresh. If a question or a statement has changed, or a new one has appeared, it sends nothing and asks again. Everything else is as for an automatic send: SubmitGate, the duplicate check, the terms register, the T-959 switch, the kill switch, and never a second click after an unclear result. A press is possible only where the runner's switch is open for that person; elsewhere the person gets the link and the prepared answers, as today. We never show the runner's page to the person or pass their clicks to it (Security, 2026-12-30). The daily limits count it as sent by the person (T-1010). **Order:** another lane can start before T-759 is on main with the first two parts: the stored press with its version hash and route, then the screens on web and phone, both behind the closed switch. The last part, the runner taking a pressed application, needs T-759's route order and its waiting line at the cap.
- **Acceptance criteria:** (1) A fixture application with one new question and one statement goes from the review screen to sent, on web and phone, with nothing installed (2) A changed word in a question or statement between the press and the send means nothing is sent and the person is asked again (test) (3) A press cannot send another application, another version, or the same one twice, also when pressed twice at once (test) (4) A statement is never pre-ticked, never answered by a model and never reused (5) With the switch closed, the terms entry missing or the kill switch on, the Send button is not offered and a direct request is refused (6) The snapshot shows exactly what was sent and that the person pressed Send
- **Tests:** Runner tests on fixtures with changed forms | Authorization matrix row | Two-press race test | Browser and phone journeys
- **Files likely affected:** `apps/api/src/auto-attempt/*`, `apps/runner/src/*`, `packages/contracts/src/**`, `packages/db/src/**`, `packages/db/migrations/*`, `apps/web/src/app/**`, `apps/mobile/src/**`, `docs/plan/mobile/tools/parity.py`
- **Why this model:** A person's press turned into a send by our servers; the binding between the two must be exact.
- **Unblocks:** T-1012

### T-1012 — Design: sign in on Workday with accounts we make

- **Model:** Opus 5.5 · **Size:** M · **Priority:** LOW · **Lane:** A (Apply engine)
- **Depends on:** T-1011
- **Blocked by decisions:** D-36
- **Hot files / collision group:** `docs/design`
- **Delivers:** **After the launch, and only after a lawyer's written yes** to question 37 of the lawyer list (https://claude.ai/artifact/5VV8FjNcVY2QpA51EVFwZ4). cole, 2026-12-31: 'Cloud now, test sign-in after launch', on cole's own account first. The options and what we found are in https://claude.ai/artifact/PN2R5cyGEb3R2MDC5Cetki. Two steps. **1. Count by hand:** a person, not a tool, opens about 30 public Workday application pages of different employers, signed out, typing nothing and making no account, and notes whether an account is needed and whether a visible check shows before sign-in. Emailed codes can't be seen this way and stay unknown until the test. **2. The design,** docs/design/T-1012.md with its own ADR, for one account per employer in the person's name, with a random password that only that account has. It must hold Security's conditions: never a password the person already uses; its own store and key, one data key per person and site; only the sign-in runner can decrypt, for one login per attempt, and types it only on that employer's checked host; no staff, API answer, model, log, trace or screenshot ever holds it; a step-up to turn it on or to see it; deleted on request, with the account, and after 90 days unused; alarms and an outside test before anyone but cole. We never read a code from a person's email, and we stop at a visible check. Whether the person may type a code in our app is put to cole as a question, because it changes a hard rule. The rules in CLAUDE.md and ADR-0033 about logins and accounts stand until that ADR is accepted. Building it needs its own items and cole's yes.
- **Acceptance criteria:** (1) The lawyer's answer, with its date, is in the design before step 2 starts (2) The hand count names the number of pages, the date and what was seen, with no employer's data kept beyond that (3) Security agrees to the design in writing, with new threat rows for vault theft and look-alike sites (4) The design states what a leak would expose, the cost per application, and what ends the test (5) The design's ADR gives the exact new wording of the login line in CLAUDE.md; until it is accepted, that line and ADR-0033 stand
- **Tests:** None; a design. The build items carry the tests
- **Files likely affected:** `docs/design/T-1012.md`, `docs/adr/*`, `docs/security/register/*`
- **Why this model:** Holding logins for people is the highest risk we could add, so the design comes alone.

### T-1013 — Design: employers' replies without a Gmail connection

- **Model:** Opus 5.5 · **Size:** M · **Priority:** CRITICAL · **Lane:** I (Inbox & insights)
- **Depends on:** T-502
- **Blocked by decisions:** D-37
- **Hot files / collision group:** `docs/design`
- **Delivers:** cole, 2026-12-31: 'We're gonna have to build both. We cant delay launch waiting for google approval.' docs/design/T-1013.md covers two ways into one pipeline (ADR-0043). **Way 1, our address:** each person gets a private application address on a mail domain of ours; we receive the mail, sort it with T-502, record the outcome and forward it. **Way 2, their own address:** they apply with +jobs and set up a rule that forwards a copy of that mail to a private address with us; we sort it and send nothing back. Both ways use one address per person, not one central address (cole, 2026-12-31: 'Okay approved', cmsg_012TUKQvKZnsendvkXPtrai99yRBTddUyoN3C87ywDzxri): a private address says whose mail it is without trusting what the message claims, so a forged message to a shared address cannot move someone's application, and Gmail's confirmation reaches the right person. The design says how long and random the address is, how often wrong addresses may be tried, and how a leaked one is replaced. It also decides whether the forwarding address may be the same as the application address: employers see the second one, so it is no longer private. Today no form gets the +jobs address: every form is filled with the account address, and the stored contact email is not used, so T-1014 adds the choice of address. The design holds Security's conditions: a separate mail domain; random addresses that are never given to anyone else; raw mail encrypted under its own key; only category, sender domain and time kept for good; one isolated worker that reads mail, and no staff; links and attachments never opened; a model may see a shortened excerpt under the AI consent (T-924), never code mail; a code is never extracted, used, shown or logged by us. Our address and the +jobs address go only on forms without an account; Workday, Taleo and iCIMS keep the person's plain address, so no password reset reaches us. It never meets a password store (T-1012). **The design settles, with reasons:** how long a readable message is kept, because Security wants it gone once forwarded and the mail view (T-1015) and a summary of rejections need it a little longer; which address the resume shows, because a resume outlives an account; what a person sees when they leave (12 more months of forwarding or a stop); how one listed domain is kept from stopping everyone's mail; and what a form that refuses '+' or an unknown mail domain gets. Architect's estimates, not measured: about 17 points for way 1, and about $0.15 a person a month at 500 messages. The mail domain is permanent and cole picks it; it can be neutral, for mail only.
- **Acceptance criteria:** (1) Security and the Architect agree in writing before the first build pull request (2) New threat rows cover a stolen mailbox domain, a guessed address, hostile mail, a wrong forwarding rule and a mail loop (3) The kept data, its place and its time are in one table, with the privacy policy text that matches (4) The question of the mail domain is put to cole with a recommendation (5) cole's yes of 2026-12-31 to showing Gmail's forwarding code once ('Yes, show it once', ADR-0043) is in the design (6) The design gives the exact sentence CLAUDE.md gains, and how the message is checked: signed by google.com, naming the address of that person's own set-up, and nothing shown for a stale set-up (7) The design says for how long a replaced address keeps bouncing (8) The design says what is kept, and why, for an address after its account is deleted, and that question is on the lawyer list
- **Tests:** None; a design. The build items carry the tests
- **Files likely affected:** `docs/design/T-1013.md`, `docs/adr/0043-job-mail-without-a-gmail-connection.md`, `docs/security/register/*`, `docs/legal/privacy-policy.md`
- **Why this model:** We become the way an interview invitation reaches a person, and hold their mail, so the design comes first.
- **Unblocks:** T-1014

### T-1014 — Receive and sort employers' replies ourselves

- **Model:** Opus 5.5 · **Size:** L · **Priority:** CRITICAL · **Lane:** I (Inbox & insights)
- **Depends on:** T-1013
- **Blocked by decisions:** D-37
- **Hot files / collision group:** `apps/workers/inbound`
- **Delivers:** The build of T-1013's shared part. First the mail domain and its records in infra, any test domain in dev and staging, the real one once cole has picked it. Then receiving (SES to an encrypted bucket and a queue), one private address per person and purpose, unguessable and replaceable, and an isolated worker with limits on size and depth that drops duplicates, passes any excerpt for a model through the S3 screen, sorts with T-502 and hands the outcome to the existing linker. The person is known by the private address, never by the sender. **For a forwarded copy (way 2):** SPF fails by nature, so the sender check uses the employer's own DKIM signature, or the seal (ARC) of the person's mail provider, never the From line, and mail without either counts as less trusted, not as spam. Mail not addressed to that person's +jobs address is dropped before its content is stored or logged; when many are dropped, we stop accepting and tell the person. Nothing is ever sent from this path: no forward, no bounce, no reply. An outcome from either way can be undone, never triggers a send and never overrides one the person confirmed.
- **Acceptance criteria:** (1) A reply sent to a person's address moves the right application, and undo restores it (integration) (2) Verification and password reset mail never reaches a model, a log or an outcome, and a planted S3 answer never reaches a model; no raw body is in a log, a trace or a DBOS checkpoint (planted-value tests) (3) No subject, body or link stays after the time the design names (test with the clock moved) (4) A forged sender, a look-alike domain, mail to an unknown address and a forged From inside a valid forward change nothing (test set) (5) A form gets the address the person chose, and a form with an account gets the plain address (test per system) (6) A forwarded message whose To is not that person's +jobs address leaves no content behind (test) (7) A copy received twice counts once (8) The worker's role can read only the mail bucket and has no Gmail, sending or crawler rights (infra policy test) (9) The age of the oldest waiting message raises an alarm (10) Junk sent to an address by a stranger cannot stop that person's mail: only mail that their own mailbox forwarded counts toward the stop (test) (11) The new tables have an RLS policy in the same migration, are in the export, and their rows leave with the account
- **Tests:** Integration with stored test messages, all made up | Hostile mail set: nested parts, huge parts, injection | Infra policy and snapshot tests | Retention test
- **Files likely affected:** `infra/src/**`, `apps/workers/src/inbound/*`, `packages/inbox/src/*`, `packages/db/src/schema/*`, `packages/db/migrations/*`, `docs/security/register/*`, `docs/runbooks/inbound-mail.md`
- **Why this model:** Parses hostile mail and holds private messages; Opus.
- **Unblocks:** T-1015, T-1016, T-1017

### T-1015 — See employers' replies in the app

- **Model:** Sonnet 5.5 (Opus review) · **Size:** M · **Priority:** HIGH · **Lane:** U (User-facing UI)
- **Depends on:** T-1014
- **Blocked by decisions:** D-37
- **Hot files / collision group:** `apps/web/inbox`
- **Delivers:** A list of the mail we received for the person, on web and phone web: what needs them first, then the rest, with rejections together in one quiet section. A message opens as plain text for as long as the design keeps it, with no remote images and no live link inside it. When forwarding is late or failed, the message is here and a notification says so, which is why this comes before forwarding. Mail with a sign-in code is listed as 'sign-in mail, sent on to your inbox' and never opens here. The person can mark a sorted message as wrong.
- **Acceptance criteria:** (1) A message that could not be forwarded is readable here, and the person is told (integration) (2) Opening a message loads nothing from outside and runs nothing (browser test with a hostile message) (3) No screen shows a code or a reset link (planted-value test) (4) After the kept time the row says what it was, without the text (5) Correcting a category moves the application back or forward with undo (6) Each page and action has a parity row
- **Tests:** Browser tests with axe | Component tests per state
- **Files likely affected:** `apps/web/src/app/**`, `packages/app-client/**`, `apps/api/src/inbox/*`, `docs/plan/mobile/tools/parity.py`
- **Why this model:** Screens over data T-1014 already stores.
- **Unblocks:** T-1016

### T-1016 — Forward employers' replies to the person's inbox

- **Model:** Opus 5.5 design → Sonnet 5.5 impl (Opus review) · **Size:** M · **Priority:** HIGH · **Lane:** I (Inbox & insights)
- **Depends on:** T-1014, T-1015
- **Blocked by decisions:** D-37
- **Hot files / collision group:** `apps/workers/inbound`
- **Delivers:** Way 1 only. We send a new message from our own mail domain, on a subdomain apart from our notifications, that names the employer and has Reply-To set to them, so the person answers from their own address. We do not send as the employer, and nobody replies through us. Mail that SES marks as spam or as carrying a virus is not forwarded; the person sees that it was held, with its sender and time (T-1015), so a wrongly held invitation is found. Code and reset mail goes out at once and is not kept. The person chooses whether rejections are forwarded or go into one summary; forwarding is the start setting until they choose. Bounces and complaints are counted per person and in total, and stop forwarding to an address that refuses it. A failed forward is tried again and then shown in the app. If it is late, launch can go on with T-1015 and a notification.
- **Acceptance criteria:** (1) A forwarded reply passes SPF, DKIM and DMARC as ours, and Reply-To is the employer (test with a real mailbox of our own, noted in the runbook) (2) A message is forwarded once, also after a worker dies in the middle (3) An interview, an assessment or an unclear message is always forwarded, whatever is chosen for rejections (test) (4) A forward that keeps failing shows in the app and tells the person (5) An automatic reply or a bounce never starts a loop (test) (6) Outside prod, mail goes only to the allow-listed test addresses
- **Tests:** Integration with the mail mock | Loop, bounce and complaint tests
- **Files likely affected:** `apps/workers/src/inbound/*`, `apps/workers/src/notify/*`, `infra/src/constructs/mail.ts`, `docs/runbooks/inbound-mail.md`
- **Why this model:** Opus fixes the retry, loop and reputation rules; Sonnet builds.

### T-1017 — Choose the application address, and set up a rule for your own

- **Model:** Sonnet 5.5 (Opus review) · **Size:** L · **Priority:** HIGH · **Lane:** U (User-facing UI)
- **Depends on:** T-1014
- **Blocked by decisions:** D-37
- **Hot files / collision group:** `apps/web/settings`
- **Delivers:** At sign-up and in Settings the person picks: an address from us (nothing to set up) or their own. Each choice says what employers see and what we read. Forms with an account always use the plain address, and the page says so. **Own address:** a guided page for Gmail and one for Outlook.com, on a computer: add the private address as a forwarding address, confirm it, add the rule for +jobs mail only, and send a test message that proves only +jobs mail arrives. Gmail sends its confirmation to us, so during a set-up the person started, and only for an authenticated message from Google that names their address, the page shows it once and it is deleted; the person confirms it, we never open the link. cole said yes to this one exception on 2026-12-31 ('Yes, show it once', ADR-0043). **The step does not ship before the matching line in CLAUDE.md is merged;** this item's first pull request adds it, in the words of docs/design/T-1013.md. The page warns against 'forward all mail', and says that work Microsoft accounts often block forwarding. **Rejections leave the inbox by the person's own filter:** offer the filter file of T-501, which no page offers today. Its rejection filter must first leave out mail that also asks to talk or meet: on our test set it matches 54 of 72 rejections, and also 9 of 144 interview messages, all of one kind ('we decided not to move forward, but another team would like to talk'). Without a rule the person can still mark replies by hand. The extension takes no part: reading Gmail's page would need access to the whole mailbox (Security's ruling). The first pull request also corrects the row on emailed codes in docs/plan/05_SECURITY_MODEL.md, and needs both reviewers.
- **Acceptance criteria:** (1) The address on a form is the one chosen, and a form with an account gets the plain address (test per system) (2) A Gmail confirmation is shown only to the person who started the set-up, once, and never for another address (test) (3) The test message goes to the person through the notification path and its limits, never the inbound one, and ends in 'works' or names the step to fix; a rule that forwards other mail is reported (4) The rejection filter matches no interview or assessment message of the labelled set (test that fails today) (5) The file with the filters was imported once by hand in a real Gmail account, with the date in the guide (6) Changing the address changes new applications only, and says that old ones keep the old address (7) Each page and action has a parity row
- **Tests:** Browser tests with axe | Filter tests over the labelled set | Contract tests for the choice
- **Files likely affected:** `CLAUDE.md`, `apps/web/src/app/**`, `packages/inbox/src/filters/*`, `packages/core/src/profiles/*`, `packages/app-client/**`, `apps/api/src/profiles/*`, `docs/plan/mobile/tools/parity.py`
- **Why this model:** Screens and a filter change against fixed rules.

### T-1018 — Launch without Google's approval, with Gmail switched off

- **Model:** Sonnet 5.5 (Opus review) · **Size:** S · **Priority:** HIGH · **Lane:** S (Security)
- **Depends on:** T-513
- **Blocked by decisions:** D-37
- **Hot files / collision group:** `docs/security`
- **Delivers:** cole, 2026-12-31: launch does not wait for Google. Gate G10 (CASA and restricted-scope approval) stops blocking the launch gate and instead blocks one thing: offering the Gmail connection. In prod no page offers it until the approval and its date are in docs/security/casa/status.json **and** the answer to question 39 of the lawyer list is recorded, on whether Google's Workspace AI Tools Addendum (from 2027-02-01) covers our sorting. The code of T-504 stays. Before the connection is offered, its limit counts everyone who ever connected, because Google's 100 is for the whole life of the project, while `app_gmail_connection_count()` counts only those connected now.
- **Acceptance criteria:** (1) The launch gate passes without a Letter of Validation when Gmail is switched off, and fails when it is on without one (gate self-test) (2) With Gmail off, no web or phone page and no API route starts a Google consent (test) (3) A person who connected and left still counts toward the limit (integration)
- **Tests:** Launch gate self-test | Integration test of the limit
- **Files likely affected:** `docs/security/tools/*`, `docs/security/launch-gate.md`, `apps/web/src/app/**`, `apps/api/src/inbox/*`, `packages/db/src/gmail.ts`, `packages/db/migrations/*`
- **Why this model:** Small changes to existing gates.

### T-1019 — Send my own resume file, unchanged

- **Model:** Opus 5.5 design → Sonnet 5.5 impl (Opus review) · **Size:** M · **Priority:** HIGH · **Lane:** C (Coach & agents)
- **Depends on:** T-745, T-955
- **Blocked by decisions:** —
- **Hot files / collision group:** `apps/web/profiles`
- **Delivers:** cole approved this on 2026-12-31 ('Yes, a choice per profile', before the launch). Tailoring stays the default. In a job profile the person can choose 'Send my own file' and pick one they uploaded. Every application from that profile then sends exactly that file, byte for byte, also when it goes out by itself. Answers and the cover letter work as now, from confirmed facts only, and no model call is made for the resume. The page that shows what will be sent shows the file itself. The approval for automatic sending (T-955) covers the file the person chose; replacing it asks for the approval again. The file must have passed the virus scan and be of a type the form takes; if the form takes another type, or the file is too large, the application waits for the person with that reason, and we never convert it. The setting says that we have not checked what the file claims, and that the address and the phone number in it are what employers will see (T-1013). Opus writes the short design: where the choice sits in the profile, the approval and the send record. The design also says what happens to S3 values inside an own file (birth date, ID numbers), how the approval works when the file is chosen for the first time, and that automatic sending goes on only while the profile's choice is the one last approved, tailored resumes included.
- **Acceptance criteria:** (1) The hash of the file the employer's form received equals the hash of the uploaded file, on each way of sending (fixture test) (2) A profile that uses its own file makes no resume model call (ledger test) (3) Replacing or removing the file stops automatic sending from that profile until it is approved again (test) (4) A file that is not scanned clean is never sent (5) A form that does not take the file's type or size leaves the application waiting with the reason, and nothing is converted (6) Letter and answers still pass the provenance validator (7) Switching back to tailoring changes new applications only (8) Web and phone have the choice, with parity rows (9) A choice that is not the one last approved, own file or tailored, stops automatic sending from that profile until it is approved (test in both directions)
- **Tests:** Fixture submit test comparing hashes | Approval and send gate integration tests | Browser and phone journeys
- **Files likely affected:** `docs/design/T-1019.md`, `packages/db/src/schema/profiles.ts`, `packages/db/migrations/*`, `packages/core/src/policy/*`, `apps/workers/src/**`, `apps/api/src/profiles/*`, `apps/web/src/app/(app)/profiles/**`, `apps/mobile/src/profiles/*`, `docs/plan/mobile/tools/parity.py`
- **Why this model:** It touches the approval and what is sent, so Opus designs it; Sonnet builds.

### T-1020 — Add applications made outside Autopilot

- **Model:** Sonnet 5.5 (Opus review) · **Size:** M · **Priority:** LOW · **Lane:** U (User-facing UI)
- **Depends on:** T-505, T-1010
- **Blocked by decisions:** —
- **Hot files / collision group:** `apps/web/applications`
- **Delivers:** cole approved this on 2026-12-31 ('Yes, after launch'). On Applications the person can add a job they applied to themselves: paste its link, or type the company, the job and the date. We look the link up only among the postings we already hold and never open the page, whatever site it is from. The application joins their list as 'added by you', can be moved by hand, and replies we receive can move it like any other. We do not apply to that job again. When we cannot tell whether a job is the same one, we ask instead of skipping it. An application dated today counts toward the automatic daily limit, because that limit counts everything (T-1010). It never counts as plan use, or in the numbers on how well a way of sending works (T-959). A date in the future is refused. An added application never enters a state that a sender acts on.
- **Acceptance criteria:** (1) A pasted link of a posting we hold finds that posting; any other link is stored as text and nothing is fetched (network test) (2) The placer skips a job the person added, with that as its reason (test) (3) A likely match that is not certain asks the person once (4) An added application changes no plan usage and no send route record (test) (5) Adding the same job twice keeps one entry, and removing it frees the job again (6) The state changes only through the state machine, with an audit event (7) Web and phone have it, with parity rows (8) A future date is refused, and no sending job ever picks up an added application (test)
- **Tests:** Placement integration test | State machine tests | Browser journey with axe
- **Files likely affected:** `packages/core/src/state-machine/*`, `packages/contracts/src/applications.ts`, `packages/db/migrations/*`, `apps/api/src/applications/*`, `apps/web/src/app/(app)/applications/**`, `packages/app-client/**`, `apps/mobile/src/**`, `docs/plan/mobile/tools/parity.py`
- **Why this model:** A new entry point into tested states; Opus reviews the state machine change.

### T-1021 — Say 'I sent it myself' on web and phone

- **Model:** Sonnet 5.5 (Opus review) · **Size:** S · **Priority:** HIGH · **Lane:** U (User-facing UI)
- **Depends on:** T-1010
- **Blocked by decisions:** —
- **Hot files / collision group:** `apps/web/applications`
- **Delivers:** Found by lane O4 on T-759. The copy sheet on the web tells the person to mark a sent application 'from the browser extension or the application page', and the application page has no such control; the phone has none either. Only the extension can record it. Once our cloud goes first and nobody needs the extension, a person who finishes an application on the employer's site has no way to tell us, so the job stays on their list, could be sent a second time, and does not count toward the daily limit as T-1010 asks. Add 'I sent it myself' to the application page and the copy sheet, on web and phone, through the event that exists (`mark_submitted_manually`). Today that event starts only from `awaiting_review`, `approved` and `manual_prep`. An application that the cloud gave back at a visible check, an emailed code or a login is in `needs_you`, and one waiting in line for the cloud is in `auto_ready`; both must be able to take it too. Marking a waiting one takes it out of the line in the same transaction. While an application is being sent the control is not offered. After an unclear result it is the answer to 'Did it arrive?'. The mark reads 'sent, you told me', is never shown as confirmed by the site, and does not enter the record of how well a way of sending works (T-959). One press of Undo takes it back to a state that nothing sends without a press: a mark made from `approved` or `auto_ready` goes back to `awaiting_review`, and one made from `needs_you` goes back to `needs_you`, never through `resume`. The mark and the claim of a sender take the same row lock, and the claim filters on the state in its own statement. The mark writes no press, attempt or pilot row.
- **Acceptance criteria:** (1) The application page and the copy sheet offer it on web and phone, and every sentence that points to the control names a place where it exists (2) It works from each state in which a person can have sent it, also after the cloud stopped at a check, an emailed code or a login (table test) (3) A marked application is never sent by the cloud or the extension, also when the mark and the claim come at the same moment (two-connection test) (4) It is not offered and is refused while the application is being sent (5) It counts once toward the daily limit and is never shown or counted as confirmed by the site (6) Undo goes to the state named above for every state the mark can start from, and no claim query picks that state up (table test); it stops the count, and a second mark after it counts once (7) The state changes only through the state machine, with an audit event (8) Each new action has a parity row
- **Tests:** State machine table tests | Two-connection test against the claim | Browser and phone journeys with axe
- **Files likely affected:** `packages/core/src/state-machine/*`, `packages/db/src/applications.ts`, `packages/contracts/src/applications.ts`, `apps/api/src/applications/*`, `apps/web/src/app/(app)/applications/**`, `packages/app-client/**`, `apps/mobile/src/**`, `docs/plan/mobile/tools/parity.py`
- **Why this model:** Small and close to existing code; Opus reviews because it must never lead to a second send.

### T-1022 — The cloud runner and forms with only an invisible bot check

- **Model:** Opus 5.5 · **Size:** M · **Priority:** HIGH · **Lane:** A (Apply engine)
- **Depends on:** T-759, T-954, T-959
- **Blocked by decisions:** D-26
- **Hot files / collision group:** `apps/runner`
- **Delivers:** Found by lane O4 in the T-978 journeys. cole decided on 2026-12-25 that such a form may be sent openly, after a pilot (ADR-0034, D-26), and the switch of T-959 holds the answer per system (`send_routes.passive_checks`). But the answer never reaches `apps/runner/src/run.ts`, so the runner hands every such form back to the person. ADR-0034 expects most forms on the three systems to carry such a check, and opening it to everyone needs five watched runs that met one. Security ruled on 2027-01-01 that it may be wired, with the conditions in this item. Every switch stays closed in the code; an operator opens it. **Part 1, a small pull request of its own, before any watched run on any system, also with the switch at `false`:** in production the runner's browser and firewall block the usual addresses of reCAPTCHA, hCaptcha and Turnstile, so a form can look as if it had no check. A blocked or failed request to a known check vendor's host makes the page unclassified and stops the run; it is remembered for the whole run and read again just before the click; only the vendor's name is kept, never the address. **Part 2, the hosts:** for a system whose switch may open, the check has to load as for any visitor. Only hosts seen on that system's forms in the T-958 count are added, as exact names per hiring system and never with a wildcard, the same in browser, firewall and DNS list. `www.google.com` is allowed in the browser only under `/recaptcha/`. If a system needs a host that Security refuses, its switch stays closed. An operator runs the count; this part waits for it. **Part 3, the wiring:** the only source of the answer is the T-959 row for this person, this system and the route `runner`, never configuration, a flag or the runner itself. The server reads it twice, with the attempt and at the click in the same transaction as the approval, the kill switch and the limits; the stricter answer wins, only exactly `true` opens, and a missing or unreadable one is closed. The answer goes to all three places that stop on a check (`verifyPage`, the fill and the submit) and to SubmitGate's own dependency, and gate and caller must both say yes. The runner sends the kind of check it sees (`none` or `passive`) with its click request, and the server refuses a missing kind, or `passive` with a closed switch, before it records an intent. If the page then shows another kind than the one reported, there is no click. The server stores the kind on the attempt, and the pilot record takes it from there and notes whether the send was pressed or automatic. Both hold the kind only, never a token, an address or text from the page. Fixtures open only through the existing fixture setting, which production refuses. Before the switch opens to everyone, T-959 part 3 and T-953 part 2d are on main. The same switch covers a send that the person presses in our app (T-1011), because our server clicks there. **The runbook** (step 3 of docs/runbooks/zero-click-pilot.md): each system starts with `false` and goes to `true` for the owner after three watched runs without a check that the page confirmed; if the count shows fewer than 1 in 10 forms without a check, it starts with `true`, one run at a time. Nothing about the browser changes in order to pass more checks. Security's ruling: /mnt/project-files/specialists/security/T-959-passive-check-runner.md; Security reads each pull request before it lands.
- **Acceptance criteria:** (1) A blocked request to a check vendor's host on a page with no other trace of a check stops the run, with the switch open or closed, and only the vendor's name is stored (test) (2) Every combination of the early answer, the answer at the click and the kind of check (`none`, `passive`, visible, unclassified, missing) behaves as follows: `passive` is sent only when both answers are exactly true, `none` does not depend on them, and every other kind is never sent (truth table test) (3) With the switch closed between start and click there is no click and no intent, and the application is not in `submitting` (test) (4) A check that is visible or unclassified, or of another kind than the one the runner reported, stops the run at any point; one that appears after the click is never clicked past, and the result is unclear unless the page confirms (5) The allowed hosts are exact names and equal in browser, firewall and DNS list, and a `www.google.com` address outside `/recaptcha/` is aborted (test) (6) No runner code reads, touches, waits on or imitates anything for a check, including the value of its response field, and a test pins the browser's launch and context options (7) The server stores the kind of check on the attempt, and a pilot run recorded by hand with another kind is refused (8) Nobody but the owner gets it before the T-959 record is complete, including the five runs that met an invisible check (test) (9) The runbook holds the order above, and the T-978 journey that asserts today's stop becomes a send on the fixtures
- **Tests:** Truth table and two-read tests | Blocked vendor host and allowed host tests | Infra test of firewall and DNS names | Fixture journeys
- **Files likely affected:** `apps/runner/src/*`, `packages/contracts/src/auto-egress.ts`, `packages/contracts/src/routes/auto-attempt.ts`, `packages/ats-core/src/**`, `apps/api/src/auto-attempt/*`, `packages/db/src/schema/*`, `packages/db/migrations/*`, `infra/src/*`, `docs/runbooks/zero-click-pilot.md`, `docs/security/register/*`, `tools/system-test/**`
- **Why this model:** Sending code and the runner's network: Opus builds, both reviewers and Security read it.

### T-1023 — Store the closing date an employer gives

- **Model:** Sonnet 5.5 (Opus review) · **Size:** S · **Priority:** MEDIUM · **Lane:** D (Data & discovery)
- **Depends on:** T-302
- **Blocked by decisions:** —
- **Hot files / collision group:** `packages/sources/greenhouse`
- **Delivers:** T-740 asks about a contact sooner when the posting may close, and T-960 puts the waiting job that closes soonest on top, but no posting in our data has a closing date. Greenhouse's 'Retrieve a job' answer can carry one (`application_deadline`, docs.greenhouse.io/job-board.html, read on 2027-01-02); its list answer does not, and our connector does not read the field. Ashby's public posting data has none, and Lever's public posting data lists none. Jobs that an employer writes with us have `closingAt`. Read the field in the detail step, store it in a new nullable column (expand only), give it to T-740's question date and to T-960's order, and show it on the job card and the job page as 'Closes on' with the day. It is never read from the text of a posting and never guessed: without a date nothing is said, and we never say that a job has no deadline.
- **Acceptance criteria:** (1) A Greenhouse posting with a deadline stores it, a changed deadline replaces it and a removed one clears it (test with recorded answers) (2) A date that cannot be read, or one in the past, is dropped and the posting is kept (3) T-740's question comes a day before the stored date when that is sooner than its usual time, and T-960's order uses it (4) Without a date the screens and the order behave as today, and no screen says that there is no deadline (5) The day is shown on the job card and the job page on web and phone
- **Tests:** Connector test with recorded answers | Migration and order tests | Screen tests
- **Files likely affected:** `packages/sources/src/ats/greenhouse.ts`, `packages/db/src/schema/*`, `packages/db/migrations/*`, `packages/core/src/**`, `apps/web/src/app/**`, `packages/app-client/**`, `apps/mobile/src/**`
- **Why this model:** One field from an answer we already fetch; reviewed because of the migration.

### T-1024 — Read Lever and Ashby forms before we prepare an application

- **Model:** Opus 5.5 · **Size:** M · **Priority:** HIGH · **Lane:** A (Apply engine)
- **Depends on:** T-990
- **Blocked by decisions:** D-36
- **Hot files / collision group:** `packages/ats-adapters`
- **Delivers:** Found when lane S12 asked whether Lever and Ashby should count as forms we can fill. cole chose cloud sending for Greenhouse, Lever and Ashby on 2026-12-31 (ADR-0042, D-36), but outside the fixtures it can only work on Greenhouse. Greenhouse publishes a posting's questions in its public posting data and we store them with the job. Lever and Ashby publish none, both adapters return no form (`fetchSchema` is null), and no code stores one from the page. So the draft step finds no form and places the job Manual, the send check and the press in our app refuse, and the extension's fill request answers 'Form not available'. The matcher and the placer therefore count only Greenhouse as ready, and adding the two names to that list would promise a filling that does not happen. **First the design** (`docs/design/T-1024.md`, Opus; Security and the Architect read it before the build). It decides where the public form page is read (the plain page answer, or a browser with the read-only driver of T-990 where the form needs scripts), from which network, and what one reading costs. **Rules:** a form is read only for a job that a person starts an application for, never for every posting in the crawl. One reading serves everyone who applies to that posting, within a time the design sets. It keeps robots.txt and the host's request budget, opens only the two systems' own exact hosts, and uses the parser that the extension and the runner use. Where it reads a live page, it reuses the runner's reader of T-1011 part 3 (`liveQuestions`) and does not add a second one. It types nothing, uploads nothing, clicks nothing and sends nothing, and it carries no person's data. A page with a visible or unclassified check, or a sign-in, is not read, and the job stays Manual with that reason. What is stored is labels, kinds and choices, never a value from the page. **Security's conditions (2027-01-02):** the reader says who it is, as our crawler does, and never disguises the browser or its network; a block, a challenge or a 'too many requests' answer stops the reading and holds that host, and it is never tried again from another network or in another way. Reading runs only where the T-953 register allows it for that system; an operator can turn it off per system, and a missing or unreadable answer means off. The address is built from our own stored posting, never taken from a person or a page, and a redirect off the exact hosts or to a private address is refused. If a browser is needed, it runs apart from the workers with a fresh empty profile, no database access and no keys, and only the parsed form comes back, through a strict schema with limits on size, number of questions and label length; the page, screenshots and labels are never logged. Labels are text from a stranger: a model gets them only as quoted data, and sensitive questions (EEO, disability, veteran, criminal, birth date, IDs) are marked by code first and never reach a model. The design sets how many readings one person can cause in a day. **The form is checked again:** the runner and the extension read the page afresh when they fill it, as today, and a question that is new or changed stops the send and goes to the person. Only the first step of a form can be seen without clicking, so a form that has a next step is stored as not complete, and is never sent without the person. **Last part, one system at a time:** `FILL_READY_SYSTEMS` gains Lever, then Ashby, after an operator's live reading (T-990) shows for that system that forms are read whole, with the share the design names. The stored lanes of open matches are then placed again, and the sentence on the job card follows. Until then the card's sentence 'I cannot fill in this site' is true and stays. The watched cloud pilot on Lever and on Ashby starts only after this item; Greenhouse does not wait for it.
- **Acceptance criteria:** (1) For a fixture Lever and a fixture Ashby posting with no stored form, starting an application reads and stores the form, and the draft asks exactly the questions on the page (2) The reader cannot type, upload, click or send (test on the driver), and its requests carry nothing about a person (3) Only postings with a started application are read, a second person within the set time causes no second request, and robots.txt and the host's budget are kept (test) (4) A page with a visible or unclassified check, or a sign-in, is not read, and the job is Manual with that reason (5) A question that is new or changed between the reading and the send stops the send and is shown to the person, on all three systems (test) (6) A form with a next step is stored as not complete and is never sent without a press (7) The stored form holds labels, kinds and choices only, also when the page carries values (test) (8) Each system joins the list in its own pull request with the T-990 report named in it, the matcher, the placer and the job card change together, and open matches are placed again (9) With the list unchanged, no stored lane and no sentence changes (10) A block or challenge stops the reading, holds the host and causes no second attempt (test) (11) With the switch off or the terms answer missing, no request is made (test) (12) A redirect off the exact hosts is refused, and an oversized form is not stored (test) (13) A sensitive question is marked by code and is in no model request (test) (14) One person cannot cause more readings in a day than the design's number (test)
- **Tests:** Fixture journeys per system from match to draft | Read-only driver test | Request count and budget test | Changed form test | Placement test before and after the list changes
- **Files likely affected:** `docs/design/T-1024.md`, `packages/ats-adapters/src/lever/*`, `packages/ats-adapters/src/ashby/*`, `packages/ats-core/src/**`, `apps/workers/src/draft/*`, `apps/workers/src/match/*`, `packages/core/src/policy/hiring-systems.ts`, `packages/db/src/fill-session.ts`, `docs/security/register/*`, `docs/runbooks/zero-click-pilot.md`
- **Why this model:** It opens employers' pages from our servers and decides what we may promise and send on two systems; Opus designs, Security reads.

### T-832 — A crawl rehearsal at full size, every night

- **Model:** Opus 5.5 · **Size:** L · **Priority:** CRITICAL · **Lane:** D (Data & discovery)
- **Depends on:** T-821, T-822, T-823, T-824
- **Blocked by decisions:** —
- **Hot files / collision group:** `tools/crawl-sim`
- **Delivers:** Closes F-59. Every crawler test used one posting per board and no detail calls, which is why the cold-start failure went unseen, and the capacity document reports 74 times headroom from arithmetic. Turn the audit's probe into a permanent rehearsal: a fake internet of 10,000 boards with real size, error, latency and change distributions, run on the simulated clock through the real worker code and a real database, from an empty table to 300,000 searchable jobs and then through 7 days of upkeep with additions, removals, outages, pauses and restarts. It prints coverage, freshness, requests per host, rows written and database size, and fails on the targets in doc 19 section 3. A small version runs in the merge gate. Replace the capacity document's table with its output.
- **Acceptance criteria:** (1) The rehearsal turns red on main as it was at the audit commit (proven once, output kept in the PR) (2) The nightly run ends with at least 95% of listed postings stored and searchable (each has its role from T-961 part 1 and its rule-based fields; the job_search read model is not needed), 95% of boards checked inside their cadence and no host over budget (3) The merge-gate version runs in under 3 minutes and covers all connectors with at least 20 postings a board (4) The capacity document is generated from the last recorded run
- **Tests:** The rehearsal itself | Planted fault: detail fetch made serial and all-or-nothing again
- **Files likely affected:** `tools/crawl-sim/**`, `docs/runbooks/capacity.md`, `.github/workflows/nightly-load.yml`
- **Why this model:** The exit gate of the crawler lane; needs judgement about realistic load.
- **Unblocks:** T-859

### T-833 — Repair the nightly load and flake runs

- **Model:** Sonnet 5.5 · **Size:** S · **Priority:** CRITICAL · **Lane:** P (Platform)
- **Depends on:** —
- **Blocked by decisions:** —
- **Hot files / collision group:** `apps/api/load`
- **Delivers:** Closes F-60 and issue #681. The nightly load job has been red since the trace work: `outboxThroughput` in apps/api/load/harness.ts calls `currentOrigin()` outside any trace and throws, after the route budgets have already passed. Give the harness a system trace. A job that stays red hides the next real regression, so also run the harness at a tiny size in the merge gate to prove that it starts and finishes, and make the nightly issue name the failing step. The nightly-flake run has also been cut off by its 30 minute limit on 12-27, 12-28 and 12-29, inside an integration shard: find out why it grew, then split or bound it. Raising the limit is not the fix on its own.
- **Acceptance criteria:** (1) The nightly load workflow is green on main and issue #681 is closed by it (2) A harness that throws fails the pull request that broke it (3) The nightly-flake run finishes inside its limit three nights in a row and reports its result
- **Tests:** Tiny harness run in CI
- **Files likely affected:** `apps/api/load/harness.ts`, `.github/workflows/nightly-load.yml`, `.github/workflows/nightly-flake.yml`, `.github/workflows/ci.yml`
- **Why this model:** Small, but it restores the only measurement of the API at size.

### T-834 — From an empty database to a full one with one command

- **Model:** Sonnet 5.5 (Opus review) · **Size:** M · **Priority:** HIGH · **Lane:** D (Data & discovery)
- **Depends on:** T-951, T-824, T-828
- **Blocked by decisions:** —
- **Hot files / collision group:** `tools/ops`
- **Delivers:** Closes F-61. Nothing has ever loaded the real employer directory. Write `pnpm ops:bootstrap-jobs`: check the settings, import the directory with its licence notice (CC BY 4.0), confirm the aggregator feeds, start in stages (100 boards, then 1,000, then all), stop by itself when error or budget limits are passed, resume after an interruption, and print progress from the ledger of T-828. It refuses to run against production without an explicit flag. The runbook says what is normal at each stage and what to do when a stage stops. Rehearse it on the full-size simulation; the real run waits for the first deploy.
- **Acceptance criteria:** (1) Against the rehearsal it goes from an empty database to the coverage target in one command, survives a kill at each stage and never seeds twice (2) A bad connector stops the rollout at the 100-board stage (3) The runbook lists each step cole has to do himself
- **Tests:** Bootstrap test on the simulated internet | Kill and resume at each stage
- **Files likely affected:** `tools/ops/**`, `docs/runbooks/job-database.md`, `package.json`
- **Why this model:** Joins tools that exist; Opus reviews the stages because it is first contact with real hosts at volume.
- **Unblocks:** T-874

### T-989 — Job titles load by themselves on a new site

- **Model:** Sonnet 5.5 (Opus review) · **Size:** S · **Priority:** HIGH · **Lane:** D (Data & discovery)
- **Depends on:** —
- **Blocked by decisions:** —
- **Hot files / collision group:** `apps/workers/runtime`
- **Delivers:** Closes F-160. The job title list is written only by `pnpm --filter @autopilot/db seed:titles`, run by hand against the database (packages/db/src/seed/titles/cli.ts). No scheduled job, migration or runbook step runs it, so on a fresh site the title search in the first steps finds nothing and a new person cannot say what work they want. Add a scheduled job `titles.seed_catalog` in the general service that loads the curated list through `importTitleCatalog(pool, [])`, in the same way as `intents.seed_catalog` (apps/workers/src/intents/seed.ts). It does nothing when the list is current. The full O*NET import stays an operator command, and the job must not remove titles that command loaded. Add both to the deploy runbook.
- **Acceptance criteria:** (1) On an empty database one run of the job makes the search for 'staff ml eng' return Staff Machine Learning Engineer first (2) A second run, or two at once, changes no row and leaves imported O*NET titles in place (3) The general service runs the job and the job coverage check knows it (4) The runbook says how to load the full O*NET list and how to tell that the curated list is there
- **Tests:** Integration test on an empty database, run twice and in parallel | General job list tests
- **Files likely affected:** `apps/workers/src/titles/*`, `apps/workers/src/runtime/*`, `apps/workers/src/workflows/job-coverage.ts`, `packages/db/src/seed/titles/*`, `docs/runbooks/deploy.md`
- **Why this model:** Copies a pattern that is already in the repo; Opus reviews because a job writes shared data.

### T-990 — Check our form reader against real forms, without sending anything

- **Model:** Sonnet 5.5 (Opus review) · **Size:** S · **Priority:** HIGH · **Lane:** A (Apply engine)
- **Depends on:** —
- **Blocked by decisions:** —
- **Hot files / collision group:** `tools/form-census`
- **Delivers:** Closes F-161. The form reader has only met saved pages that we wrote. Launch condition CO-6 asks for a read-only check against real public pages, and nothing does it and no item owns it. The first real application would be the first time the reader meets a real form. Extend the T-958 census tool, which can only open and close a page, with a reader mode: for a sample of open Greenhouse, Lever and Ashby postings it reads the form with the same schema code the extension and runner use, compares it with the questions the public posting data lists where the system offers them, and reports per system how many forms were read whole, which required questions were missed and which field kinds were unknown. It keeps the census rules: no typing, uploading, clicking or sending, blocked non-GET requests, the crawl budget, robots.txt and a fresh profile. An operator starts the live run with the flag; no test, runner or schedule may.
- **Acceptance criteria:** (1) The reader mode uses only the read-only driver, and a test proves that it cannot type, upload, click or send (2) On fixtures with a missing required question and an unknown field kind, the report names both (3) The report holds counts, field kinds and question labels, never an answer or a person's data (4) A live run is refused without the operator flag, and the runbook gives the command, the sample size and the result that closes CO-6
- **Tests:** Fixture run per system with a whole form, a missed question and an unknown kind | Refusal without the flag
- **Files likely affected:** `tools/form-census/**`, `docs/runbooks/zero-click-pilot.md`, `docs/security/register/launch_gate.py`
- **Why this model:** Extends a small tool; Opus reviews because the live run opens employers' pages.
- **Unblocks:** T-1024, T-754

### T-991 — Only people cole invites can sign up during the beta

- **Model:** Sonnet 5.5 (Opus review) · **Size:** M · **Priority:** CRITICAL · **Lane:** S (Security)
- **Depends on:** —
- **Blocked by decisions:** —
- **Hot files / collision group:** `apps/api/auth`
- **Delivers:** Closes F-162. docs/design/T-510.md section 8 and the launch gate say that sign-up is invite-only until the gate is green, but nothing reads `PUBLIC_SIGNUP` and the sign-in callback (apps/api/src/routes/auth.ts) creates an account for any verified email. Build section 8: with `PUBLIC_SIGNUP=false` a new account needs an invite code; the setting comes from launch-gate.json at deploy, and a missing or unreadable value means false. A code is single use, expires after 14 days and is stored only as a keyed hash. The code travels in the signed sign-in state, never in a log or an analytics event, and is used up in the same transaction that creates the user. Existing users sign in as before, also when the gate is closed. cole said on 2026-12-30 18:02Z that nobody else may send beta invites, so users get no codes to pass on and no other staff member can make one. cole creates codes on an admin page, one at a time, copies each once and passes it on; the page shows whether each was used and cancels an unused one. Creating and cancelling need the one staff account named in the deploy configuration (the `admin` role alone is not enough; with no name set, nobody can) and a fresh confirmation, and each is an audit event. Someone without a code sees one plain sentence and can go back; nothing about them is kept. Nobody is invited automatically: the product and its agents never invite anyone. The product sends no invitation by email, text or push, asks for no invitee address, and has no waiting list that lets people in by itself.
- **Acceptance criteria:** (1) With the gate closed, a new verified email without a valid code gets no user row, session or device record; an expired, used, cancelled or guessed code answers the same way, and tries are rate limited (2) Two sign-ups racing on one code create one account (3) An existing user signs in on web, extension and phone with the gate closed (4) A database read shows no usable code, and no code appears in a log, trace or audit payload (5) Only the named staff account can create or cancel a code: a user, a support or another admin account, and every account when no name is set, are refused at the API, and each creation and cancelling is audited (6) A deploy whose launch gate is not go starts the API with sign-up closed, and so does a missing setting (7) Nothing but that account's own request creates a code: a test fails if a worker, job, schedule, agent, seed or script in the repository calls the code creator, or if any email, text or push template carries an invite code or link
- **Tests:** Callback tests for each code state and for existing users | Two-connection race on one code | RLS and authorization matrix rows for the new table and routes | Config and infra tests for the setting | Test that lists every caller of the code creator and every message template
- **Files likely affected:** `apps/api/src/auth/*`, `apps/api/src/routes/auth.ts`, `apps/api/src/config.ts`, `apps/admin/src/**`, `apps/web/src/app/**`, `packages/db/src/schema/*`, `packages/db/migrations/*`, `infra/src/constructs/service-env.ts`, `.github/workflows/deploy.yml`, `docs/plan/mobile/tools/parity.py`
- **Why this model:** The design is settled in T-510 section 8; Opus reviews because it guards account creation.
- **Unblocks:** T-993, T-744

### T-992 — Find civilian job titles from a military job

- **Model:** Sonnet 5.5 (Opus review) · **Size:** S · **Priority:** MEDIUM · **Lane:** U (User-facing UI)
- **Depends on:** T-201
- **Blocked by decisions:** —
- **Hot files / collision group:** `apps/web/profiles`
- **Delivers:** Closes F-163. Someone leaving the military knows their service job, not the civilian title to search for. Next to title search, a small separate box: type a service job or its code, see matching civilian titles from our catalogue, pick the ones that fit. Someone with two service jobs searches twice, and what they ticked for the first stays ticked. A code is found with or without its prefix, spaces and dashes. The data is the military crosswalk published by the O*NET Resource Center (Department of Labor); check and record that file's own licence first, and show its attribution like T-201 does. Name the Space Force only if the file covers it. Security's rules (2026-12-30), because a service job reveals veteran status, which is S3: the map is a static file that loads for everyone who opens title search, whether or not they open this box, because a request made only by people who use it would itself be a logged veteran signal; it is searched in the browser, so the text never leaves the device; no trace attribute, log, cache or analytics event holds it; only the picked civilian titles are saved, exactly like titles picked elsewhere, with no mark of where they came from; it is never in a chat box; it never prefills or suggests the veteran self-ID answer and changes no score. Phone: the same box in the phone's title search, reading a bundled copy. Screens: page 9 of the mock-ups (https://claude.ai/artifact/22Wpg4rpBWYPvtwdoKkFYZ).
- **Acceptance criteria:** (1) '11B' and 'infantryman' both return catalogue titles, and an unknown code says so and offers normal search (2) Titles ticked for one service job stay ticked while a second is searched, and a code typed with its prefix, spaces or dashes finds the same titles (test) (3) Opening the box, typing and picking send no request that a person who never opened it would not also send, apart from saving the picked titles, and none holds the typed text, the code or a source marker (browser test compares all requests) (4) A saved title picked here is byte for byte the same as one picked in normal search (5) The map file loads for everyone who opens title search, after the page is usable, and stays inside the page budget (6) Attribution and licence are shown and recorded
- **Tests:** Import test on the crosswalk file | Browser test that inspects requests | Budget check
- **Files likely affected:** `packages/db/src/seed/titles/*`, `apps/web/src/app/(app)/profiles/**`, `apps/mobile/src/**`, `docs/plan/mobile/tools/parity.py`
- **Why this model:** A lookup over public data; Opus reviews the privacy rules.

### T-993 — Employers buy seats for people they lay off

- **Model:** Opus 5.5 design → Sonnet 5.5 impl (Opus review) · **Size:** L · **Priority:** LOW · **Lane:** P (Platform)
- **Depends on:** T-508, T-991
- **Blocked by decisions:** —
- **Hot files / collision group:** `apps/api/billing`
- **Delivers:** Closes F-164. cole approved this on 2026-12-30 for after the beta. An employer buys a pack of seats with a card, with no sales call, and gets one code per seat to hand out; it never gives us a name. A person enters the code in their own account and has the full paid plan for three months, which ends by itself. Today a paid plan can come only from the person's own Stripe subscription (packages/core/src/billing/entitlements.ts), so a grant from a code is a second, separate source of the same plan. Employers never learn whether anyone used a seat: no number, no date and no hint, on any page, email, export or refund (cole, 2026-12-30 16:56Z). Before entering a code the person reads that promise in one plain line. Screens: page 8 of the mock-ups (https://claude.ai/artifact/22Wpg4rpBWYPvtwdoKkFYZ). The design must also decide how an employer that tries a code it handed out learns nothing about whether it was used, what a spare code is, and who the buyer is to us (an employer account of T-965 or only a card payment). The employer cannot cancel a seat in use. Codes reuse the keyed-hash, single-use pattern of T-991. The price is a config value that cole sets before this opens; cole decides prices after the beta, so nothing is sold until then (flag off). Opus designs the grant, the purchase, refunds and the no-number rule (docs/design/T-993.md); Sonnet builds. While sign-up is invite-only, a seat code does not replace cole's invite code (T-991).
- **Acceptance criteria:** (1) A seat gives the paid plan for three months and then the free plan, whatever subscription the person also has, and neither shortens the other (2) No employer route, page, export, email or log returns who used a seat, when, or how many are used (planted-value test); asking for a refund or trying a code again tells the employer nothing either (3) Two people racing on one code give one seat, and a replayed Stripe webhook creates no second pack (4) The purchase uses the hosted Stripe page, and a whole pack can be refunded while its codes are unopened; after that no refund, and no refusal of one, depends on whether seats are used (5) With the flag off, no page sells a seat (6) A work address of the employer who bought the seats is refused as the account's address, also when it arrives through 'Continue with Google' (test)
- **Tests:** Stripe test-mode integration tests | Two-connection race | Authorization matrix and leak test | Browser journey for buyer and user
- **Files likely affected:** `docs/design/T-993.md`, `packages/core/src/billing/*`, `packages/db/migrations/*`, `apps/api/src/billing/*`, `apps/web/src/app/**`
- **Why this model:** Money, entitlements and a privacy promise; Opus designs, Sonnet builds on T-508 and T-991.

### T-998 — Ask once if we should never apply to the current employer

- **Model:** Sonnet 5.5 (Opus review) · **Size:** M · **Priority:** HIGH · **Lane:** A (Apply engine)
- **Depends on:** —
- **Blocked by decisions:** —
- **Hot files / collision group:** `packages/core/policy`
- **Delivers:** Closes F-169. For someone looking quietly, one application to their own employer is the costliest mistake, and nothing asks about it. Before the first automatic send, ask one question with the employer read from the confirmed facts: 'Should Sample company K never hear from you?' Answers: never apply there; apply there as usual; I have left; it is another company (typed); I have no employer now. When no employer is found, the question is still asked, open: 'Who do you work for now?' cole, 2026-12-30 17:00Z: before any application is sent automatically we need to know who the current employer is and whether to exclude it. So the rule lives in the one place that every automatic send passes, the send gate, and holds from any way in: landing page chat, normal sign-up, portfolio page, layoff seat code, window sheet, phone and extension. A missing answer refuses the send with its own reason and asks the question; it is never read as 'no'. The question sits in the send approval and blocks it until answered; a way in that asks earlier (T-993) stores the same answer and is not asked twice. The answer has its own user-owned table, with an RLS policy in the same migration and a data register row for the typed name (Security picks the class): one row per employer named, with the answer (never, as usual, left), the normalized name and the company id once known, and one stored state for 'no employer now'; no row means not asked yet. It is a list, because someone with two jobs names both and the gate checks each one; T-993 reads the same rows. The block list of T-975 (`candidate_visibility_blocks`, in part 1, #820: start when that is on main) needs a known company, so it gets its entry only once the company is known, duplicate company records included. The send gate already has a rule for that list (`company_blocked`; `loadSendFacts` still returns false for it). Today an excluded company is matched by id only (packages/core/src/preferences/company.ts), so when a company is added its name is matched against the stored names; an uncertain match holds the application and asks. 'Never' refuses automatic sends only: when the person approves an application to that employer by hand, a warning names the employer and they confirm that one application, which changes no stored answer. Ask again only when the confirmed current job changes; Settings can change it. Allowing an employer that was left out, or replacing it with another, asks the person to confirm it is them (the step-up that raising a limit uses). Screens: pages 1, 2, 7 and 8 of the mock-ups (https://claude.ai/artifact/22Wpg4rpBWYPvtwdoKkFYZ), notes in the project folder design/p2-control-room. No send route opens to everyone before this is on main.
- **Acceptance criteria:** (1) No application is sent automatically until the person has said who their current employer is, or that they have none, and whether to exclude it; the send gate refuses it with its own reason (test on every route that sends automatically: extension, runner, in-app) (2) One test per way in shows that automatic sending cannot be turned on without the answer: landing page chat, normal sign-up, portfolio page, layoff seat code, window sheet, phone, extension; a way in not built yet adds its test when it is (3) An employer unknown today is blocked when it is crawled later, and an uncertain match holds and asks (4) Someone who has left the job, has two current jobs or has none each gets the right question; an unanswered question never counts as a no, also for approvals given before this item (5) With two employers named, neither gets an automatic application; allowing or replacing an excluded employer is refused without a fresh step-up (6) No log, event or model call made for this holds the employer's name (7) Web and phone ask it, with a parity row (8) An employer with no company record, 'I have left' and 'I have no employer now' are each stored and read back, another user cannot read them (RLS test), and they leave with the account (9) Approving by hand an application to an excluded employer shows the warning with its name and sends only after that confirmation; the automatic send stays refused
- **Tests:** Send gate tests | Integration test for a company added later | Browser journey for the three kinds of people
- **Files likely affected:** `packages/core/src/policy/*`, `packages/core/src/preferences/company.ts`, `packages/db/src/send-facts.ts`, `packages/db/src/schema/*`, `packages/db/migrations/*`, `docs/security/register/*`, `apps/api/src/**`, `apps/web/src/app/**`, `apps/mobile/src/**`, `docs/plan/mobile/tools/parity.py`
- **Why this model:** The rules are settled here; Opus reviews because it guards the send gate and adds a user table.
- **Unblocks:** T-740, T-748, T-749

### T-740 — Ask someone you know before we apply

- **Model:** Sonnet 5.5 (Opus review) · **Size:** L · **Priority:** HIGH · **Lane:** A (Apply engine)
- **Depends on:** T-998
- **Blocked by decisions:** —
- **Hot files / collision group:** `packages/core/queue`
- **Delivers:** Closes F-170. Recommended people reach interviews far more often, and at some companies applying first cancels the recommendation, so applying within minutes can cost a person their best chance. The person types companies where they know someone (a first name if they like, and how they know them). A job there that fits is held before the send queue, one hold per company, with 'Ask before you apply?' and a short message made from fixed sentences that they send themselves. After three days, or sooner when the posting may close, we ask again; nothing goes out by itself unless they chose 'apply for me'. If the other person helps: use the company's own link and the person submits, or stop and watch the inbox, or put the name in the form's question. Many holds show as one line with 'Apply to all of these now', about one question a day, and one email when the time runs out that names no person or company. Someone who approves each application sees a line on the job in place of a hold, and the current employer (T-998) has nothing to hold. This item writes to nobody (T-750 adds that for people who turn it on) and imports nothing from LinkedIn. Names belong to people who agreed to nothing and follow the data class Security picks for the typed employer of T-998: no model, log or event holds them, and they leave with the account. The bonus for knowing someone exists in core/scoring/strength.ts but core/queue/rank.ts always passes false; feed it from this list. Screens: page 10 of the mock-ups (https://claude.ai/artifact/22Wpg4rpBWYPvtwdoKkFYZ), notes in design/p10-ask-first. Built before automatic sending opens to users.
- **Acceptance criteria:** (1) A held job is refused by the send gate until the person chooses, takes none of the day's places, and is never sent by itself unless they chose that (tests) (2) With 25 companies on the list, held jobs show in one line that can be released at once (3) A posting that closes while held is shown as closed, and the time limit sends exactly one email without a name (4) No model call, log or event holds a typed name (planted-value test), and deleting the account removes the list (5) Web and phone, with parity rows, WCAG 2.2 AA
- **Tests:** Send gate and queue tests | Planted-value leak test | Browser journeys with automatic sending on and off | Deletion test
- **Files likely affected:** `packages/core/src/queue/*`, `packages/core/src/policy/*`, `packages/db/migrations/*`, `apps/api/src/**`, `apps/web/src/app/**`, `apps/mobile/src/**`, `docs/plan/mobile/tools/parity.py`
- **Why this model:** Fixed screens over the existing queue and gate; Opus reviews the hold and the privacy of names.
- **Unblocks:** T-749

### T-741 — Start without a resume, from one thing you have done

- **Model:** Sonnet 5.5 (Opus review) · **Size:** M · **Priority:** HIGH · **Lane:** U (User-facing UI)
- **Depends on:** T-844
- **Blocked by decisions:** —
- **Hot files / collision group:** `apps/web/experience`
- **Delivers:** Closes F-171. Someone without a resume cannot get started. Behind 'I don't have one', the person makes an account first, then describes one class project, job or volunteering in their own words, confirms the facts we read from it, and gets a first resume built only from those. T-844 makes such facts count and keeps their true label. Nothing is filled in for them: a missing date, title or result stays open and is asked for. More can be added later. The description is typed only after sign-up, under the normal consent and facts flow, because a visitor without an account may store only fixed values (T-863); before sign-up the choice only opens sign-up and stores nothing. Screens: page 1 of the mock-ups (https://claude.ai/artifact/22Wpg4rpBWYPvtwdoKkFYZ), 'Phone: first screen' (drawn before sign-up; the order here wins), and notes in design/p1-first-run.
- **Acceptance criteria:** (1) From one described class project to a downloadable resume in one browser test at phone width, by keyboard too (2) Every line of the resume carries the id of a confirmed fact and passes the provenance validator, and a project is never called a job (3) A thin answer gets one question for more, never an invented detail (eval with planted gaps) (4) Nothing the person describes is stored or sent to a model before the account and the AI consent exist, and deleting the draft in the account leaves no text of it behind
- **Tests:** Browser journey | Provenance suite | Eval on short answers
- **Files likely affected:** `apps/web/src/app/**`, `apps/api/src/**`, `packages/llm-gateway/src/routes/*`, `packages/evals/**`, `docs/plan/mobile/tools/parity.py`
- **Why this model:** Fixed screens over the facts and resume code that T-844 widens.

### T-742 — A work-search record for people on unemployment benefits

- **Model:** Sonnet 5.5 (Opus review) · **Size:** M · **Priority:** LOW · **Lane:** U (User-facing UI)
- **Depends on:** T-847
- **Blocked by decisions:** —
- **Hot files / collision group:** `apps/web/insights`
- **Delivers:** Closes F-172. cole chose this for after the launch: do not start before 2027-03-24. People on benefits must show each week what they did to find work, and we already hold the applications. One page for a chosen week lists each application that was sent and confirmed, with date, company, website, method and result, and says for each whether the person approved it or it went out under the standing approval. The person ticks what goes on it, adds what they did elsewhere, and saves a PDF or a spreadsheet. Washington, North Carolina and Texas show what the state asks, with a link to its own page and the date we checked; Texas also asks for address, phone and contact, shown as empty fields and never guessed; other states get the general version. Check each rule again before building, and what became of the proposed federal rule (Federal Register 2026-22903). It never says 'enough' or 'you qualify', is never sent by us, and we never sign in to a state site. Being on benefits is private: no event says that someone opened this page. Screens: page 11 of the mock-ups (https://claude.ai/artifact/22Wpg4rpBWYPvtwdoKkFYZ), notes in design/p11-search-record.
- **Acceptance criteria:** (1) An application whose sending is not confirmed never appears by itself (2) If the list cannot be loaded completely, nothing can be saved and the page says why (3) The file matches the screen, marks lines written by the person, and prints an empty field as 'not filled in' (4) No log or event shows who opened the page or which state they chose (5) Each state's text has a source link and a checked date, and a test fails when that date is over 180 days old
- **Tests:** Integration tests on send states | File snapshot tests | Leak test on events
- **Files likely affected:** `apps/web/src/app/**`, `apps/api/src/**`, `packages/app-client/src/**`, `docs/plan/mobile/tools/parity.py`
- **Why this model:** A report over data we hold.

### T-743 — Phone: email me the link to finish on a computer

- **Model:** Sonnet 5.5 (Opus review) · **Size:** S · **Priority:** MEDIUM · **Lane:** A (Apply engine)
- **Depends on:** T-732
- **Blocked by decisions:** —
- **Hot files / collision group:** `apps/web/applications`
- **Delivers:** Closes F-173. Filling a form needs a computer browser. On a phone, a job that needs one shows the sheet of answers to copy (T-732), but nothing brings the person back to it later. Beside that sheet, 'Email me the link' sends one email to the account's own confirmed address, with a link to this application in the web app. The link opens only after sign-in and carries no answers, no resume and no token. Screens: page 1 of the mock-ups (https://claude.ai/artifact/22Wpg4rpBWYPvtwdoKkFYZ), 'Phone: sending it', and notes in design/p1-first-run.
- **Acceptance criteria:** (1) One press sends one email, a second press within the hour says it was already sent, and the address cannot be changed here (2) The email holds no answer, no S3 field and no sign-in token, and the link asks another account to sign in and then shows nothing (test) (3) A failed send is shown and the sheet stays usable (4) The application's state does not change
- **Tests:** API integration test | Email snapshot and leak test | Web e2e at phone width
- **Files likely affected:** `apps/api/src/applications/*`, `apps/web/src/app/(app)/applications/*`, `apps/mobile/src/**`, `docs/plan/mobile/tools/parity.py`
- **Why this model:** A small addition to the T-732 handoff.

### T-745 — One approval for the resume, the letter and the answers

- **Model:** Sonnet 5.5 (Opus review) · **Size:** S · **Priority:** HIGH · **Lane:** U (User-facing UI)
- **Depends on:** T-708
- **Blocked by decisions:** —
- **Hot files / collision group:** `apps/web/applications`
- **Delivers:** Closes F-175. Today the first cover letter of a profile has its own Approve button, and `approve` refuses with `cover_template_pending` until it is pressed (apps/api/src/applications/review-actions.ts), so one application takes two approvals. Make it one page that shows everything that will be sent, with one button. Pressing it approves the letter's template and the application in one transaction, and both must be the versions the person saw. Because that template is reused for later applications of the same profile, the page says so in one line beside the letter. Editing any part afterwards asks for the approval again, as T-708 does now. Leaving the page with an edit that is not saved warns first, on web and phone. The one-time approval for automatic sending (T-955) stays a separate decision. Screens: pages 1 and 2 of the mock-ups (https://claude.ai/artifact/22Wpg4rpBWYPvtwdoKkFYZ), notes in design/p1-first-run and design/p2-control-room.
- **Acceptance criteria:** (1) A first application with a letter is approved with one press on web and phone, and both approvals are stored and audited (2) If the letter, the resume or an answer changed after the page was loaded, nothing is approved and the page shows what changed (3) An edit to any part after approval asks again before anything is sent (4) The press never turns on automatic sending or widens the T-955 approval (test) (5) A failure in the middle leaves neither approved (integration test)
- **Tests:** API integration tests on versions and rollback | Web and phone journeys | Regression test for a profile whose template is already approved
- **Files likely affected:** `apps/api/src/applications/review-actions.ts`, `apps/web/src/app/(app)/applications/**`, `packages/app-client/src/**`, `apps/mobile/src/review/*`
- **Why this model:** Joins two existing approvals; Opus reviews because approval guards sending.
- **Unblocks:** T-1019

### T-746 — A blog on the portfolio page that keeps going

- **Model:** Opus 5.5 design → Sonnet 5.5 impl (Opus review) · **Size:** L · **Priority:** MEDIUM · **Lane:** U (User-facing UI)
- **Depends on:** T-995, T-606
- **Blocked by decisions:** —
- **Hot files / collision group:** `apps/web/portfolio`
- **Delivers:** Closes F-176. cole approved this on 2026-12-30: posts go online by themselves, a day after the person is told, unless they stop it. The person picks topics from their public facts and how often (weekly, every two weeks, monthly), or chooses that every post waits for a yes. The content agent (T-606) writes the post; today it only makes a draft to copy or export. Every sentence cites a confirmed fact marked public, with the source list beside it. What the person tells us for a post first becomes such a fact: they confirm it and mark it public, and the sentence then cites it. A post about the current job always waits for a yes, and when the current employer is not known (T-998) every post waits. With no new facts, skip the week or ask for one sentence; never repeat or invent. The person can stop, change, publish now, take down and pause, on the web and the phone. No post says that they are looking for a job, and the setup says who can read it. Posts follow the page's own choice of who can find it and its takedown path (T-994); the first post waits for the same staff look as a first page. ADR-0039 allows this for the person's own page only. LinkedIn is not part of this item. Opus writes docs/design/T-746.md (the standing approval, what counts as about the current job, abuse limits). Screens: page 12 of the mock-ups (https://claude.ai/artifact/22Wpg4rpBWYPvtwdoKkFYZ), notes in design/p12-reach.
- **Acceptance criteria:** (1) A post goes online 24 hours after the notice was sent and not before, and one stopped, changed or paused in that time does not go online by itself (clock test) (2) If the notice was not delivered, the post waits (3) A post that uses a fact of the current job never goes online without its own yes, and with no known employer no post does (planted facts) (4) Every sentence carries the ids of confirmed public facts and passes the provenance validator; a sentence without one, or a number or name not in its facts, stops the post (5) With no unused public facts nothing is published, and the person is asked once (6) Making a fact private takes down or holds every post that uses it, and deleting the account removes all posts (7) The kill switch for content and a staff takedown stop publishing at once
- **Tests:** Workflow tests with a simulated clock | Provenance and current-job evals with planted facts | Browser journey for stop, change, yes and take down | Deletion test
- **Files likely affected:** `docs/design/T-746.md`, `packages/agents/src/content/*`, `apps/workers/src/site/*`, `apps/api/src/**`, `packages/db/src/schema/*`, `packages/db/migrations/*`, `docs/security/register/*`, `apps/web/src/app/(app)/portfolio/**`, `apps/mobile/src/**`, `docs/plan/mobile/tools/parity.py`
- **Why this model:** Text about a person that goes online without a press: Opus designs the approval, Sonnet builds.

### T-747 — Post to LinkedIn with one press

- **Model:** Opus 5.5 design → Sonnet 5.5 impl (Opus review) · **Size:** L · **Priority:** MEDIUM · **Lane:** S (Security)
- **Depends on:** T-606
- **Blocked by decisions:** —
- **Hot files / collision group:** `packages/agents/content`
- **Delivers:** Closes F-177. cole approved this on 2026-12-30. A post is written each week from the person's public facts or their latest blog post (T-746, not needed first). The person reads it in a box they can edit and presses once; that press posts that text once, through LinkedIn's official member permission `w_member_social`. LinkedIn's API terms (section 3.1, item 26, read 2026-12-30) forbid using the API to automate posting, so nothing is ever scheduled, queued for later or posted without a press, and ADR-0011 stays. Build the LinkedIn consent, sealed token storage, disconnect and expiry, and enable the `linkedin_share` channel that `packages/agents` refuses today. We ask only for what posting needs and never read the feed, messages or connections, never like, comment, connect or message. A failed post is not tried again by itself and the text is kept; copying the text always works without a connection. The page says who can read a post, and a post never says the person is looking for a job. Re-check the terms and the permission before building and record them in the terms register. Opus writes docs/design/T-747.md (consent, tokens, one press means one post, terms); Sonnet builds. cole creates the LinkedIn developer app, which needs the final product name. Screens: page 12 of the mock-ups (https://claude.ai/artifact/22Wpg4rpBWYPvtwdoKkFYZ), notes in design/p12-reach.
- **Acceptance criteria:** (1) One press makes at most one post, also on a double press, a retry or two open tabs, and the posted text equals the text in the box (2) No worker, schedule or agent can reach the posting call; only a signed-in request that carries the approval of that exact text can (test that lists every caller) (3) The only LinkedIn calls in the code are sign-in consent and create post (egress test) (4) Tokens are sealed, never logged, gone on disconnect and on account deletion, and an expired one asks to connect again without losing the text (5) Tests and staging never call LinkedIn (6) A refused or failed post is shown as not online and is not repeated by itself
- **Tests:** Contract tests against a fake LinkedIn server | Caller and egress tests | Browser journey: connect, edit, post, fail, disconnect
- **Files likely affected:** `docs/design/T-747.md`, `packages/agents/src/*`, `apps/api/src/**`, `packages/db/src/schema/*`, `packages/db/migrations/*`, `docs/security/register/*`, `docs/legal/*`, `apps/web/src/app/(app)/agents/**`, `apps/mobile/src/**`, `docs/plan/mobile/tools/parity.py`
- **Why this model:** A new account connection and a site whose terms are strict; Opus designs, Sonnet builds.

### T-752 — Start without knowing which job to look for

- **Model:** Sonnet 5.5 (Opus review) · **Size:** L · **Priority:** LOW · **Lane:** U (User-facing UI)
- **Depends on:** T-854, T-856, T-961
- **Blocked by decisions:** —
- **Hot files / collision group:** `packages/core/start-titles`
- **Delivers:** cole approved this on 2026-12-30, for after the launch. Every start asks for a job title, which many students and people who change field cannot name. Next to 'job titles' the person can choose 'I don't know yet' and answer six to eight taps from fixed choices: what they studied, what work or activities they have done, people or numbers, office or field, travel, fixed or performance pay. The answer is five to eight titles from our catalogue in plain words, each with why it fits (naming the answers that led to it), what people in it do all day, what is still missing, and how many are open near them now. They pick the ones they like, and the normal profile and search start with those. Fixed, versioned rules over the catalogue and the skills data we already load choose the titles; no model takes part. We never show a percentage or say 'match', because we cannot back one up, and a title without open jobs says so. No question touches age, health, family, origin or any other self-ID topic. It uses 'Where are you now?' from T-854 and the neighbouring titles of T-856, and adds no second place that stores them. Opus reviews the questions and the title table for unfair steering. Screens and draft questions: page 13 of the mock-ups (https://claude.ai/artifact/22Wpg4rpBWYPvtwdoKkFYZ).
- **Acceptance criteria:** (1) From the first tap to a chosen title takes no typing and at most eight questions, on web and phone, with a parity row (2) Every suggested title names the answers that led to it, and the same answers always give the same titles (golden set of 40 made-up people, read by a reviewer) (3) Two people who differ only in name or school get the same titles (test) (4) No percentage or score is shown, the open-job count comes from the job search, and zero is shown as zero (5) The chosen titles are saved like titles picked elsewhere, the answers can be deleted, and no answer is in a log or model call (6) No question or choice is on the self-ID or S3 list (register check)
- **Tests:** Golden set and equal-treatment tests | Browser journey from 'I don't know yet' to a list of jobs | Register check
- **Files likely affected:** `packages/core/src/start-titles/*`, `packages/db/src/seed/titles/*`, `packages/db/src/schema/*`, `packages/db/migrations/*`, `packages/contracts/src/routes/*`, `apps/api/src/profiles/*`, `apps/web/src/app/(app)/onboarding/**`, `apps/mobile/src/profiles/*`, `docs/plan/mobile/tools/parity.py`
- **Why this model:** Fixed rules over data we have; Opus reviews the questions for unfair steering.

### T-753 — Sales jobs: base pay and total pay shown apart

- **Model:** Sonnet 5.5 (Opus review) · **Size:** M · **Priority:** MEDIUM · **Lane:** C (Coach & agents)
- **Depends on:** T-830, T-852, T-962, T-968
- **Blocked by decisions:** —
- **Hot files / collision group:** `packages/core/jobs/comp`
- **Delivers:** cole approved this on 2026-12-30. `packages/core/src/jobs/comp.ts` treats commission and on-target earnings (OTE) as traps and drops the figure, so a sales person sees one number at best and cannot tell base from total. Read them as separate facts by rules, without a model: base range, total at target, commission only, and when stated travel share, territory, outside or inside sales. Each keeps the sentence it came from. The base range stays the pay everything else uses; a total is never shown or sorted as base. The job card shows 'Base' and 'Total at target' side by side, 'not stated' where the posting is silent, and never an estimate. For people with a sales title, search and the profile get three settings: minimum base (the pay floor that exists), minimum total, and hide commission-only jobs. The queue and automatic applying obey the settings saved in the profile. A filter on the Jobs page changes only that page; it shows both side by side and offers one press, with undo, to save the filter for automatic applying too. The profile's pay basis (`compBasis`, base or total) would say the same twice, so for sales titles an existing 'total' floor moves to the minimum total, with its value unchanged. A commission-only job has no base, so any minimum base leaves it out. A job that states only a total below the minimum base is left out too, because its base cannot be higher. Any other missing figure follows the rule the pay floor has today, and the setting says so. Screens: page 3 of the mock-ups (https://claude.ai/artifact/22Wpg4rpBWYPvtwdoKkFYZ), the states that start with 'Sales jobs'. **Jobs that employers write with us (T-968)** have one pay range today, so a total could pass for base pay. cole chose 'Yes, base and total apart' on 2027-01-01. 'Commission comes on top' names the range 'Base pay' and opens the total at target, from and to. The employer can add how many of the team reached it last year. Left empty, the job says 'Total at target: not stated'. This is a part of its own; screens on page 4 of the mock-ups.
- **Acceptance criteria:** (1) On 200 labelled sales postings, base and total are never swapped, and at least 95% of the stated figures are read (2) Commission-only is set only from words that say so, with at least 98% precision on the labelled set; an unclear one is 'not stated' (3) Every shown figure opens the sentence it came from (4) A job below a set minimum, commission-only when hidden or under a minimum base, or with a stated total under the minimum base is not queued or sent automatically (policy tests) (5) A page filter changes automatic applying only after the press that says so, and an existing total floor keeps its value after the move (migration test) (6) Postings that are not for sales give exactly the pay they give today (golden set) (7) Works on web and phone, with parity rows (8) An employer's job with commission shows base and total at target apart, in the same words as a crawled job; a total below the base is refused, and a job without commission keeps its one range (tests)
- **Tests:** Labelled set and golden set | Lane policy tests | Browser journey: hide commission-only
- **Files likely affected:** `packages/contracts/src/employer-jobs.ts`, `apps/employer/src/**`, `packages/core/src/jobs/*`, `packages/core/src/policy/*`, `packages/db/src/job-search.ts`, `packages/db/src/schema/*`, `packages/db/migrations/*`, `packages/contracts/src/routes/*`, `apps/web/src/app/(app)/jobs/**`, `apps/web/src/app/(app)/profiles/**`, `apps/mobile/src/jobs/*`, `docs/plan/mobile/tools/parity.py`
- **Why this model:** Rules over text we already read; review because a wrong figure steers automatic applying.
- **Unblocks:** T-758

### T-754 — Fill forms the person sends, first SmartRecruiters and Workable

- **Model:** Opus 5.5 · **Size:** XL · **Priority:** HIGH · **Lane:** A (Apply engine)
- **Depends on:** T-408, T-953, T-990
- **Blocked by decisions:** D-34
- **Hot files / collision group:** `apps/extension`
- **Delivers:** cole approved this on 2026-12-30 ('All six, in order'). The extension fills Greenhouse, Lever and Ashby forms and nothing else, so a job on any other system is typed by hand. This item adds a second kind of filling, 'we fill, you send', and its first two systems. ADR-0040 holds the binding limits; the design `docs/design/T-754.md` (Opus) covers all six systems and comes first. It re-rates TM-EXT-01, 02, 05 and 06. **Filling:** the person opens the form, presses 'Fill this step', reads it and presses the site's own Next and Submit. One press fills one visible step. Today the shared filler may press a form's own next-step button (`apps/extension/src/content/run.ts`); on these systems it must be unable to. The first time on each site it says that the site may save answers with the employer before Submit. A send counts as confirmed only from the site's final confirmation, never from Next or Save; when we miss it and the person says they sent it, the mark is 'sent, you told me', which blocks a second application and is not counted as confirmed. **Accounts:** the person makes any account and signs in alone; on a sign-up, sign-in, password or code page nothing is read or filled. **Permission:** each system is an optional permission, asked when the person first opens a form there, and removing it stops filling at once. **Switches:** one per system, off until its terms entry allows filling; a switch that cannot be read counts as off. The register (T-953) gets a separate verdict for 'fill, person sends', because its verdicts today are about sending. These systems never resolve to automatic or one-tap sending. **Order:** core and permission first, then SmartRecruiters, then Workable, one pull request each. Before each adapter, an operator looks at public forms signed out with nothing typed, using the T-990 reader. SmartRecruiters was seen to use a bot check on application pages and Workable to tag applications it thinks were made with AI. Filling is never disguised: if our own vendor test account shows that filled forms are blocked or tagged, that system stays off and the result goes to cole. Evidence per system: https://claude.ai/artifact/Fn48hGBnWA9MLgWF7xFFEC. Screens: page 14 of the mock-ups (https://claude.ai/artifact/22Wpg4rpBWYPvtwdoKkFYZ), 'We fill, you send'. The design adds the hiring systems `paylocity` and `oracle_recruiting`, keeps its fill switches apart from `send_routes`, and counts per system how many questions were left for the person, as a number only. An application marked 'sent, you told me' counts toward the daily limit as the person's own (T-1010).
- **Acceptance criteria:** (1) No code in the bundle can press, focus or dispatch Next, Save or Submit on these systems, and the bundle test fails on a planted one (2) One press fills only the visible step; the next step stays empty until a new press (3) A sensitive question (race, gender, disability, veteran status, criminal record, birth date) is never filled and is listed as the person's to answer, as cole chose on 2027-01-01; an ID number, signature or certification is never filled either (planted fields) (4) The code checks only whether a field is empty: a value already in the page is never read, overwritten or uploaded; a form layout taken from a page holds labels and types only (5) A look-alike tenant, a custom domain, a tenant other than the job the person opened, a visible check or a sign-in page gets nothing filled (6) Without the permission, with the switch off or unreadable, or without a terms entry that allows filling, nothing is filled and the copy sheet is offered (7) An application is confirmed only after the site's final confirmation, and one the person reports as sent blocks a second one (8) Both systems fill whole saved fixtures, and no test opens an employer's page
- **Tests:** Bundle and manifest tests with planted violations | Extension e2e on saved forms per system, with several steps | Lane policy truth table: never automatic or one-tap | Permission given, refused and removed
- **Files likely affected:** `docs/design/T-754.md`, `apps/extension/src/**`, `packages/ats-core/src/**`, `packages/ats-adapters/src/smartrecruiters/*`, `packages/ats-adapters/src/workable/*`, `packages/contracts/src/submission-terms.ts`, `packages/core/src/policy/*`, `docs/security/threat-model.md`, `tools/boundaries/*`
- **Why this model:** It types personal data into pages we do not control, and every later system rests on it.
- **Unblocks:** T-755, T-756, T-757

### T-755 — Fill Paylocity forms, the person sends

- **Model:** Sonnet 5.5 (Opus review) · **Size:** M · **Priority:** MEDIUM · **Lane:** A (Apply engine)
- **Depends on:** T-754
- **Blocked by decisions:** D-34
- **Hot files / collision group:** `packages/ats-adapters`
- **Delivers:** cole approved this on 2026-12-30. Paylocity is common in accounting, construction and industrial sales in our sample (https://claude.ai/artifact/Fn48hGBnWA9MLgWF7xFFEC) and is nowhere in the plan. First read its terms and robots.txt for applicants, and look at a few public forms signed out with nothing typed; whether applying needs an account is not known yet. Write both down in the terms register before any adapter code. Then add the system to `HIRING_SYSTEMS` and `TERMS_HOSTS`, the adapter on the T-754 core, and a job reader if the licence note of ADR-0010 allows one. If an account is needed, the account rules of T-754 apply. If the terms bar filling, the item ends with the note and jobs there keep the copy sheet.
- **Acceptance criteria:** (1) The terms note names the URL and the date read, and no adapter code merges before it (2) Every limit of ADR-0040 passes for this system (the shared test suite of T-754) (3) Whole saved forms are filled; an unknown required field is named to the person, not guessed (4) No reader is enabled without its licence note
- **Tests:** Shared filling suite on saved forms | Connector contract tests, if a reader is built | Register and note lint
- **Files likely affected:** `packages/ats-adapters/src/paylocity/*`, `packages/sources/src/ats/*`, `packages/contracts/src/submission-terms.ts`, `packages/core/src/policy/submission-terms.ts`, `apps/extension/src/hosts.ts`, `docs/policies/crawler-policy.md`
- **Why this model:** One more adapter on a reviewed core; Opus reviews the terms note.

### T-756 — Fill Workday forms after the person signs in, the person sends

- **Model:** Opus 5.5 · **Size:** XL · **Priority:** HIGH · **Lane:** A (Apply engine)
- **Depends on:** T-754
- **Blocked by decisions:** D-34
- **Hot files / collision group:** `packages/ats-adapters`
- **Delivers:** cole approved this on 2026-12-30. **Starts only after a lawyer's written yes for Workday**, recorded in the terms register; a no closes this item and changes nothing else. Workday holds the most jobs and is by hand today. Each employer has its own account there and the form has several steps. The person creates the account and signs in alone; we do nothing on a sign-up, sign-in, password or code page, except say what is needed. Once they are inside the form, each step is filled on their press with the T-754 core: contact, work history, education, questions and the résumé they approved. Workday may already have values from an earlier application or its own résumé reader. We never read those out or change them: we fill empty fields, and say which fields we left. Old values are the usual mistake here (competitors' users report an old resume staying attached, and a comma in a job title moving words into the employer field), so on each step the fields we left are listed beside what the approved resume says, and a resume file that is already attached gets its own line: 'A file is already here. Replace it with the one you approved.' The step is not shown as done until the person has marked these as checked. Several jobs and schools mean 'Add another' rows; the design decides whether we may press that button or ask the person to. The design also covers the shared candidate profile with an emailed code that Workday plans for early 2027. Rivals fill these forms today and leave submit to the person (https://claude.ai/artifact/Fn48hGBnWA9MLgWF7xFFEC).
- **Acceptance criteria:** (1) The build does not start, and the switch cannot be turned on, without a register entry that names the lawyer's yes and its date (2) On sign-up, sign-in, password and code pages, nothing is read or filled (planted pages for each) (3) Every step of a saved multi-step form is filled on a press, and a field that already has a value stays as it was and is listed to the person beside the approved value (4) With a file already attached, the step names it as not checked until the person says it is replaced or right (test) (5) Work history and education land in the right rows, in order, and match the approved résumé (6) A tenant other than the job the person opened gets nothing (7) Every limit of ADR-0040 passes for this system
- **Tests:** Shared filling suite on saved steps | Planted account pages | Rows: none, one, several, already filled
- **Files likely affected:** `docs/design/T-756.md`, `packages/ats-adapters/src/workday/*`, `apps/extension/src/**`, `packages/contracts/src/submission-terms.ts`, `packages/core/src/policy/submission-terms.ts`
- **Why this model:** Works inside a person's signed-in account on the most complex form of the six.

### T-757 — Fill Taleo, Oracle Recruiting and iCIMS forms, the person sends

- **Model:** Opus 5.5 design → Sonnet 5.5 impl (Opus review) · **Size:** XL · **Priority:** MEDIUM · **Lane:** A (Apply engine)
- **Depends on:** T-754
- **Blocked by decisions:** D-34
- **Hot files / collision group:** `packages/ats-adapters`
- **Delivers:** cole approved this on 2026-12-30. Two parts, in this order: Taleo with Oracle Recruiting, then iCIMS. **Each part starts only after a lawyer's written yes for that system**, recorded in the terms register; a no drops that part only. The questions are in https://claude.ai/artifact/Fn48hGBnWA9MLgWF7xFFEC: whether Oracle's site terms cover employers' career sites, and whether the iCIMS ban on any automatic means covers filling in the person's own tab. They come after Workday (T-756) in cole's order, but a no for Workday does not hold them. Both use the T-754 core and its account rules. Taleo lets some employers take applications as a guest; where the page offers that, the person is told, and still chooses and presses it. `HIRING_SYSTEMS` has Taleo but not Oracle Recruiting, so it is added with its own hosts and terms entry. The iCIMS form can sit in a frame on the employer's page; it is filled only when that frame is on iCIMS's own domain and the person opened it for this job. Jobs reach these forms from the readers we have or from a link the person opens; T-973 decides on readers.
- **Acceptance criteria:** (1) Neither part can be switched on without its own recorded yes, and one system's no leaves the other working (test) (2) On account pages nothing is read or filled, and the guest choice is never pressed for the person (3) A frame on another domain gets nothing (4) Every limit of ADR-0040 passes for each system
- **Tests:** Shared filling suite per system on saved forms | Frame and guest cases | Register tests per system
- **Files likely affected:** `packages/ats-adapters/src/taleo/*`, `packages/ats-adapters/src/oracle-recruiting/*`, `packages/ats-adapters/src/icims/*`, `packages/contracts/src/submission-terms.ts`, `packages/core/src/policy/submission-terms.ts`, `apps/extension/src/hosts.ts`
- **Why this model:** Older, uneven pages; the T-754 core and its design set the rules, and Opus reviews.

### T-758 — Sales in any field: titles, track record, questions and a page

- **Model:** Sonnet 5.5 (Opus review) · **Size:** L · **Priority:** HIGH · **Lane:** C (Coach & agents)
- **Depends on:** T-753, T-857
- **Blocked by decisions:** D-35
- **Hot files / collision group:** `packages/db/seed/titles`
- **Delivers:** cole approved this on 2026-12-30 as the one industry version before launch ('Yes, sales in any field'). Sales titles today are those of software companies. Four parts, one pull request each. **1. Titles:** outside, inside, field, territory and route sales, manufacturer's and medical representatives, sales managers and the like, mapped into the `sales` family with levels, so search, matching and the landing chat know them; retail cashier and store jobs are not sales here, and insurance and real estate agents, who need a licence, are left out for now. **2. Track record:** an optional part of the profile for sales people: quota and the share reached per period, territory, what they sold and to whom, usual deal size, new business or existing accounts, travel they accept. Each is a normal fact: the person states or confirms it, a résumé may suggest it word for word, marked 'Please check' and 'May you share it?', and a tailored résumé may use only confirmed ones. We never work out or round up a figure. A number may be under an employer's confidentiality, so the form says so and 'percent only' is ticked from the start. A period below target stays out of applications until the person ticks it. **3. Interview questions:** a sales pack for the coach: walk through a deal, a missed quota, a cold call, a territory plan, handling a no. **4. A page** for sales people next to those of T-857, with claims from the claims file; it names only systems we can fill or send on that day. The pay filters are T-753. Before building the titles, count the share of our crawled sales jobs per hiring system and post it in the pull request, so that the page does not promise more than the job supply holds. Screens: page 15 of the mock-ups (https://claude.ai/artifact/22Wpg4rpBWYPvtwdoKkFYZ), 'Sales in any field'.
- **Acceptance criteria:** (1) On 300 labelled titles from postings, at least 95% of sales titles land in the sales family and no cashier, store or licensed agent title does (2) Titles of every other family resolve exactly as before (golden set) (3) A quota or deal figure appears in a résumé only when its fact is confirmed, and is never changed or rounded (provenance test) (4) Someone without a sales title never sees the sales part, and a sales person may skip all of it (5) The sales pack passes the coach's existing checks (6) Every claim on the page is in the claims file and true on the day it ships (7) Profile part works on web and phone, with parity rows
- **Tests:** Labelled titles and golden set | Provenance tests with quota facts | Browser journey: a field sales person from the page to a first list | Claims lint
- **Files likely affected:** `packages/db/src/seed/titles/*`, `packages/intents/src/interview-packs.ts`, `packages/contracts/src/**`, `packages/db/src/schema/*`, `packages/db/migrations/*`, `apps/web/src/app/(app)/profiles/**`, `apps/web/src/app/(public)/**`, `apps/mobile/src/**`, `docs/plan/mobile/tools/parity.py`
- **Why this model:** Content and known patterns; review because figures reach a résumé.

### T-748 — Three people worth a note this week

- **Model:** Sonnet 5.5 (Opus review) · **Size:** M · **Priority:** LOW · **Lane:** C (Coach & agents)
- **Depends on:** T-604, T-998
- **Blocked by decisions:** —
- **Hot files / collision group:** `packages/agents/outreach`
- **Delivers:** Closes F-178 with T-751. cole approved this on 2026-12-30 with the LinkedIn answer: we suggest and write, the person sends. Once a week, up to three people the person does not know yet, each with the reason (a job on their list, a shared topic, an open event) and where we found them. They come only from sources the outreach agent (T-604) already may use, company pages and public GitHub organisations, and from events in our own app; never from LinkedIn, and we never look for private addresses. A short first note built from the person's facts can be edited and copied; the person sends it where they like and presses 'I sent it'. We never contact these people. 'Not this person' is final, opt-outs hold, nobody at the current employer (T-998) is suggested, nobody at all while that employer is unknown, and fewer than three good ones means fewer than three. Uses the run, caps and suppression list that exist. Screens: page 12 of the mock-ups (https://claude.ai/artifact/22Wpg4rpBWYPvtwdoKkFYZ), 'Three people this week'.
- **Acceptance criteria:** (1) No LinkedIn, Indeed or Glassdoor host is fetched, and no message leaves the product (egress test) (2) Every suggestion shows its source and reason, and one without both is not shown (3) A person who opted out, was refused, was suggested before or works at the current employer never appears, and with no answer about the employer nobody does (4) The note uses only confirmed facts and passes the provenance check (5) Works on web and phone, with a parity row
- **Tests:** Egress and suppression tests | Golden notes | Browser journey
- **Files likely affected:** `packages/agents/src/outreach/*`, `apps/workers/src/agents/*`, `apps/api/src/outreach/*`, `apps/web/src/app/(app)/agents/**`, `apps/mobile/src/agents/*`, `docs/plan/mobile/tools/parity.py`
- **Why this model:** A weekly view over the outreach agent that exists.
- **Unblocks:** T-751

### T-749 — Send a person's own message from their Gmail under one approval

- **Model:** Opus 5.5 design → Sonnet 5.5 impl (Opus review) · **Size:** L · **Priority:** HIGH · **Lane:** S (Security)
- **Depends on:** T-604, T-998, T-740
- **Blocked by decisions:** —
- **Hot files / collision group:** `packages/agents`
- **Delivers:** Closes F-179 with T-750. ADR-0039 (cole, 2026-12-30): emails to people the person knows may go out without a press for each. This item builds the sending side in `packages/agents`, which refuses the `gmail_send` channel today. One versioned approval with an end date (three months to start) covers fixed words, a list of people the person typed in, when each is written to, and a weekly limit. Turning it on and any change to it needs a step-up, sends the person an email with a way to stop everything, and holds sending for 24 hours; stopping never needs a step-up. The words are the person's own with only first name, company, job and link filled in; no model text, and links go only to the job. Every message can be stopped for ten minutes, names the sender and ends with a line on how to get no more, without our product's name. Kept from T-607: one message per person in 30 days, also when the first was about the same application, the opt-out list `contact_suppressions`, the kill switch, an audit event for each send. An answer in the thread of our own message ends everything for that person, and an unclear answer counts as a stop; this is disclosed. Sending pauses by itself after returned emails or stop requests. Only for people who connected the inbox, because without reading we cannot see an answer; everybody else sends each message themselves, as today. Google must accept the changed scope text, disclosure, privacy policy and demo video before the first real send, since our CASA text says that nothing is sent, and a lawyer confirms the wording; until both, the channel stays off for everyone, cole's own account included. If Google refuses, messages stay drafts. Opus writes docs/design/T-749.md and re-reviews AB-02, AB-14 and TM-AGT-01; Sonnet builds.
- **Acceptance criteria:** (1) No message goes out without a current approval that covers its exact words, person, address, trigger and limit; a changed or expired one refuses (test for each) (2) A session without step-up can neither turn it on nor change it, but can always stop it, and nothing is sent in the 24 hours after a change (clock test) (3) A message carries only the approved words with the four filled values, and a value or link from a posting cannot add text, a second address or a header (injection set) (4) An address not typed by the person, on the opt-out list, at the current employer (T-998) or written to within 30 days is refused (5) An answer, a stop request or a returned email ends sending to that person before the next message, and an unreadable mailbox pauses everything (6) A crash or retry never sends twice, and an unclear result is not repeated (7) The kill switch stops messages in their ten minutes, tests and staging never send, and no address, name or text is in a log, event or model call (8) The channel cannot be turned on for anyone, cole included, while the record of Google's acceptance or the lawyer's is missing (boot test)
- **Tests:** Fake Gmail contract and crash tests | Step-up and hold tests on a simulated clock | Injection set for the filled values | RLS and authorization matrix rows
- **Files likely affected:** `docs/design/T-749.md`, `docs/adr/*`, `docs/security/register/*`, `docs/security/casa/*`, `packages/agents/src/*`, `apps/workers/src/agents/*`, `apps/api/src/agents/*`, `packages/db/src/schema/*`, `packages/db/migrations/*`
- **Why this model:** Email in a person's name without a press each time; Opus designs, Sonnet builds.
- **Unblocks:** T-750

### T-750 — Tell people you know before or after you apply

- **Model:** Sonnet 5.5 (Opus review) · **Size:** L · **Priority:** HIGH · **Lane:** U (User-facing UI)
- **Depends on:** T-749
- **Blocked by decisions:** —
- **Hot files / collision group:** `apps/web/agents`
- **Delivers:** Closes F-179 with T-749. The setup and the daily view for automatic messages. Setup is three screens: people (typed or pasted, how you know them, and before I apply, after I applied, both or never; with both, the one after applying is left out when that person got one in the last 30 days), words with a preview for each person, limits with the separate yes for sending. Before applying: the message goes out and the application waits for up to three days in the hold of T-740, then is sent or asks, as the person chose; when the 30 days or a limit blocks the message, the application goes out as usual and Today says so. After applying: only once the application is confirmed, never on our own click. For future jobs: 'tell me when something opens', once per person ever, only when nothing at that company fits today. After an answer the application waits for the person, also when they chose 'apply for me', and one email goes out before the posting closes that names nobody. Somebody met once or twice starts as never. One person per company and job. Nobody at the current employer is written to, even if applying there is allowed. The contacts and page 10 words that promise we never send change only for people who turned this on. Someone who refuses reading Gmail gets each message on Today to send by hand. Screens: page 12 of the mock-ups (https://claude.ai/artifact/22Wpg4rpBWYPvtwdoKkFYZ), notes in design/p12-reach.
- **Acceptance criteria:** (1) From setup to a sent message before applying, an answer, and the person's own choice in one browser test with a fake mailbox, by keyboard too (2) The message after applying goes out only for a confirmed application, and never for one with an unclear result (3) An application is never lost to a message: stopped, blocked, returned, disconnected and answered each lead to a state that the person can act on (one test each) (4) A held application is never sent while an answer waits for the person (5) A placeholder that cannot be filled stops setup, and pasted lines that cannot be read stay visible (6) The words 'I never send' do not appear for someone who turned it on, and do for everyone else (7) Web and phone, with parity rows, and axe passes at 320 pixels wide
- **Tests:** Browser journeys for before, after and future jobs | State tests for each way a message can end | axe
- **Files likely affected:** `apps/web/src/app/(app)/agents/**`, `apps/web/src/app/(app)/page.tsx`, `packages/core/src/queue/*`, `apps/api/src/agents/*`, `packages/app-client/src/**`, `apps/mobile/src/agents/*`, `docs/plan/mobile/tools/parity.py`
- **Why this model:** Drawn screens over T-749 and the hold of T-740; Opus reviews when an application waits or goes.
- **Unblocks:** T-751

### T-751 — Write to recruiters and employees we found, switched off until cleared

- **Model:** Opus 5.5 design → Sonnet 5.5 impl (Opus review) · **Size:** L · **Priority:** LOW · **Lane:** S (Security)
- **Depends on:** T-750, T-748
- **Blocked by decisions:** —
- **Hot files / collision group:** `packages/agents/outreach`
- **Delivers:** Closes F-178 with T-748. cole chose 'Yes, and to strangers too' on 2026-12-30; the card said that a lawyer must clear it first. Extends T-749 to people the person does not know, behind its own approval, its own global switch and ADR-0039. Security's limits: US only; the address is published by the company on its own site and domain for that named person, never guessed, bought or taken from a page whose robots.txt or notice excludes such use; one message per found person in 30 days across all our users, for any job, counted on the keyed hash and never shown to another user; a weekly cap per company and at most two a week per user; no follow-up. The person reads the first five, exact words and recipient, before any goes by itself; changed words start the five again; fixed words only, no model text. Any opt-out blocks that person for all users, and an opt-out, a returned email or a Google send error stops this part for the user; the design says if and how it can start again, and until then the screen offers no way back. Each note can be stopped for a day. Building ends with the switch off. It may go on only when all of this is recorded: a lawyer's written answer (is it commercial mail, address harvesting, whose postal address goes in, our liability, proof of US only, notice to the people whose data we hold); Google's written acceptance of exactly this use, described as mail to people who did not ask; cole's yes to the risk that Google restricts our Gmail access and with it the inbox feature for every user; 30 days of T-749 with returned emails and opt-outs under a limit cole sets; AB-02 and AB-14 rated again. Then cole turns it on, for a small group first. Until then T-748 holds: the person sends. Opus writes docs/design/T-751.md; Sonnet builds. Screens: page 12 of the mock-ups (https://claude.ai/artifact/22Wpg4rpBWYPvtwdoKkFYZ).
- **Acceptance criteria:** (1) With the switch off, unreadable, or any of the records missing, no message to a found person can be sent by any path (test on each path) (2) Fifty users who find the same recruiter send that person one message in 30 days together, also when they race, and no user can tell that another wrote (3) An address that is guessed, bought, on another domain or from an excluded page is refused with its reason (4) The first five go only after the person approved each exact text and recipient, and any change of words starts the five again (5) An opt-out blocks the person for all users at once, and a returned email or a send error stops this part for the user (6) Turning this part off leaves messages to people the person knows running, and the general kill switch stops both
- **Tests:** Fail-closed tests for the switch and the records | Race test on the cap across users | Source rules on recorded pages | Browser journey for the first five
- **Files likely affected:** `docs/design/T-751.md`, `docs/security/register/*`, `packages/agents/src/outreach/*`, `packages/agents/src/*`, `apps/workers/src/agents/*`, `apps/api/src/agents/*`, `packages/db/src/schema/*`, `packages/db/migrations/*`, `apps/web/src/app/(app)/agents/**`, `apps/mobile/src/agents/*`, `docs/plan/mobile/tools/parity.py`
- **Why this model:** Mail to people who did not ask, with a legal and a platform risk for every user; Opus designs, Sonnet builds.

### T-994 — Publish and take down portfolio pages safely

- **Model:** Opus 5.5 design → Sonnet 5.5 impl (Opus review) · **Size:** L · **Priority:** HIGH · **Lane:** S (Security)
- **Depends on:** T-605
- **Blocked by decisions:** —
- **Hot files / collision group:** `apps/workers/site`
- **Delivers:** Closes F-165 and what audit 1 called T-605b. The T-605 code renders a page, checks its links and has a takedown path, but nothing publishes: no bucket, no `SitePublisher`, no route, nothing writes `portfolio_sites`, and the link blocklist has no feed (`KNOWN_GAPS` in tools/ci/dead-factories.ts). Build it. Pages live on a separate registrable domain that cole buys, never on the app's. Publishing needs an account with a confirmed email; a first page and any page with an outside link the scanner is unsure about wait for a person. T-860 may not exist by then, so this item brings its own small review page in the operator console, with a staff role, an audit event for each decision and an alarm for a page that waits too long; T-860 takes it over later. Two ways to be found: only people with the link (the default, an unguessable address and noindex) or open to search. Taking a page offline works at once and says how many sent applications carry the link. Account deletion and export cover pages and their pictures. A page stays online whatever the person pays. Opus designs the domain, CDN, abuse limits, takedown and the threat model update (docs/design/T-994.md); Sonnet builds.
- **Acceptance criteria:** (1) A published page and its files are on the separate domain with a CSP that allows no script, and no app cookie is ever sent there (2) A fact not marked public never appears in a published file (planted-value test), and contact details need their own confirmation (3) Unpublish and takedown remove the page from the CDN within 60 seconds, and a taken-down address cannot be published again (4) A first page is not online until a staff member with the role approves it, each decision is audited, and an overdue one raises an alarm (5) An unconfirmed email, a blocked link and the per-account and per-address limits each stop a publish with a plain message (6) Deleting the account removes every page, picture and cached copy, and the hook no longer fails closed (7) The dead-factory gap entry is removed
- **Tests:** Integration tests with a fake CDN | Planted-value leak test | CDK snapshot and policy tests | Deletion test
- **Files likely affected:** `docs/design/T-994.md`, `apps/workers/src/site/*`, `apps/api/src/**`, `packages/db/migrations/*`, `infra/src/**`, `apps/admin/src/routes/*`, `docs/runbooks/site-takedown.md`, `tools/ci/dead-factories.ts`
- **Why this model:** User content on the open web is the main abuse risk of this feature; Opus designs, Sonnet builds.
- **Unblocks:** T-995, T-996

### T-995 — Build my page: from a person's facts to a page online

- **Model:** Sonnet 5.5 (Opus review) · **Size:** L · **Priority:** HIGH · **Lane:** U (User-facing UI)
- **Depends on:** T-994
- **Blocked by decisions:** —
- **Hot files / collision group:** `apps/web/portfolio`
- **Delivers:** Closes F-166. The screens of mock-up piece 7 (https://claude.ai/artifact/22Wpg4rpBWYPvtwdoKkFYZ, notes in the project folder design/p7-portfolio). Start from the facts we hold, a resume, three questions, or LinkedIn text that the person pastes or uploads; nothing is fetched from LinkedIn. Tick what people may see: everything starts private, and phone, email and address sit apart behind their own warning. Choose a design, change the first sentence, see a live preview, pick an address and who can find it, confirm the email, publish. The words come from the person's facts and pass the provenance validator; when someone rewrites a story, a short line made from the old text goes away. Four faults of the mock-up are fixed here, not copied: a link-only page gets a random address (a plain name only with open to search); 'Tick everything' leaves out the current job and asks once whether to show it; changing the address names the sent applications that carry the old one and keeps it leading to the new one; a wrong job title or employer can be corrected, not only the dates. From the same place someone can add a new job: it starts private, asks whether the old one has ended, and visitors keep seeing the page as it was until the person puts it online again. An intro video is only a link to a video hosted elsewhere, optional, never suggested as better, and never read by a model or used in matching. The phone app shows, shares and takes the page offline; building there comes later.
- **Acceptance criteria:** (1) A person with a resume and one with three answers each get from start to a published page in one browser test, by keyboard too (2) Nothing is public until ticked, and the preview equals the published page (3) Each generated sentence carries fact ids; an edited one is the person's own and drops lines made from the old text (4) A link-only address cannot be guessed from the name; 'Tick everything' leaves the current job private until its own yes; after an address change the old link opens the new page while that is online; a job title and employer can be corrected (one test each) (5) A new job added here is private until ticked, and visitors see the page as it was until the person publishes again (test) (6) Every state in the mock-up notes has a screen and a test, including address taken, link that does not open, nothing ticked and offline (7) WCAG 2.2 AA with axe on builder and page, at 320 pixels wide too
- **Tests:** Browser journeys for two personas | Provenance test | axe
- **Files likely affected:** `apps/web/src/app/(app)/portfolio/**`, `apps/api/src/**`, `packages/app-client/src/**`, `apps/mobile/src/**`, `docs/plan/mobile/tools/parity.py`
- **Why this model:** Fixed design over finished APIs.
- **Unblocks:** T-746, T-997

### T-996 — Portfolio pages that look good, with pictures of the work

- **Model:** Sonnet 5.5 (Opus review) · **Size:** L · **Priority:** MEDIUM · **Lane:** U (User-facing UI)
- **Depends on:** T-994
- **Blocked by decisions:** —
- **Hot files / collision group:** `apps/workers/site/themes`
- **Delivers:** Closes F-167. The three themes today are one column of text in three color sets. Replace them with the three designs of mock-up piece 7: Statement (one sentence and results first), Casebook (work first; without a picture the result fills the space) and Long read (calm text), three colors each. All three must look finished with no pictures at all. Pictures of work: uploaded through the existing scan, re-encoded so that hidden data such as location is gone, sized for phones, with a text description asked for and a yes to 'I made this, and I may show it'. Fixed templates only: no user HTML, CSS or script.
- **Acceptance criteria:** (1) Each design passes visual tests with pictures, without pictures, with one fact and with twenty roles, at 320 and 1280 pixels (2) A picture's metadata is gone in the published file, and a file that fails the scan or is not a picture is refused (3) A page without scripts loads in under one second on the budget profile and meets WCAG 2.2 AA in every color (4) A picture cannot be published without the ownership yes, and one without a description asks for it
- **Tests:** Visual snapshots | Metadata and scan tests | axe and budget check
- **Files likely affected:** `apps/workers/src/site/*`, `packages/files/src/*`, `apps/web/src/app/(app)/portfolio/**`
- **Why this model:** Templates and picture handling on known patterns; Opus reviews the upload path.

### T-835 — Design: events for students, schools and employers

- **Model:** Opus 5.5 · **Size:** M · **Priority:** HIGH · **Lane:** C (Coach & agents)
- **Depends on:** —
- **Blocked by decisions:** D-28, D-29
- **Hot files / collision group:** `docs/design/events`
- **Delivers:** Closes F-62. The T-976 design covers one shape: a staff-run video fair of booked one-to-one calls. Research in doc 19 says most student fairs are in person, run by a school, and that people attend to learn and meet, not only to interview. Extend the design, without rewriting its queue, sharing and video rules, to a general event: kind (fair, information session, panel, coffee chats, meet-up), place (online, in person, both), host (Autopilot, a verified school or student organisation, one employer), roles (host, co-host, employer rep, mentor, attendee), who may attend (open, by school email, by invitation) and the life cycle from draft to report. Decide which tables of T-976 become general and what the first build must include so that nothing has to be migrated later. State the student-data line: a school sees attendance totals and only what each student chooses to share, never applications or results.
- **Acceptance criteria:** (1) docs/design/T-835.md names every table, route, role and state, with the authorization matrix for host, school staff, employer rep, mentor, student and staff (2) Each user story E-1 to E-14 in doc 19 points at the section that serves it, or says why not (3) T-976, T-836 to T-843 can each be built from it with no open question
- **Tests:** Design review by the reviewer lane
- **Files likely affected:** `docs/design/T-835.md`, `docs/design/T-976.md`
- **Why this model:** One model for eight items; a wrong shape here is paid for in every one of them.
- **Unblocks:** T-976, T-836, T-837, T-838, T-840

### T-836 — Schools and employers run their own events

- **Model:** Sonnet 5.5 (Opus review) · **Size:** L · **Priority:** HIGH · **Lane:** C (Coach & agents)
- **Depends on:** T-835, T-966
- **Blocked by decisions:** D-29
- **Hot files / collision group:** `apps/employer/events`
- **Delivers:** Closes F-63. A host area in the employer app: a school, student organisation or employer signs up as an organisation of its kind, is verified (school domain plus a named contact, reusing T-966), drafts an event, invites employers or picks from verified ones, sets capacity, times, tables and registration rules, previews what students will see, publishes after a check, and watches registrations. Employers accept an invitation, choose reps and roles to feature, and get a readiness list with a clear next step. When a host moves a published event, the screen shows who will be told before saving (page 5 of the mock-ups, https://claude.ai/artifact/22Wpg4rpBWYPvtwdoKkFYZ). cole, 2026-12-31 ('Keep what fits, rebook the rest first'): booked talks that fit the new hours stay; the others end, and those students are told and can pick a new time a day before everyone else.
- **Acceptance criteria:** (1) A verified school goes from sign-up to a published event with three invited employers in one browser test, with no help from staff except verification (2) An unverified host cannot publish or invite (3) A school's staff cannot read any student's profile, applications or results through any route (planted-value test) (4) Every host action is audited (5) After an event moves, a booked talk inside the new hours is unchanged; one outside them ends, its student is told once and can book a new time 24 hours before others can (clock test)
- **Tests:** Browser journey | Authorization matrix | Leak test
- **Files likely affected:** `apps/employer/src/**`, `apps/api/src/employer/**`, `packages/db/migrations/*`, `packages/contracts/src/*`
- **Why this model:** Built to the Opus design in T-835; Opus reviews the new tenant boundary.
- **Unblocks:** T-839, T-843

### T-837 — Find an event, register, and be there on time

- **Model:** Sonnet 5.5 (Opus review) · **Size:** M · **Priority:** HIGH · **Lane:** U (User-facing UI)
- **Depends on:** T-835
- **Blocked by decisions:** —
- **Hot files / collision group:** `apps/web/events`
- **Delivers:** Closes F-64. Events list and page in the web app and on public pages: who attends, which roles, pay, who it suits, what to bring. Register in under a minute, calendar file and add-to-calendar links, times in the person's own zone, reminders (a week, a day, an hour) by the notification settings they already have. Booking opens in rounds; a full slot has a waitlist; two days before the event unfilled slots open to everyone who meets the employer's hard requirements, and same-day registration works, because a third of students register in the last day. Cancelling is one click and frees the slot at once.
- **Acceptance criteria:** (1) Register, add to calendar, get a reminder and cancel work with a keyboard and at phone width (2) A freed slot is offered to the waitlist in order, with a time limit, and never to two people (3) A person in another time zone sees and receives the right local time across a clock change (4) The last-day opening fills slots in the simulated fair without breaking a booked one
- **Tests:** Browser tests | Waitlist concurrency test | Time zone table test
- **Files likely affected:** `apps/web/src/app/(app)/events/**`, `apps/api/src/events/**`, `packages/core/src/events/*`, `packages/db/migrations/*`
- **Why this model:** Built to the Opus design in T-835; Opus reviews the booking rules under load.
- **Unblocks:** T-838, T-840, T-841, T-842

### T-838 — Walk into the event prepared

- **Model:** Sonnet 5.5 (Opus review) · **Size:** M · **Priority:** HIGH · **Lane:** C (Coach & agents)
- **Depends on:** T-835, T-837, T-846
- **Blocked by decisions:** —
- **Hot files / collision group:** `apps/web/events`
- **Delivers:** Closes F-65. In a 2025 study of one fair, 45% of students prepared little or not at all and the median student met five of 29 employers. For each registered event make a one-page plan: employers ranked by fit with the open role that fits and why, a short brief on each, the 30-second introduction from T-846 adapted to that employer, three questions to ask, a resume check against the featured role, and a route or time plan. A practice round uses the existing voice practice with a recruiter's opening question. A device check (camera, microphone, connection, captions) for online events, with a phone-in fallback explained. Every claim about the person comes from their facts.
- **Acceptance criteria:** (1) A registered person has a plan within a minute, and it is useful with no resume uploaded (it says what to add) (2) Every sentence about the person carries fact ids and passes the provenance check (3) The device check names what is wrong and how to fix it, and can be done days before (4) The plan prints on one page and opens offline on the phone
- **Tests:** Plan builder unit tests | Provenance eval | Browser test with a fake device
- **Files likely affected:** `apps/web/src/app/(app)/events/**`, `packages/core/src/coach/*`, `apps/workers/src/coach/*`
- **Why this model:** Joins built parts of matching, coach and events; Opus reviews because it writes text about a person.
- **Unblocks:** T-842

### T-839 — Group sessions and networking, not only interviews

- **Model:** Sonnet 5.5 (Opus review) · **Size:** L · **Priority:** MEDIUM · **Lane:** C (Coach & agents)
- **Depends on:** T-976, T-836
- **Blocked by decisions:** —
- **Hot files / collision group:** `apps/employer/events`
- **Delivers:** Closes F-66. Add the other reasons people come. Information sessions and panels: one to many, questions in writing with votes, captions, no attendee list shown. Coffee chats: 15-minute conversations with an employee, alum or mentor who offered times, matched by interest, role and school, with prompts and a clear label that it is not an interview. Table talk: small rooms of up to six on a topic with a host. Referrals are asked for only by a person, never by an automatic message. Mentors are verified by work email and can stop at any time; both sides can report and block.
- **Acceptance criteria:** (1) A 200-person session holds its question queue and captions with the fake provider (2) A coffee chat shares nothing but first name and what the person typed until they choose to share more (3) A reported or blocked person cannot be matched again, in any event (4) A mentor's email and employer block list are never shown to an attendee
- **Tests:** Load test with a fake provider | Matching and block tests | Browser tests of both sides
- **Files likely affected:** `apps/web/src/app/(app)/events/**`, `apps/employer/src/**`, `apps/api/src/events/**`, `packages/core/src/events/*`
- **Why this model:** Built to the Opus design in T-835; Opus reviews the safety rules for talks between strangers.

### T-840 — In-person fairs: check in, share and remember

- **Model:** Sonnet 5.5 (Opus review) · **Size:** M · **Priority:** HIGH · **Lane:** C (Coach & agents)
- **Depends on:** T-835, T-837
- **Blocked by decisions:** D-29
- **Hot files / collision group:** `apps/web/events`
- **Delivers:** Closes F-67. 94% of career centres hold fairs in person and 33% online. Give in-person events what paper cannot. The student opens a personal code on their phone; a rep scans it in the browser, and the student sees exactly what will be shared and confirms (or has said yes to this employer in advance). The rep notes the role, a rating and a next step in ten seconds, offline if the hall has no signal, and it syncs later. The student gets a list of everyone they met. Codes are short-lived, single-event and hold no personal data. A paper fallback works for anyone without a phone. Hosts see check-in counts live.
- **Acceptance criteria:** (1) A scan shares nothing until the student has confirmed or pre-approved that employer (2) A photographed or replayed code is useless after its short life and outside the event (3) Ten scans made offline arrive once each after reconnecting (4) Someone without a phone can check in and share by a printed code they were given at the desk
- **Tests:** Browser tests with a fake camera | Replay and expiry tests | Offline queue test
- **Files likely affected:** `apps/web/src/app/(app)/events/**`, `apps/employer/src/**`, `apps/api/src/events/**`
- **Why this model:** Built to the Opus design in T-835; Opus reviews consent by scan and offline sync.
- **Unblocks:** T-842

### T-841 — After the event: follow up, and learn what came of it

- **Model:** Sonnet 5.5 · **Size:** M · **Priority:** HIGH · **Lane:** C (Coach & agents)
- **Depends on:** T-976, T-837
- **Blocked by decisions:** —
- **Hot files / collision group:** `apps/web/events`
- **Delivers:** Closes F-68. The value of a fair is in the week after. The student gets a list of who they met with notes, a drafted thank-you per conversation in their voice (they send it), the employer's stated next step, and the application started for roles they discussed, all visible in Applications. The employer gets its shared contacts in order of its own notes, bulk next steps with a required reply date, and a nudge before anyone is left unanswered. Host and employer reports: registered, attended, conversations, shares, applications, interviews, offers, response time, with small numbers hidden. Both sides answer a two-question survey.
- **Acceptance criteria:** (1) Within an hour of the end each attendee who had a conversation has a follow-up list with drafts that name only what was really discussed or noted (2) An employer that has not answered in 7 days is reminded, and the student sees the honest state (3) Report numbers under 5 are shown as 'fewer than 5' (4) An application that started at an event keeps that source through to its outcome
- **Tests:** Draft provenance eval | Report suppression test | System test from event to application
- **Files likely affected:** `apps/web/src/app/(app)/events/**`, `apps/employer/src/**`, `apps/workers/src/events/*`, `packages/db/migrations/*`
- **Why this model:** Joins events, outreach drafts and tracking.
- **Unblocks:** T-859

### T-842 — Events on the phone

- **Model:** Sonnet 5.5 · **Size:** M · **Priority:** MEDIUM · **Lane:** U (User-facing UI)
- **Depends on:** T-837, T-838, T-840
- **Blocked by decisions:** —
- **Hot files / collision group:** `apps/mobile/events`
- **Delivers:** Closes F-69. The event list, registration, plan, personal code, met list, reminders and the live 'you are next' alert as native screens, with parity rows. Joining a video call opens the browser until the video provider's native kit has been reviewed.
- **Acceptance criteria:** (1) Each web event page has a parity row with a screen and a test (2) The personal code and plan open with no connection (3) The 'you are next' alert arrives with the app closed (fake push in tests)
- **Tests:** jest-expo screens | Maestro flow | Parity gate
- **Files likely affected:** `apps/mobile/src/events/**`, `docs/plan/mobile/parity-status/*`
- **Why this model:** Known patterns; the live alert needs care.

### T-843 — Run the day: absent reps, access needs and help

- **Model:** Sonnet 5.5 (Opus review) · **Size:** M · **Priority:** MEDIUM · **Lane:** C (Coach & agents)
- **Depends on:** T-976, T-836
- **Blocked by decisions:** —
- **Hot files / collision group:** `apps/employer/events`
- **Delivers:** Closes F-70. Common failures on the day are a rep who never opens the room, a student whose call drops, and no slots left. Give hosts a live view of rooms, queues, waits and problems. When a rep is absent for three minutes the queue is told, moved to another rep of that employer or offered a written exchange, and the host is alerted. A student can ask in advance, privately, for an interpreter, extra time, a written chat instead of video, or a quiet slot; the employer sees only the arrangement, never the reason. An interpreter can join as a third person who sees no profile. A help button reaches the host at once, and there is a written plan for a provider outage.
- **Acceptance criteria:** (1) In the simulated fair two absent reps strand nobody: everyone is moved, offered an alternative or told, within four minutes (2) An access request shows the employer the arrangement only, and is stored and deleted under the S3 rules (3) An interpreter joins with no access to the student's data (4) A provider outage moves the event to phone or written chat with every place kept
- **Tests:** Simulation with planted absences and an outage | Leak test for access requests
- **Files likely affected:** `apps/employer/src/**`, `apps/api/src/events/**`, `packages/core/src/events/*`, `docs/runbooks/events.md`
- **Why this model:** Built to the Opus design in T-835; Opus reviews the recovery rules and sensitive requests.

### T-844 — Projects, education and volunteering count as experience

- **Model:** Opus 5.5 · **Size:** M · **Priority:** HIGH · **Lane:** C (Coach & agents)
- **Depends on:** —
- **Blocked by decisions:** —
- **Hot files / collision group:** `packages/db/tailoring`
- **Delivers:** Closes F-71. The resume writer and the interview coach load only facts that belong to a job (`kind = 'role'`). A student whose best evidence is a project, a course, a club or volunteering gets an empty story bank and a thin resume. Include education, volunteer items and projects as evidence, each with its true label: a class project is never written as employment. Order by relevance to the posting. Add prompts in Experience that help someone with no jobs yet find their evidence (projects, coursework, part-time work, clubs, caring duties, only if they want to). Evals for a new graduate and a career changer join the tailoring and coach suites.
- **Acceptance criteria:** (1) A profile with no jobs and two projects gets a resume draft and at least two practice stories, all with fact ids (2) No output calls a project, course or volunteer role a job (eval with planted temptations) (3) Existing outputs for experienced fixtures do not get worse on the current evals
- **Tests:** Integration test for the loader | New evals | Provenance suite
- **Files likely affected:** `packages/db/src/tailoring.ts`, `packages/core/src/coach/*`, `apps/workers/src/coach/prep.ts`, `packages/evals/**`, `apps/web/src/app/(app)/experience/**`
- **Why this model:** Touches the provenance line at the centre of the product's honesty promise.
- **Unblocks:** T-741, T-846, T-850, T-856

### T-845 — Prepare for the interview they will really have

- **Model:** Sonnet 5.5 · **Size:** M · **Priority:** HIGH · **Lane:** C (Coach & agents)
- **Depends on:** —
- **Blocked by decisions:** —
- **Hot files / collision group:** `packages/core/coach`
- **Delivers:** Closes F-72. The coach knows four stages. People now meet recorded one-way video, AI interviewers (63% of US seekers in a 2026 survey had one), online assessments, take-home tasks, coding, system design, case and panel rounds. Add each kind with what to expect, how long, what is judged, a prep plan fitted to the days left, the right questions and a practice mode. Suggest the kind from the invitation email's own structured data, and let the person change it. For AI and one-way interviews explain what to ask the employer (is a person reviewing it, how is it scored, is there an alternative) and how to request an accommodation. Autopilot never answers an assessment or an interview for anyone, and says so.
- **Acceptance criteria:** (1) Every kind has a reviewed pack, a plan for 1, 3 and 7 days, and a practice mode (2) The kind suggested from 40 labelled invitation fixtures is right at least 90% of the time and is always editable (3) No feature produces answers for a live assessment or interview (refusal test)
- **Tests:** Pack lint | Classification fixtures | Plan table test
- **Files likely affected:** `packages/core/src/coach/*`, `packages/intents/interview-packs/*`, `apps/web/src/app/(app)/interviews/**`, `packages/db/migrations/*`
- **Why this model:** Content structure plus a clear line on what the coach will not do.
- **Unblocks:** T-848, T-851

### T-846 — Introduce yourself: the 30-second, 90-second and why-us answers

- **Model:** Sonnet 5.5 (Opus review) · **Size:** M · **Priority:** HIGH · **Lane:** C (Coach & agents)
- **Depends on:** T-844
- **Blocked by decisions:** —
- **Hot files / collision group:** `packages/core/coach`
- **Delivers:** Closes F-73. 'Tell me about yourself' opens most interviews and every fair conversation, and there is no help with it. Build the answer from the person's own facts and the posting: now, before, why this role; in 30 seconds, 90 seconds and for a fair table. Also 'why this company', 'why are you leaving', a gap and a career change, each from what the person tells us and never invented. The person edits it, practises it aloud with the timer and existing rubric, and keeps versions per profile.
- **Acceptance criteria:** (1) Every claim has a fact id or is the person's own words, marked as such (2) Spoken length is within 15% of the target at a normal pace (3) A gap or a dismissal is never explained by a reason the person did not give
- **Tests:** Provenance eval | Length test | Browser test of build, edit and practise
- **Files likely affected:** `packages/core/src/coach/*`, `packages/llm-gateway/src/routes/*`, `apps/web/src/app/(app)/interviews/**`
- **Why this model:** Follows the prep pack pattern; Opus reviews because it writes first-person claims.
- **Unblocks:** T-838

### T-847 — Every interview is linked, on the calendar and in the right time zone

- **Model:** Sonnet 5.5 (Opus review) · **Size:** L · **Priority:** HIGH · **Lane:** C (Coach & agents)
- **Depends on:** —
- **Blocked by decisions:** —
- **Hot files / collision group:** `packages/db/interviews`
- **Delivers:** Closes F-74. An interview found in email is tied to an application only when the matcher is sure; otherwise it stays unlinked and no preparation starts, and there is no way to link it. Let the person pick the application (or name the company) in one step, and start the pack. Store the time zone; show and remind in the person's zone (today a reply deadline ends at midnight UTC, which is mid-afternoon in California). Read time, place, meeting link, format and interviewer names from the invitation's calendar part where present, held as data and never sent to a model beyond what the inbox rules allow. Offer a calendar file, a checklist for the day and changes when the employer reschedules or cancels. cole approved on 2026-12-30: Interviews becomes one list from invitation to offer with one next step on top, in place of the separate preparation (T-601) and practice (T-602) pages. This item builds that list and the page of one interview, which answers when it is in my zone, what kind it is and what to do in the days I have; T-845, T-846, T-848, T-849 and T-850 add their parts to it. Old addresses lead to the new page. Design: mock-up piece 6 (project folder design/p6-interviews).
- **Acceptance criteria:** (1) An unlinked interview shows 'Which application is this?', and linking it starts the pack within a minute (2) A reply-by date ends at the end of that day in the person's zone, across a clock change (3) A rescheduled or cancelled invitation updates the one item and its reminders, never adds a second (4) Interviews, preparation, practice and offers are reached from one list; its top item names one next step for each stage from invitation to offer (table test); the old preparation and practice addresses open the right interview (5) Invitation content follows the retention rules for email data
- **Tests:** Matcher and link integration tests | Time zone table test | Calendar parse fixtures, malformed ones included
- **Files likely affected:** `packages/inbox/src/gmail/*`, `packages/db/src/interview-items.ts`, `packages/core/src/interviews/*`, `apps/web/src/app/(app)/interviews/**`, `apps/mobile/src/interviews/**`
- **Why this model:** Bounded parsing with a table of cases; Opus reviews because the input is untrusted email.
- **Unblocks:** T-742, T-849

### T-848 — A full mock interview

- **Model:** Opus 5.5 design → Sonnet 5.5 impl (Opus review) · **Size:** L · **Priority:** HIGH · **Lane:** C (Coach & agents)
- **Depends on:** T-845
- **Blocked by decisions:** —
- **Hot files / collision group:** `apps/web/practice`
- **Delivers:** Closes F-75. Practice is one question at a time. Add a full session: 15, 30 or 45 minutes for the chosen kind of interview, an interviewer voice or text, follow-up questions that react to the last answer within a fixed budget, no feedback until the end, then a report on structure, evidence, length and pace with two things to work on and a link to practise each. A coding or design round gives a prompt and a rubric for talking through it. It can be paused, done silently in writing, and used with a screen reader. Audio is deleted as in T-602.
- **Acceptance criteria:** (1) A 30-minute session survives a lost connection and resumes at the same question (2) Follow-ups stay on the topic of the answer and never ask about protected characteristics (eval) (3) Feedback cites the person's words and never judges accent, voice or appearance (4) Cost per session is capped and shown in the budget table
- **Tests:** Session state tests | Follow-up and feedback evals | Browser tests, voice and text
- **Files likely affected:** `apps/web/src/app/(app)/interviews/practice/**`, `apps/api/src/practice/**`, `packages/core/src/coach/practice/*`, `packages/llm-gateway/src/routes/*`
- **Why this model:** Opus sets the cost, fairness and recovery rules of a long conversation; Sonnet builds it.
- **Unblocks:** T-859

### T-849 — After the interview: debrief, thank you, next round

- **Model:** Sonnet 5.5 · **Size:** M · **Priority:** MEDIUM · **Lane:** C (Coach & agents)
- **Depends on:** T-847
- **Blocked by decisions:** —
- **Hot files / collision group:** `apps/web/interviews`
- **Delivers:** Closes F-76. An hour after an interview ask three questions: what were you asked, what went well, what would you change. Save the questions to the story bank so the next round prepares for them, draft the thank-you from what the person noted (they send it), record the promised answer date and remind them when it passes. When the outcome arrives, set it beside the debrief. Insights show patterns only with enough interviews to mean something.
- **Acceptance criteria:** (1) The debrief takes under two minutes on a phone and can be skipped for good (2) A question asked in round one appears in the round two pack (3) A passed answer date produces one reminder with a drafted follow-up, not a series
- **Tests:** Browser and phone tests | Reminder test
- **Files likely affected:** `apps/web/src/app/(app)/interviews/**`, `apps/mobile/src/interviews/**`, `packages/core/src/interviews/*`, `packages/db/migrations/*`
- **Why this model:** Extends built screens and drafts.

### T-850 — Compare offers and prepare to negotiate

- **Model:** Sonnet 5.5 · **Size:** M · **Priority:** MEDIUM · **Lane:** C (Coach & agents)
- **Depends on:** T-844
- **Blocked by decisions:** —
- **Hot files / collision group:** `apps/web/offers`
- **Delivers:** Closes F-77. The journey stops at 'offer'. Let people enter an offer (base, bonus, equity, benefits, place, start, answer-by date), compare up to four side by side with the assumptions visible, set them against pay ranges from the postings we hold for that role and place (with the sample size, and nothing when it is small), and practise the conversation from a script built on their real reasons. General information, with a plain note that it is not legal, tax or financial advice. Offer figures are private and never used in anyone else's comparison. With a sales title, commission at target is its own line, marked 'not promised' and counted at the share the person picks; where the offer states none, nothing is counted. Four questions to ask before saying yes stand below. It uses the base and total ranges of T-753, never mixed (page 6 of the mock-ups, https://claude.ai/artifact/22Wpg4rpBWYPvtwdoKkFYZ).
- **Acceptance criteria:** (1) Every range shows its sample size and date, and under 10 postings no range is shown (2) Changing an assumption updates the comparison at once and says what changed (3) The script never claims a competing offer that is not entered (4) Commission never enters a total without the share the person picked, and the view says which offer is ahead at that share
- **Tests:** Calculation tests | Script eval | Retention and export tests
- **Files likely affected:** `apps/web/src/app/(app)/applications/**`, `packages/core/src/offers/*`, `packages/db/migrations/*`
- **Why this model:** Money figures people act on.

### T-851 — Interview questions for beginners, career changers and any field

- **Model:** Sonnet 5.5 · **Size:** M · **Priority:** MEDIUM · **Lane:** C (Coach & agents)
- **Depends on:** T-845
- **Blocked by decisions:** —
- **Hot files / collision group:** `packages/intents/interview-packs`
- **Delivers:** Closes F-78. All 20 question packs assume an experienced person in or near tech. Add level variants (internship, new graduate, first people-manager role) and a career-change variant, general packs for the large groups of occupations outside the 20 families so that nobody gets an empty pack, and a company brief that may read the employer's own public site through the existing fetch rules. Each question is reviewed and labelled with who it fits.
- **Acceptance criteria:** (1) Any title in the catalogue at any level gets at least 8 suitable questions (2) An internship pack has no question that assumes years of employment (3) The company brief cites a source for each statement and says when it found nothing
- **Tests:** Coverage test over the title catalogue | Pack lint | Brief citation test
- **Files likely affected:** `packages/intents/interview-packs/*`, `packages/core/src/coach/questions.ts`, `apps/workers/src/coach/*`
- **Why this model:** Mostly content with a coverage rule.

### T-852 — A job card people can decide from

- **Model:** Sonnet 5.5 · **Size:** M · **Priority:** HIGH · **Lane:** U (User-facing UI)
- **Depends on:** —
- **Blocked by decisions:** —
- **Hot files / collision group:** `apps/web/jobs`
- **Delivers:** Closes F-79. The card in the feed shows a fit number but not the place, the pay, remote or office, the work type or a link to the posting, and the only choices are add, skip or report. Show those facts first (or 'pay not given'), the one-sentence reason it fits and the biggest gap, and the original link. Add save for later, undo for skip, sorting and quick filters (pay, place, remote, age, work type) that keep their state in the address, and paging. The phone's job screen (T-917) uses the same view model.
- **Acceptance criteria:** (1) Place, work style, pay or 'pay not given', work type and age are on every card and read out in that order (2) A skipped job can be brought back for 30 days, and a saved job survives a refresh and shows on the phone (3) Filters work with a keyboard and at phone width, and an empty result says which filter to loosen
- **Tests:** Contract and view tests | Browser test with axe | Parity rows
- **Files likely affected:** `packages/contracts/src/routes/queue.ts`, `packages/app-client/src/jobs/*`, `apps/web/src/app/(app)/jobs/**`, `apps/api/src/queue/*`, `packages/db/migrations/*`
- **Why this model:** The most used screen; small API and data changes.
- **Unblocks:** T-753, T-853, T-855

### T-853 — Onboarding that shows jobs in five minutes

- **Model:** Sonnet 5.5 (Opus review) · **Size:** L · **Priority:** HIGH · **Lane:** U (User-facing UI)
- **Depends on:** T-852
- **Blocked by decisions:** —
- **Hot files / collision group:** `apps/web/onboarding`
- **Delivers:** Closes F-80. Onboarding is a list of 13 steps, and nine that cannot be skipped come before the one that shows jobs; most send the person to another page and then ask them to press 'I have finished this step'. Reorder around value: titles and place, then real matching jobs, then the resume, then only what the next action needs (answers when the first application is prepared, inbox when the first one is sent, extension when the first form is opened). Each step is done in place, saves as it goes and is ticked by the server when it is really done. Say why each question is asked and how long is left. The self-identification rules and consents stay exactly as decided.
- **Acceptance criteria:** (1) A new person sees at least 10 real matching jobs after giving titles and place, before any upload (2) No step is completed by the person's word when the server can check it (3) Median time to first jobs in the scripted walk-through is under 5 minutes, and to first prepared application under 15 (4) Consent, send approval and self-identification keep their current tests unchanged
- **Tests:** Browser journeys for four personas | Step completion integration tests
- **Files likely affected:** `apps/web/src/app/(app)/onboarding/**`, `packages/core/src/onboarding/steps.ts`, `apps/api/src/onboarding/*`
- **Why this model:** Reorders built steps; Opus reviews because legal consent steps are among them.
- **Unblocks:** T-859, T-870

### T-854 — A path for students and new graduates

- **Model:** Sonnet 5.5 (Opus review) · **Size:** M · **Priority:** HIGH · **Lane:** U (User-facing UI)
- **Depends on:** T-830
- **Blocked by decisions:** —
- **Hot files / collision group:** `packages/core/early-career`
- **Delivers:** Closes F-81. Nothing in the product knows that someone is a student. Ask 'Where are you now?' (student, recent graduate, working, between jobs, changing field) and use it: graduation month, internship or first job, season, hours a week, work permission such as campus rules in plain words. Recognise internships, co-ops, graduate programmes and true entry-level jobs from title, text and required years, and flag 'entry level' postings that ask for three years. Default targets, wording, question packs, daily pace and events follow the choice. Everything can be changed, nothing is inferred from age, and date of birth is never asked. The title catalog builds no intern titles today (the ladders in packages/db/src/seed/titles/overlay.ts start at Junior), so a student who searches 'intern' finds nothing: add them.
- **Acceptance criteria:** (1) A student gets internships and entry-level jobs that match their graduation month in the first ten results on the seeded set (2) A posting titled entry level that requires three or more years is labelled (3) The classifier reaches 95% precision on 300 labelled postings (4) Graduation date is classified, kept and exported under the data register
- **Tests:** Labelled classifier eval | Browser journey for a student | Register check
- **Files likely affected:** `packages/core/src/jobs/*`, `apps/web/src/app/(app)/onboarding/**`, `apps/web/src/app/(app)/profiles/**`, `packages/db/migrations/*`
- **Why this model:** Known patterns across several screens; Opus reviews the data-sensitivity line.
- **Unblocks:** T-752, T-859

### T-855 — Honest signals for people who need sponsorship

- **Model:** Sonnet 5.5 · **Size:** M · **Priority:** MEDIUM · **Lane:** U (User-facing UI)
- **Depends on:** T-852
- **Blocked by decisions:** —
- **Hot files / collision group:** `packages/core/sponsorship`
- **Delivers:** Closes F-82. The product records that someone needs sponsorship and warns when a posting refuses it, but most postings say nothing. Add a public, dated signal per employer from the US Department of Labor's published disclosure files: how many certified filings, for which kinds of role, in which year. Match employers conservatively, show it as history and not a promise, and offer it as a filter. Never use it to rank other people and never send it to a model.
- **Acceptance criteria:** (1) Each signal shows its source, year and count, and links to the file (2) A wrong company match can be reported and is hidden until checked (3) Employer matching reaches 98% precision on 200 labelled names; unsure matches show nothing
- **Tests:** Import fixture test | Matching eval | Browser test
- **Files likely affected:** `packages/sources/src/**`, `packages/db/migrations/*`, `apps/web/src/app/(app)/jobs/**`
- **Why this model:** Public data with a real cost of false matches.

### T-856 — Help for career changers and people who need work soon

- **Model:** Sonnet 5.5 · **Size:** M · **Priority:** MEDIUM · **Lane:** U (User-facing UI)
- **Depends on:** T-844
- **Blocked by decisions:** —
- **Hot files / collision group:** `apps/web/profiles`
- **Delivers:** Closes F-83. A career changer's fit score is low everywhere, with no way forward; someone just laid off gets the same slow pace as someone browsing. For a changer: show which of their facts carry over to the target title, the two or three gaps that matter most often in real postings, neighbouring titles that fit better today, and profile wording that is honest about the change. For someone in a hurry: a one-question setup that raises the pace inside existing caps, puts fresh postings and quick-reply employers first, adds contract work, and gives a short weekly plan. Kind, plain wording and no countdowns.
- **Acceptance criteria:** (1) A teacher-to-support fixture gets neighbouring titles, carried-over evidence with fact ids and top gaps counted from real postings (2) The hurry setup never exceeds a cap, a lane rule or the send approval (3) Copy passes the plain-language and no-pressure checklist in doc 07
- **Tests:** Fixture personas | Cap tests | Browser tests
- **Files likely affected:** `packages/core/src/scoring/*`, `apps/web/src/app/(app)/profiles/**`, `apps/web/src/app/(app)/page.tsx`
- **Why this model:** Uses existing scoring with new explanations.
- **Unblocks:** T-752

### T-857 — A front door for each kind of visitor

- **Model:** Sonnet 5.5 · **Size:** M · **Priority:** HIGH · **Lane:** U (User-facing UI)
- **Depends on:** —
- **Blocked by decisions:** —
- **Hot files / collision group:** `apps/web/public`
- **Delivers:** Closes F-84. A signed-out visitor gets a sign-in page and nothing else: no explanation of what Autopilot does, what it will never do, what it costs, or where an employer or school should go. Build public pages for job seekers, students, employers and schools, plus how it works, privacy in plain words, pricing from the billing config, help and contact, and accessibility. An application that failed, or whose sending is unclear, links to help with its reference number filled in, and with no answers, resume or employer name in the link. Beside the price, and on Settings, Billing before the upgrade button, say in plain words when a person is charged, how to cancel, and that their applications and files stay readable and can be exported after cancelling; the billing page button says that it is also where to cancel. Claims match what is live (a page says 'coming' for what is not). Static, fast, no trackers, with the job pages of T-964 linked in. T-867 owns `/` for signed-out visitors; the split is in doc 21 section 9.
- **Acceptance criteria:** (1) From the first page each of the four visitors reaches the right sign-up in two clicks (2) Every factual claim on the pages is listed in a claims file with the feature or test that backs it (lint) (3) Pages meet the web performance budget and WCAG 2.2 AA (4) Nothing third-party loads
- **Tests:** Browser tests with axe | Claims lint | Budget check
- **Files likely affected:** `apps/web/src/app/(public)/**`, `apps/web/src/proxy.ts`, `apps/web/src/app/(app)/settings/billing/page.tsx`, `docs/plan/mobile/tools/parity.py`
- **Why this model:** Copy must stay true to the product; the rest is known patterns.
- **Unblocks:** T-758

### T-858 — An employer's first hour, for a recruiter and for a shop owner

- **Model:** Sonnet 5.5 · **Size:** M · **Priority:** HIGH · **Lane:** U (User-facing UI)
- **Depends on:** T-968, T-969, T-970
- **Blocked by decisions:** —
- **Hot files / collision group:** `apps/employer/home`
- **Delivers:** Closes F-85. The employer app has sign-in, organisations and members, and nothing that says what to do next. Give it a home with one next step (verify, post, invite the team, first applicant waiting), a path for a business with no careers page or hiring system (a short form, good defaults, pay guidance, a link and code to print; the business still needs its own website for the T-966 check, and is told so before it writes a job, because cole chose on 2026-12-30 not to verify by phone or post), a hiring-manager role that sees only its own jobs, an applicant list with status, notes and shared next steps, reply templates with a kind rejection, and a visible promise date so that nobody is left waiting. Show every applicant in the order received by default, with no model ranking.
- **Acceptance criteria:** (1) A shop owner goes from sign-up to a live job in under 10 minutes in the browser journey, verification wait not counted (2) A hiring manager cannot open another manager's job or applicants (matrix test) (3) An applicant with no answer by the promise date is shown first and the employer is reminded (4) The default order never uses a model score, and the page says how it is ordered
- **Tests:** Browser journeys for both personas | Authorization matrix | Reminder test
- **Files likely affected:** `apps/employer/src/**`, `apps/api/src/employer/**`, `packages/db/migrations/*`
- **Why this model:** Joins four employer items into one journey.
- **Unblocks:** T-744, T-859

### T-859 — Exit gate: each persona finishes their journey

- **Model:** Opus 5.5 · **Size:** L · **Priority:** HIGH · **Lane:** U (User-facing UI)
- **Depends on:** T-832, T-841, T-848, T-853, T-854, T-858
- **Blocked by decisions:** —
- **Hot files / collision group:** `tools/journeys`
- **Delivers:** Closes F-86. The design has no named users and no test follows one from start to finish. Put the ten personas and their stories from doc 19 into doc 07, then write one full journey for each against the fixtures: new graduate from sign-up to a fair to a follow-up to an interview; working person searching quietly; career changer; laid-off person; person needing sponsorship; screen reader user; recruiter; shop owner; school staff; operator. Each journey runs in the system test, checks accessibility on every screen, records time and number of steps, and saves screenshots. Add a script for five moderated sessions with real people per persona group, with tasks, questions and a results sheet, for cole to run.
- **Acceptance criteria:** (1) Each journey passes in CI, and a planted break in any of them turns the suite red (2) Each journey has a step and time budget that fails when it grows by more than 20% (3) Every screen on the way has no serious accessibility finding and works with a keyboard (4) Doc 07 lists the personas, their stories and the journey that proves each
- **Tests:** The journeys
- **Files likely affected:** `tools/system-test/**`, `docs/plan/07_UX_SPEC.md`, `docs/research/usability-script.md`
- **Why this model:** The wave's exit gate; decides what good looks like for each person.

### T-860 — One work queue for operators

- **Model:** Sonnet 5.5 (Opus review) · **Size:** M · **Priority:** MEDIUM · **Lane:** S (Security)
- **Depends on:** T-966, T-828
- **Blocked by decisions:** —
- **Hot files / collision group:** `apps/admin/queue`
- **Delivers:** Closes F-87. Staff have separate pages for sessions, billing, grants, outbox and terms, and no list of what waits for a person: employer and school verifications, reported postings, reported employers and events, crawler proposals, wrong sponsorship matches, stuck exports. Build one queue with kind, age, promise time, owner and a link to the right audited action, a daily summary, and an alarm when something passes its time. It shows no candidate data beyond what each existing page already allows. The daily summary is the top of the queue page, computed when it is opened: for each kind, how many wait, came in and were closed in the last 24 hours, are due within 24 hours and are overdue. It counts only the kinds that the staff member's role may see, and no summary email is sent, because one would show counts to people without the role. What has to reach somebody who does not open the page goes through the existing alarm topic: one alarm for each overdue item, and a second one of `ticket` level while anything is due within 24 hours. Both name only the environment and link to the queue.
- **Acceptance criteria:** (1) Every kind of staff task in the code appears in the queue, enforced by a test that lists the producers (2) A staff member without a role sees neither the item nor its count (3) An overdue item raises one alarm (4) The alarm for items due within 24 hours fires and clears by itself, and neither alarm names a kind, count, company or person (test)
- **Tests:** Producer list test | Authorization matrix | Alarm test
- **Files likely affected:** `apps/admin/src/routes/*`, `packages/db/src/*`
- **Why this model:** Follows the operator console patterns; Opus reviews staff access.

### T-861 — Generated files stop blocking merges

- **Model:** Opus 5.5 · **Size:** M · **Priority:** HIGH · **Lane:** P (Platform)
- **Depends on:** —
- **Blocked by decisions:** —
- **Hot files / collision group:** `tools/merge`
- **Delivers:** Closes F-88. Three approved pull requests stopped at the same place: the database snapshot and journal, and three copies of the data register generated from one Python file. Every item with a table touches them, so parallel lanes always collide. Generate the register copies at build time instead of committing them (or give them a merge driver that regenerates), split the register source into one file per area so that two items rarely edit the same lines, and let `pnpm merge:prep` resolve snapshot, journal, register and infra-snapshot conflicts by regenerating. A real conflict in the source still stops with a clear message.
- **Acceptance criteria:** (1) Two branches that each add a table with a register row merge one after the other with no hand edit (scripted test) (2) The generated outputs are byte-identical to what CI builds (3) A true conflict in a source file is reported by file and never resolved silently
- **Tests:** Two-branch merge test | Regeneration check
- **Files likely affected:** `tools/merge/*`, `docs/security/register/*`, `packages/*/src/*.generated.ts`
- **Why this model:** Changes the merge path that every lane depends on.
- **Unblocks:** T-887

### T-887 — Tests run once for each change, not once for each push

- **Model:** Opus 5.5 · **Size:** M · **Priority:** CRITICAL · **Lane:** P (Platform)
- **Depends on:** T-861
- **Blocked by decisions:** —
- **Hot files / collision group:** `tools/merge`
- **Delivers:** On 2026-12-31 all 40 machines were busy and 132 jobs waited, the landing job among them. Measured over 1,000 runs in 10 hours (349 machine hours): a design document ran every test, a branch that only took main ran every test again although the merge train runs them all on the files that land, the slow tests ran again for the same reason, and the phone's emulator and iOS builds, which hold nothing, ran on every push. Leave those runs out. `ci` decides with a tested rule what its change cannot affect; on any doubt it runs everything. A branch that only took main lands on the merge train and nowhere else, and the queue holds it to that without reading what `ci` left out. Nothing lands that was not tested in full on the exact files, design documents aside.
- **Acceptance criteria:** (1) A pull request that changes only docs/design runs the document, lint, type and secret checks and no other test, and so does main after it lands on files that passed; one other file brings every job back (tests) (2) A branch that only took main since the same change passed runs the same short set, its slow tests are not started again, and it lands only on the merge train (queue tests) (3) The phone's emulator and iOS builds start once for a change, with the slow tests, and not on every push (test) (4) `ci-ok` passes a short run only when the kept jobs passed and all others were left out on purpose, and every doubt about the change or GitHub's answer brings the whole run (tests)
- **Tests:** Tests of the deciding scripts against real git repositories | Queue tests with a stand-in for GitHub | ci-ok's own script against made-up results
- **Files likely affected:** `.github/workflows/ci.yml`, `.github/workflows/mobile.yml`, `.github/workflows/mobile-ios.yml`, `tools/ci/light.sh`, `tools/merge/*`, `docs/runbooks/merge-queue.md`
- **Why this model:** Changes the gate that every change passes; a mistake here lets untested code land.

### T-862 — The plan tells the truth about half-built items

- **Model:** Sonnet 5.5 · **Size:** S · **Priority:** MEDIUM · **Lane:** P (Platform)
- **Depends on:** —
- **Blocked by decisions:** —
- **Hot files / collision group:** `tools/plan`
- **Delivers:** Closes F-89. The status tool calls an item merged after its first commit, so T-961 (part 1 of 4), T-966, T-968 and T-969 look finished while no person can use them. Record parts per item (planned, merged) in one small JSON file per item, have the status tool print 'part 1 of 4', and let an item count as merged only when its parts are done or its criteria have a test or a reason. Dependencies use the same rule.
- **Acceptance criteria:** (1) T-961, T-966, T-968 and T-969 print as partly built with their parts (2) An item with untested criteria is not printed as merged (3) The tool runs on a shallow clone or says why not
- **Tests:** tools/plan/test_status.py
- **Files likely affected:** `tools/plan/status.py`, `tools/plan/parts/*`, `docs/plan/16_TRACEABILITY.md`
- **Why this model:** Small tool change every runner relies on.

### T-890 — The production API can sign tokens with KMS and start

- **Model:** Opus 5.5 · **Size:** M · **Priority:** HIGH · **Lane:** S (Security)
- **Depends on:** —
- **Blocked by decisions:** —
- **Hot files / collision group:** `apps/api/auth`
- **Delivers:** Closes F-120. With ENV=prod the API always refuses to boot, for two reasons. `composeApi` (apps/api/src/compose.ts) throws because the KMS token signer is not built, and `prodIssues` (apps/api/src/config.ts) still pushes 'prod needs the shared KV store (T-709)' without a condition, although #557 wired that store. Build the KMS signer behind the existing `TokenSigner` interface (apps/api/src/auth/jwt.ts): an asymmetric ES256 key per environment, sign permission for the API task role only, public keys served with a key id, and a written rotation. Replace the unconditional refusal with a real check that the shared store is configured. Production still refuses a PEM key. Staging can use the same signer so that it is proven before production.
- **Acceptance criteria:** (1) The API composes and boots with production settings and a fake KMS client, and still refuses production without a KMS key id, without the shared store, or with a PEM key (2) A token signed through KMS verifies against the published keys, and one signed before a rotation verifies until it expires (3) Only the API task role may sign with the key (infra policy test) (4) A KMS failure refuses the sign-in with a typed error and never falls back to another key
- **Tests:** Signer unit tests with a fake KMS client | Boot tests with production settings | Infra policy test
- **Files likely affected:** `apps/api/src/auth/*`, `apps/api/src/compose.ts`, `apps/api/src/config.ts`, `infra/src/constructs/keys.ts`, `infra/src/constructs/service-env.ts`, `docs/runbooks/api-process.md`, `docs/runbooks/deploy.md`
- **Why this model:** Token signing is an invariant carrier; a wrong fallback here signs for every user.

### T-891 — A first-deploy guide that works in order, with a tested permissions file

- **Model:** Opus 5.5 design → Sonnet 5.5 impl (Opus review) · **Size:** S · **Priority:** HIGH · **Lane:** P (Platform)
- **Depends on:** —
- **Blocked by decisions:** —
- **Hot files / collision group:** `docs/runbooks/infra.md`
- **Delivers:** Closes F-121. Step 1 of docs/runbooks/infra.md describes the CloudFormation execution policy `autopilot-cfn-exec` in prose. Its service list leaves out CloudTrail, CloudWatch, ECR, ElastiCache, DynamoDB, Service Discovery, ACM Private CA and SSM parameters, all used by a dev synth with services (2026-12-30), so the first deploy would stop on missing permissions. The order is also impossible: the guide sets secret values and runs `ops:db-bootstrap` before the platform stack that creates the secrets and the database, and the first workflow run would fail at the migrate step. Commit the policy as a generated file, test it against the synthesized stacks, and rewrite the guide as one numbered list from an empty account to a passing smoke test, with who does each step, how the operator reaches the private database, and the monthly fixed cost of dev beside its 150 USD budget. The guides also tell the operator to store the account ids as variables of a GitHub environment. The deploy workflow reads them in job conditions and in its top-level `env`, before a job starts, and environment variables exist only once a job runs, so every deploy job would skip without an error: say repository variables, and set the account id last because it switches deploys on. Name two more first-deploy needs: production needs a live Stripe key to start, and a new AWS account starts with at most 6 Fargate vCPUs per region while production runs about 4 and more during a rollout.
- **Acceptance criteria:** (1) A test fails when a synthesized stack of any environment, services included, contains a resource type whose service the policy file does not allow (2) The policy still denies `iam:CreateUser` and `iam:CreateAccessKey` and limits IAM to the Autopilot roles (3) Each step of the guide needs only what an earlier step created, and names the command, who runs it and how to tell that it worked
- **Tests:** Policy test against the synth of dev, staging and prod
- **Files likely affected:** `infra/org/*`, `infra/src/*`, `infra/test/*`, `docs/runbooks/infra.md`, `docs/runbooks/deploy.md`, `docs/runbooks/db-iam.md`
- **Why this model:** Opus sets the permission boundary of the deploy role and the order; Sonnet writes the file, test and guide.

### T-892 — The deploy workflow passes every setting the stacks read

- **Model:** Sonnet 5.5 (Opus review) · **Size:** S · **Priority:** HIGH · **Lane:** P (Platform)
- **Depends on:** —
- **Blocked by decisions:** —
- **Hot files / collision group:** `.github/workflows/deploy.yml`
- **Delivers:** Closes F-122. infra/src/config.ts reads settings that .github/workflows/deploy.yml never passes: the phone return links (`MobileRedirectUris`, which the API and web require to start in production), the iOS team id and Android fingerprint, the employer WorkOS client, the VAPID public key, the three FCM values and the two test-recipient lists. Set in GitHub, they would be dropped without a word: production would not start, and dev and staging would send no notification to a test account. Pass them for every environment, and add a test that compares the names config.ts looks up with the names each deploy job passes.
- **Acceptance criteria:** (1) Every setting name that loadConfig looks up is passed by the dev, staging and prod jobs, or sits on a short list with a reason (2) The test fails when a new lookup is added to config.ts without the workflow (3) The configuration section of docs/runbooks/deploy.md lists the same names
- **Tests:** tools/deploy/workflow.test.ts
- **Files likely affected:** `.github/workflows/deploy.yml`, `tools/deploy/workflow.test.ts`, `infra/src/config.ts`, `docs/runbooks/deploy.md`
- **Why this model:** Mechanical once the comparison test exists; Opus reviews because it is the deploy workflow.

### T-893 — Dependency updates arrive and can land

- **Model:** Opus 5.5 design → Sonnet 5.5 impl (Opus review) · **Size:** S · **Priority:** HIGH · **Lane:** P (Platform)
- **Depends on:** —
- **Blocked by decisions:** —
- **Hot files / collision group:** `.github/dependabot.yml`
- **Delivers:** Closes F-123. Every Dependabot npm run since the project began has failed (for example Actions run 51937220376), so no npm update has ever been proposed. Its 7-day cooldown reaches pnpm as a minimum release age, and pnpm then refuses versions already in our lockfile that are younger than that. GitHub Actions updates do open but cannot land, because the test lock wants a reason and a verdict that nobody writes for them (#792, #795). Meanwhile two high advisories in domutils (phone app, through react-native-svg and css-select) pass the 30-day limit about 2027-01-21, and node-forge follows about 2027-01-27; from then the `deps` job fails every pull request. The accepted base-image findings in .trivyignore.yaml expire on 2027-01-07. Make npm updates open every week with a waiting period that still protects us, give update pull requests a reviewed way through the test lock, and clear or explain the dated findings before their dates.
- **Acceptance criteria:** (1) A scheduled Dependabot npm run finishes and opens a pull request, with a waiting period for new releases still in force (2) An action update can land with a review and without weakening the test lock for any other pull request (3) No high advisory passes its limit: domutils and node-forge are updated, or excepted with a reason and an end date (4) A failed Dependabot run opens or updates an issue
- **Tests:** tools/merge/test-lock.test.ts cases for update pull requests | tools/ci/osv-sla.test.ts stays unchanged
- **Files likely affected:** `.github/dependabot.yml`, `pnpm-workspace.yaml`, `pnpm-lock.yaml`, `osv-scanner.toml`, `.trivyignore.yaml`, `tools/merge/test-lock.ts`, `docs/runbooks/branch-protection.md`
- **Why this model:** Opus decides the waiting period and the test lock rule; Sonnet makes the updates.

### T-894 — A company a user adds cannot borrow another company's name

- **Model:** Opus 5.5 design → Sonnet 5.5 impl (Opus review) · **Size:** M · **Priority:** HIGH · **Lane:** S (Security)
- **Depends on:** T-951
- **Blocked by decisions:** —
- **Hot files / collision group:** `packages/db/registry`
- **Delivers:** Closes F-125 (raised in the second review of #819). When a user adds a careers page, the company name is the text they typed. `upsertBoards` (packages/db/src/registry.ts) writes it to the shared `companies` table, and when the normalized name already exists it attaches the new board to that company. The queue, drafts, application list and outreach read the name through the job's company, so everyone matched to such a job sees the typed name, and a stranger's board can appear as a real employer. People would then prepare and send applications, resume included, to it. Take the company name from the board's own data, or from its slug where the board states none, and keep the typed text only in the user's own request row. Never attach a board to an existing company by name alone: that needs a link from the company's known domain to the board, or a staff decision. Until a board is confirmed that way, its jobs show only to the person who added it. Say what happens to a second person who adds the same board, and correct rows written before the change.
- **Acceptance criteria:** (1) Typed text never reaches `companies` or any other user's screen, email, export or model input (test with two users) (2) Adding a board under the name of an existing company does not attach it to that company, and its jobs do not count, dedupe or filter as that company's (3) The jobs of an unconfirmed user-added board show only to the people who added it, in the queue, search, public pages and the landing page counts and sample jobs (T-865) (4) A board linked from the company's known domain is confirmed without staff, and a staff decision is audited
- **Tests:** Integration tests with two users on real Postgres | Unit tests for the name taken from each reader's data
- **Files likely affected:** `docs/design/T-894.md`, `packages/db/src/registry.ts`, `packages/db/src/schema/*`, `packages/db/migrations/*`, `packages/sources/src/registry/*`, `apps/workers/src/registry/*`
- **Why this model:** Opus sets the confirmation and visibility rule, which decides whom a resume can reach; Sonnet builds it.
- **Unblocks:** T-962, T-964

### T-979 — Score a match with the model once, and again only when it changes

- **Model:** Opus 5.5 design → Sonnet 5.5 impl (Opus review) · **Size:** M · **Priority:** HIGH · **Lane:** D (Data & discovery)
- **Depends on:** —
- **Blocked by decisions:** —
- **Hot files / collision group:** `apps/workers/match`
- **Delivers:** Closes F-140. The match workflow runs for a profile up to once an hour, and each run sends its top 20 jobs to the model again (`rerankMatches`, the rerank step in apps/workers/src/match/workflow.ts), also when nothing changed. The route declares a per-user cache, but the worker's gateway gets no cache unless `ENRICH_BATCH=1`, and then only the shared one (apps/workers/src/runtime/boot-context.ts, packages/llm-gateway/src/db-budget.ts). Measured: a simulation of the real `scoreFit`, `selectForRerank` and `rerankJobsText`, hourly for 30 days, made 380 to 670 model runs a month for one profile with 20 to 60 new postings a day, and only 1% to 4% of the jobs sent had never been scored; the gateway built with production's options made 72 model calls for 72 identical inputs and refused the 73rd on the user's daily budget. This is the largest model cost per user, an estimated $10 of $14 a month. Deliver: store the model's part of a score per profile and job together with what it was scored against (posting content hash, the profile fields the prompt uses, prompt version), send only jobs with no stored score for the current values, and keep the stored part when the rule-based part is written again. The design decides whether a job scored alone gets the same band as in a group of 20, and if not, which fixed reference group goes with it. What the user sees does not change, except for one small rule that lives in the same scoring code and lands as its own PR: a required spoken language that is not in the person's confirmed facts counts as an unanswered eligibility question (`evaluateKnockouts` in packages/core/src/scoring/fit.ts), so the job is never sent by itself. Today it only lowers the fit score. This rule is on main before any automatic send opens to everyone, and its PR is reviewed as a change to the send rules, because it adds a reason that holds a send back.
- **Acceptance criteria:** (1) A run whose top 20 all have a current stored score makes no model call (2) A run with one new job sends only that job (3) A changed posting, changed titles or skills, or a new prompt version is scored again (4) Writing the rule-based score again keeps the stored model part instead of blanking it (5) The 30-day simulation is a test with a ceiling on the number of jobs sent (6) The rerank eval shows that a job scored alone gets the same band as in a group of 20, or the build sends the fixed reference group the design names (7) A posting that requires German is never sent automatically for a person whose facts do not include it, a preferred language only affects the score, and a programming language never triggers the rule (test)
- **Tests:** 30-day simulation with a counting transport | Integration test of the stored score across two runs | Rerank eval (replay)
- **Files likely affected:** `docs/design/T-979.md`, `apps/workers/src/match/*`, `packages/core/src/scoring/*`, `packages/db/src/match-repo.ts`, `packages/db/src/schema/*`, `packages/db/migrations/*`, `packages/llm-gateway/src/routes/*`
- **Why this model:** Opus decides what makes a stored score stale and proves single-job scoring with the eval; Sonnet builds the store and the workflow change.

### T-980 — Model budgets that fit the plan and grow with users

- **Model:** Opus 5.5 design → Sonnet 5.5 impl (Opus review) · **Size:** M · **Priority:** HIGH · **Lane:** P (Platform)
- **Depends on:** —
- **Blocked by decisions:** —
- **Hot files / collision group:** `packages/llm-gateway/budget`
- **Delivers:** Closes F-141 and F-142. `DEFAULT_LIMITS` (packages/llm-gateway/src/budget.ts) stops each user at $1 of model use a day and each route at $50 a day for the whole product, and no app overrides either. F-141: Pro allows 25 applications a day (packages/core/src/billing/catalog.ts), but $1 pays for an estimated 13 to 19 drafts, or 8 to 12 when hourly match scoring has spent from the same dollar; the rest land in Needs you as a spent drafting allowance. F-142: $50 a day is an estimated 1,430 to 2,270 tailored resumes, so drafting stops for everyone at about 1,000 to 1,600 active users; the `llm-refusals-high` alarm fires only after people were refused. Deliver: user limits taken from the plan, so that a plan's daily applications fit at the measured cost per draft; a separate share for background work (match scoring, reading postings), so that it can never cause a draft to be refused; route limits that follow the number of active users under one absolute daily ceiling in config; and an alarm before a route's limit is reached. The plan catalog and what each plan allows do not change.
- **Acceptance criteria:** (1) A Pro user can draft 25 applications in a day at the measured cost, and a Free user's limit fits the Free plan (2) Background work spends from its own share and never causes a draft to be refused (test) (3) Route limits follow the number of active users under one absolute daily ceiling set in config (4) An alarm fires at 70% of a route's limit, before anyone is refused (5) Budgets still fail closed and stay atomic across processes (the T-712 tests pass unchanged)
- **Tests:** Budget unit tests per plan | Integration test with 50 concurrent calls across two processes | Infra alarm test
- **Files likely affected:** `docs/design/T-980.md`, `packages/llm-gateway/src/budget.ts`, `packages/llm-gateway/src/db-budget.ts`, `packages/llm-gateway/src/gateway.ts`, `apps/workers/src/runtime/*`, `apps/api/src/compose.ts`, `infra/src/constructs/*`, `docs/runbooks/capacity.md`
- **Why this model:** The budget is the cost guard for every model call; Opus sets the shares and the ceiling, Sonnet wires them.

### T-981 — AWS budgets above the real floor, and fewer idle endpoints

- **Model:** Sonnet 5.5 (Opus review) · **Size:** S · **Priority:** MEDIUM · **Lane:** P (Platform)
- **Depends on:** —
- **Blocked by decisions:** —
- **Hot files / collision group:** `infra/config`
- **Delivers:** Closes F-143. The monthly AWS budgets in infra/src/config.ts are below what the empty environments cost, so their alarms would be on from the first day and say nothing. The synthesized stacks, priced from AWS's public us-east-1 price list at minimum tasks (an estimate that leaves out most logs, traffic and custom metrics): production about $850 against a budget of $1,000 that warns at $800, staging about $680 against $300, dev about $471 against $150. Private network endpoints are $197, $131 and $131 of that: nine interface endpoints in every zone (infra/src/constructs/network.ts), three of them only for the single break-glass machine. Deliver: budgets set above each environment's floor with a test that compares the two; dev and staging keep their private endpoints in one zone; production keeps the three break-glass endpoints in one zone. No service may lose its private path to an AWS API.
- **Acceptance criteria:** (1) Each environment's budget is above its synthesized floor, and a test fails when a stack change moves the floor past the budget (2) Dev and staging use one zone for private endpoints, and production uses one zone for the three break-glass endpoints (3) Every service still reaches each AWS API it uses through a private endpoint (infra test) (4) The Security and infrastructure review signed off the endpoint change
- **Tests:** Infra floor-against-budget test | Infra endpoint tests and snapshots
- **Files likely affected:** `infra/src/config.ts`, `infra/src/constructs/network.ts`, `infra/src/constructs/budget.ts`, `infra/test/*`, `docs/runbooks/infra.md`, `docs/runbooks/capacity.md`
- **Why this model:** Config and one construct with tests; Opus reviews because it changes network paths.

### T-982 — Write a cover letter only when the form can take one

- **Model:** Sonnet 5.5 (Opus review) · **Size:** M · **Priority:** MEDIUM · **Lane:** A (Apply engine)
- **Depends on:** —
- **Blocked by decisions:** —
- **Hot files / collision group:** `apps/workers/draft`
- **Delivers:** Closes F-144. cole decided this on 2026-12-30: write a cover letter only when the form takes one, or when the form allows additional attachments. Today the draft step writes a letter for every application (apps/workers/src/draft/draft.ts); it loads the saved form but uses it only for field labels, so a letter is written also where nothing can carry it. The letter is an estimated 40% of an application's model cost, about $1 a user a month; how many forms have no place for a letter is not known, so the tool also counts it. Deliver: one deterministic rule, with no model call, that reads the saved form (`FormSchemaSchema`, packages/ats-core/src/form/schema.ts) and answers whether it has a cover letter field (a file or a text field) or a field for additional attachments; the draft step writes the letter only on a yes. When no form is saved or it cannot be read, the letter is written as today. Where a letter goes in as an additional attachment, the fill attaches it there. The review screen, web and phone, says 'This form has no place for a cover letter' instead of showing an empty letter, and the insight that advises attaching a letter is not given for such a form. Count drafts with and without a letter per hiring system.
- **Acceptance criteria:** (1) A form with a cover letter field, as a file or as text, gets a letter, and so does a form with only an additional-attachments field, where the letter is attached to that field (2) A form with neither gets no letter and makes no cover letter model call (counting transport) (3) With no saved form, or one that does not parse, a letter is written as today (4) The rule is one pure function with fixture forms from Greenhouse, Lever and Ashby, and makes no model call (5) Review on web and phone says why there is no letter, approve and send work without one, and parity rows are updated (6) A metric counts drafts with and without a letter per hiring system
- **Tests:** Rule unit tests on fixture forms | Draft integration test with a counting transport | Review screen tests, web and phone
- **Files likely affected:** `apps/workers/src/draft/*`, `apps/workers/src/cover/*`, `packages/ats-core/src/form/*`, `packages/core/src/**`, `apps/web/src/review/*`, `apps/mobile/src/**`, `docs/plan/mobile/tools/parity.py`
- **Why this model:** A known structure read by a rule; Opus reviews because it changes what goes into an application.


---

# W12 — Landing page chat: matches before an account

### T-744 — Scan a shop's window sheet, answer first, account last

- **Model:** Opus 5.5 design → Sonnet 5.5 impl (Opus review) · **Size:** L · **Priority:** MEDIUM · **Lane:** U (User-facing UI)
- **Depends on:** T-858, T-863, T-964, T-969, T-991
- **Blocked by decisions:** —
- **Hot files / collision group:** `apps/web/apply`
- **Delivers:** Closes F-174. Someone who scans the code on a shop's window sheet (T-858) wants to answer now, not make an account. The code opens the job's public page; the person fills in the short form, then confirms a code sent to their email, and that makes the account. Only then is the application sent, by the T-969 path, by the person's own press. The answers are free text, which the guest store of T-863 does not hold (fixed values, numbers and catalogue ids only), so Opus first writes docs/design/T-744.md: where the answers live until the code is confirmed (on the person's own device, or sealed and short-lived on our side), the sign-in by code, limits and threat model. No model reads them before the account exists. Voluntary self-ID questions are asked only after that. An address that already has an account signs in with the same code, and the page never says which case it was. While sign-up is invite-only (T-991), the job's code does not let anyone past the gate, because only cole invites people to the beta: the page asks for an invite code or says that applying here opens later, before the first question. Screens: page 4 of the mock-ups (https://claude.ai/artifact/22Wpg4rpBWYPvtwdoKkFYZ), 'What the applicant sees'.
- **Acceptance criteria:** (1) From scan to sent application in one browser test at phone width, by keyboard too (2) The employer sees nothing before the email code is confirmed, and an unconfirmed form is deleted within 24 hours (3) A new and a known email address get the same answer (test), and code tries and emails are limited per address and per job (4) A closed or paused job says so before the first question, and so does the invite gate while sign-up is invite-only (5) No self-ID or other S3 answer is stored before the account exists
- **Tests:** Browser journeys: new person, existing account, closed job | Limit and enumeration tests | Deletion test
- **Files likely affected:** `docs/design/T-744.md`, `apps/web/src/app/(public)/**`, `apps/api/src/**`, `packages/db/src/schema/*`, `packages/db/migrations/*`, `docs/security/register/*`, `docs/plan/mobile/tools/parity.py`
- **Why this model:** Free text from someone without an account: Opus designs, Sonnet builds.

### T-997 — From a finished page to applications that carry it

- **Model:** Sonnet 5.5 (Opus review) · **Size:** M · **Priority:** HIGH · **Lane:** U (User-facing UI)
- **Depends on:** T-995, T-865, T-869, T-870
- **Blocked by decisions:** —
- **Hot files / collision group:** `apps/web/start`
- **Delivers:** Closes F-168. 'Build my page' stands under the question on the front page as a second way in, using the same guest, claim and sign-up as the chat (T-863, T-869). After publishing, the person sees a true count from T-865 and 'Want me to prepare applications with your page?'; yes goes to the T-870 cards for only what is still missing. The words say 'prepare' and never promise sending where T-959 has not opened a hiring system. When no matching job asks for a page, it says so; when nothing fits, it offers an alert (T-963). The page's address becomes the saved portfolio answer once the person agrees, so forms that ask for one get it. T-872 gets the steps page started, page published, count shown and first application approved from a page, so we learn if this way in works. Pages never promise that they get anyone hired.
- **Acceptance criteria:** (1) A visitor goes from the front page to a published page to a prepared application without entering a fact twice (browser test) (2) The count equals T-865's count for the same facts, and zero and 'no job asks for a page' have their own words (3) A form with a portfolio question gets the page's address, a form without one gets nothing extra, and an offline page is never sent (4) The four funnel events carry no content and no person
- **Tests:** Browser journey | Fixture form tests on each hiring system | Event contract test
- **Files likely affected:** `apps/web/src/app/(public)/**`, `apps/web/src/app/(app)/portfolio/**`, `packages/core/src/start/*`, `packages/contracts/src/client-events.ts`
- **Why this model:** Connects finished parts.

### T-864 — The facts a visitor gives, and the rules that pick the next question

- **Model:** Opus 5.5 design → Sonnet 5.5 impl (Opus review) · **Size:** M · **Priority:** CRITICAL · **Lane:** C (Coach & agents)
- **Depends on:** —
- **Blocked by decisions:** —
- **Hot files / collision group:** `packages/core/start`
- **Delivers:** The shared base of the landing page chat (doc 21 sections 2 to 4), as pure code. `StartFacts` in contracts: each fact with its value, origin (said, tapped, resume) and confirmed flag, and the three stages it serves (first count, better count, first application). The table in doc 21 section 4 that says when a role depends on a fact, when it passes and what an answer rules out, as one pure function that the count and its test both use. The question picker: given the counts per unknown fact, choose at most two questions, or one widening, or none, with the rules for counts stopped at 10,000. The reply templates for every state, including few matches, none, over a limit and AI off. The screen that drops S3 wording (veteran, disability, health, age, ethnicity, religion, criminal history, ID numbers) from free text before anything stores or sends it, built on `redactForModel`. Its result is clean, cut, or 'found but not cut cleanly'; the last one means no model call. Opus fixes the schema, picker rules and screen in docs/design/T-864.md; Sonnet builds them.
- **Acceptance criteria:** (1) The schema has no S3 field, and a type test fails if one is added (2) The picker returns the pair of questions that settles the most undecided jobs, never one below the threshold in doc 21, and gives the same answer for the same counts, stopped counts included (property test) (3) Every row of the doc 21 section 4 table has a test for depends, passes and ruled out, and the 412, 236, 533 and 598 example comes out of a seeded set (4) The screen removes the S3 wording in at least 98% of a 300-sentence labelled set and leaves at least 98% of ordinary job wording unchanged; the report gives misses and wrong removals as separate numbers (5) Every reply comes from a template whose numbers are inputs; no template claims that an answer adds jobs
- **Tests:** Property tests for the picker | Labelled set for the screen | Snapshot of every template
- **Files likely affected:** `docs/design/T-864.md`, `packages/contracts/src/start.ts`, `packages/core/src/start/*`, `packages/core/src/experience/redact.ts`
- **Why this model:** Opus settles the contract every other W12 item uses and the S3 line; the rest is pure functions.
- **Unblocks:** T-863, T-865, T-866, T-867, T-869

### T-863 — A safe place for visitors without an account

- **Model:** Opus 5.5 · **Size:** L · **Priority:** CRITICAL · **Lane:** S (Security)
- **Depends on:** T-864
- **Blocked by decisions:** D-31
- **Hot files / collision group:** `packages/db/guest`
- **Delivers:** The first time that a person we do not know can store something and cause a model call (doc 21 section 5). A `guest_starts` table and its own database role, sealed facts with a key per guest, a random `__Host-` cookie set on the first message, and deletion after 24 idle hours, on request and on claim. The guest key is kept only in the shared key store with an expiry, never in the database. Limits per guest and per address for messages, model calls, counts and different jobs shown, with the first numbers from doc 21 section 5, chosen for shared addresses such as a campus or career fair, and what the next visitor gets past each: rules only past a model limit, a plain refusal with sign-up offered past a count or job limit. The design records the share of S3 wording the T-864 screen may miss as an accepted risk. A guest subject for the LLM gateway beside the user subject: its own consent port that reads the notice version recorded with the guest, its own caps per guest and a separate daily budget for all guests that fails closed to rules only. A `guest` route policy in contracts with its own rate classes keyed on the signed client address (T-802). Threat model, abuse cases, data register and retention rows in the same item. Design note first (docs/design/T-863.md).
- **Acceptance criteria:** (1) The guest role can read and write only its own table, the user roles cannot read it, and one guest cannot read another's row (database tests) (2) A gateway call for a guest without a recorded current notice version is refused before the cache, the budget and the transport (3) When the daily guest budget or a guest's cap is spent, no further model call is made for guests, users are unaffected, and the route answers with a rules-only flag (4) A guest row, its key and its file are gone within one hour of 24 idle hours, and at once on request (5) No form of the guest key is in the database, and a restored database drops every guest row and file before it serves traffic (restore test) (6) Past the count limit or the job limit of doc 21 section 5, for a guest or an address, the route returns a plain refusal that offers sign-up and no new count or no new jobs, whichever way the request was made (message, answer, panel or form), in rules-only mode too (7) A caller that sends no cookie, or a new one each time, is held to the address limits, and a request without a valid signed address gets no count and no jobs (8) An id that the server did not issue is never accepted, and a new id is issued when the first fact is stored, so a planted cookie value reads nothing the visitor typed (9) No message text reaches a log, trace, audit row or table (scan test with planted markers)
- **Tests:** RLS and grant tests on real Postgres | Gateway tests for consent and budget | Authorization matrix rows for the guest policy | Retention test on a simulated clock
- **Files likely affected:** `docs/design/T-863.md`, `packages/db/src/schema/*`, `packages/db/migrations/*`, `packages/contracts/src/route.ts`, `packages/llm-gateway/src/*`, `packages/kv/src/*`, `apps/api/src/start/*`, `docs/security/register/*`, `docs/runbooks/restore.md`
- **Why this model:** New trust boundary, new gateway subject and money at risk from anonymous traffic.
- **Unblocks:** T-744, T-865, T-866, T-867, T-868, T-869

### T-865 — True counts: jobs that fit, and jobs that depend on an answer

- **Model:** Opus 5.5 design → Sonnet 5.5 impl (Opus review) · **Size:** L · **Priority:** CRITICAL · **Lane:** D (Data & discovery)
- **Depends on:** T-863, T-864, T-961
- **Blocked by decisions:** D-32
- **Hot files / collision group:** `packages/db/jobs`
- **Delivers:** The two numbers in the chat (doc 21 section 4), over the search rows of T-961 (its parts 2 and 3 must be on main). For a set of start facts: how many open roles fit, how many depend on a fact we do not have, how many each unknown fact would settle alone and in pairs, what each widening adds, and up to five sample roles as facts only, following T-964's rules for crawled copies. Adds `needs_us_person` and `needs_clearance` to the search row from the stored knockouts, and `work_type` from what the posting states (never a model guess), expand only. When a role depends on a fact is the table in doc 21 section 4, as built in T-864. Creates the read-only role `autopilot_start_count`, which can select from the search row and T-964's projection and nothing else, and runs every count as that role. Counts stop at 10,000. Results are cached briefly by a keyed hash of the facts. Opus designs the query and its plan; Sonnet builds it.
- **Acceptance criteria:** (1) On a seeded set, both numbers equal a brute-force count written from the table in doc 21 section 4, for 200 generated fact sets; above 10,000 both read as stopped (test with a lowered stop) (2) The count role cannot read the guest table or any user table (grant test) (3) p95 is under 500 ms with 500,000 open roles on the benchmark machine, with no sequential scan on the search table (4) Answering a question moves every undecided role it settles to fits or out, moves a fitting role to out only where the table says so, and changes no other role (property test) (5) A signed-out caller gets at most five roles per search, no cursor and no description text, and every count and every role shown is charged to the limits of T-863, and past them the route refuses in plain words (6) Duplicates, closed and flagged roles are never counted
- **Tests:** Brute-force comparison on real Postgres | Benchmark with EXPLAIN assertions | Response contract test
- **Files likely affected:** `docs/design/T-865.md`, `packages/db/src/job-search.ts`, `packages/db/migrations/*`, `packages/contracts/src/routes/start.ts`, `apps/api/src/start/*`
- **Why this model:** A wrong number here is the product's first promise broken; Opus designs the counting, Sonnet builds.
- **Unblocks:** T-997, T-867

### T-866 — Read what the visitor typed into facts

- **Model:** Opus 5.5 design → Sonnet 5.5 impl (Opus review) · **Size:** M · **Priority:** HIGH · **Lane:** C (Coach & agents)
- **Depends on:** T-863, T-864
- **Blocked by decisions:** D-31
- **Hot files / collision group:** `packages/llm-gateway/routes`
- **Delivers:** Doc 21 section 3. Rules first: title catalogue, place gazetteer, pay, remote, level and work type parsers. Only when meaningful words are left over, one call to a new route `readStartMessage` (Sonnet 5.5, low effort) that returns a patch to the start facts, each value with the words it came from. Code checks every quote against the message, maps titles to the catalogue and drops the rest. An unclear title becomes a choice of up to three. Corrections work ('actually, not remote'). Nothing the model writes is shown. With AI off, the budget spent, or S3 wording that the T-864 screen could not cut cleanly, no model call is made and the rules still answer.
- **Acceptance criteria:** (1) On 400 labelled first messages, at least 95% of the facts returned are right and at least 90% of the facts present are found, across the 20 title families and with typos (2) A fact whose words are not in the message is dropped, and the injection set changes no fact and shows no model text (3) At least half of the labelled messages need no model call (4) A message whose S3 wording was not cut cleanly makes no model call (test) (5) The recorded cost per model call stays under 1 cent, checked from the ledger in the eval
- **Tests:** Eval set in replay mode | Injection set | Rules-only test
- **Files likely affected:** `docs/design/T-866.md`, `packages/llm-gateway/src/routes/read-start-message.ts`, `packages/core/src/start/*`, `packages/evals/**`, `fixtures/evals/read-start-message/*`
- **Why this model:** Opus fixes the prompt, schema and checks; Sonnet builds the parsers and the labelled set.
- **Unblocks:** T-867, T-868

### T-867 — The landing page chat

- **Model:** Sonnet 5.5 (Opus review) · **Size:** L · **Priority:** CRITICAL · **Lane:** U (User-facing UI)
- **Depends on:** T-863, T-864, T-865, T-866
- **Blocked by decisions:** —
- **Hot files / collision group:** `apps/web/public`
- **Delivers:** The page at `/` for signed-out visitors, behind the flag `start_chat` (doc 21 sections 1 and 9, and the mock-up linked there). One question, one box, three examples and 'Start with my resume' (shown once T-868 is on main). Then the conversation: one question at a time with tappable answers, free text and Skip; the count; up to five sample jobs; the panel 'What I know so far' with edit, remove and clear; 'Use a form instead'; and the save card. Says it is software, names the AI provider under the box, no typing delay. A signed-in person still gets Today at `/`. **Shared files:** T-857 has the other public pages and the `(public)` layout, footer and claims file (whichever item is first creates the layout); T-852 has the job card view model, reused in a signed-out variant; `apps/web/src/proxy.ts` is touched by both this and T-857. **Pay for sales:** a figure like '$90k' from someone with a sales title can mean base, or base and commission together, so the chat asks which and shows the answer before anything is saved (page 1 of the mock-ups, https://claude.ai/artifact/22Wpg4rpBWYPvtwdoKkFYZ).
- **Acceptance criteria:** (1) A first-time visitor gets a count after one message with no account, email or dialog in between (browser test) (2) The whole conversation works with a keyboard and a screen reader (each reply announced once), at 390px, with reduced motion, and passes axe (3) It works without JavaScript as a form that posts and shows the same count (4) The page meets the web performance budget and loads nothing from a third party (5) With the flag off, `/` behaves exactly as today; with it on, a signed-in person sees Today (6) A pay figure from a person with a sales title is never saved as base or total before they say which (test)
- **Tests:** Browser tests with axe | No-JavaScript test | Budget check | Parity row
- **Files likely affected:** `apps/web/src/app/(public)/start/**`, `apps/web/src/proxy.ts`, `packages/app-client/src/start/*`, `packages/ui/src/*`, `docs/plan/mobile/tools/parity.py`
- **Why this model:** Screens against finished APIs and a fixed design; reviewed because it is the first public, unauthenticated write.
- **Unblocks:** T-870, T-872

### T-868 — A resume before the account

- **Model:** Opus 5.5 design → Sonnet 5.5 impl (Opus review) · **Size:** M · **Priority:** HIGH · **Lane:** U (User-facing UI)
- **Depends on:** T-863, T-866
- **Blocked by decisions:** D-31
- **Hot files / collision group:** `apps/workers/resume`
- **Delivers:** The visitor adds a PDF or Word file in the chat and the best matches move to the top. The file goes through the same scan and the same sandboxed text extraction as today (T-109, T-203), under the guest's key. A short read, `readStartResume` (Sonnet 5.5, low effort, contact details and S3 lines removed first), returns recent titles, level, years and up to 30 skills, each found in the text; the full resume read runs only after sign-up. The strong-match count uses title, level and skills. Starting with the resume and no message works too. The same extraction has a known fault, found on 2026-12-31: a PDF with two columns is read straight across the page, so a skill in the left column is glued to a job title in the right one (`linesFromItems` in apps/workers/src/resume/sandbox/pdf.ts). Fix it here, failing test first, as its own first PR: read each column on its own, keep full-width headings in place, and change nothing for one-column files. The test files cover the PDF layouts that T-203 planned and that the set lacks: one column, two columns, a table. Opus designs the guest path through the file store and the sandbox; Sonnet builds it.
- **Acceptance criteria:** (1) A resume alone gives a first count, and the person can correct every fact it filled in (2) The file, its text and its summary are deleted with the guest, and are moved, not copied, on claim (3) A second resume read by the same guest, a file over the limit and a file that fails the scan are refused with a plain message (4) Every skill and title shown is found in the resume text (test) (5) A two-column PDF, with the narrow column on the left or on the right, gives each column's lines whole and in order, and every one-column test file gives the same text as before (test)
- **Tests:** Integration test through the scan and the sandbox | Deletion test | Eval set in replay mode
- **Files likely affected:** `docs/design/T-868.md`, `apps/workers/src/resume/*`, `apps/api/src/start/*`, `packages/files/src/*`, `packages/llm-gateway/src/routes/read-start-resume.ts`
- **Why this model:** Untrusted files from anonymous people; Opus designs the path, Sonnet reuses the pieces.
- **Unblocks:** T-870

### T-869 — Sign-up keeps everything the visitor said

- **Model:** Opus 5.5 · **Size:** M · **Priority:** CRITICAL · **Lane:** S (Security)
- **Depends on:** T-863, T-864
- **Blocked by decisions:** —
- **Hot files / collision group:** `apps/api/auth`
- **Delivers:** Doc 21 section 6. 'Continue with Google' or 'Continue with email' starts the existing sign-in; the guest is then claimed in one transaction: creates the profile, titles, targets and answers, moves the resume, ticks the onboarding steps those facts finish, and deletes the guest. The claim is bound to the guest cookie and to this sign-in, and works once. Every person, with a new account too, first sees what will be saved and can discard it, because someone else may have used the same browser. The claim accepts only an id that the server issued (T-863). For an account that already has a profile, nothing is written until the person picks a new profile or discards. Sponsorship, US person and clearance become saved answers only after the person confirms them. The full resume import starts when the AI question has been answered. Audited. Design note first (docs/design/T-869.md).
- **Acceptance criteria:** (1) After sign-up every confirmed fact is in the profile, and no onboarding step asks for it again (2) A claim with another browser's cookie, a second claim, and a claim after expiry write nothing and still sign the person in (3) Facts or a resume from a guest cookie that someone else planted are never written to an account, new or existing, before the person has seen them and chosen to keep them (4) A failure at any point leaves either the guest or the profile complete, never half of each (fault injection) (5) An eligibility answer that was not confirmed is never available to a form fill
- **Tests:** Integration tests on real Postgres with the fake identity provider | Fault injection | Audit test
- **Files likely affected:** `docs/design/T-869.md`, `apps/api/src/auth/*`, `apps/api/src/start/*`, `packages/db/src/*`, `packages/core/src/onboarding/steps.ts`
- **Why this model:** Moves data across a trust boundary during sign-in.
- **Unblocks:** T-997, T-870, T-872

### T-870 — From saved profile to automatic applying in the same conversation

- **Model:** Opus 5.5 design → Sonnet 5.5 impl (Opus review) · **Size:** L · **Priority:** HIGH · **Lane:** U (User-facing UI)
- **Depends on:** T-853, T-867, T-868, T-869
- **Blocked by decisions:** —
- **Hot files / collision group:** `apps/web/onboarding`
- **Delivers:** Doc 21 section 7. After sign-up the conversation goes on, one card at a time and only for what is missing: AI use, the resume facts to check, one job to prepare first, the questions employers may ask while it is prepared (standard questions, then self-ID), that first application read, approved and sent by the person, and only then how to send the rest (order chosen by cole on 2026-12-30; mock-up piece 1). Then the pipeline starts for the rest, and the closing message says from real state how many applications are being prepared, how many can go out by themselves and how many will need a click, and why. Gmail and the extension are offered when they first help. Self-ID cards post straight to the existing encrypted route and never enter the conversation's message stream. **Shared files:** T-853 owns `apps/web/src/app/(app)/onboarding/**` and `packages/core/src/onboarding/steps.ts`; this item reuses its cards and server-ticked steps and adds no second version of a step. Opus designs the order, the resume points and the closing states; Sonnet builds. The choice about sending says how many of the jobs that fit now we can send ourselves and how many need the person, both counted from the switches of that day (page 1 of the mock-ups, https://claude.ai/artifact/22Wpg4rpBWYPvtwdoKkFYZ).
- **Acceptance criteria:** (1) A person who leaves at any card comes back to the same card, on any device (2) The question about automatic sending never shows before the person has sent one application, and is left for the next visit when the first one cannot be finished (3) No application is prepared before the resume facts are checked, and none is sent without the T-955 approval at its current version or the person's own click (4) No self-ID value appears in the conversation, a log, a trace or a model call (scan test) (5) The closing message matches the pipeline's state in every combination of approval, open hiring systems and limits (table test) (6) Consent, self-ID and send approval keep their current tests unchanged (7) The two numbers on the sending choice match the route decision for each fitting job, and with none that we can send it says so (table test)
- **Tests:** Browser journey | Table test of the closing states | Scan test
- **Files likely affected:** `docs/design/T-870.md`, `apps/web/src/app/(app)/onboarding/**`, `apps/web/src/app/(public)/start/**`, `packages/core/src/start/*`, `apps/api/src/onboarding/*`
- **Why this model:** Legal consent steps in a new order; Opus fixes the order and states, Sonnet builds the cards.
- **Unblocks:** T-997, T-871, T-873, T-874

### T-871 — A place for the paywall, switched off

- **Model:** Sonnet 5.5 (Opus review) · **Size:** S · **Priority:** LOW · **Lane:** P (Platform)
- **Depends on:** T-870
- **Blocked by decisions:** —
- **Hot files / collision group:** `apps/api/billing`
- **Delivers:** Doc 21 section 8. One server-side check, `canStart`, between 'how to send' and the start of the pipeline, that reads the plan rules of T-508 and a configuration with one setting: off, or which plan is needed. A plan card in the conversation with price, what stays free and a way back, shown only when the check says so. Ships off; turning it on needs cole's price (ADR-0018).
- **Acceptance criteria:** (1) With the setting off, no request or screen differs from before this item (2) With it on in a test, a person without the plan cannot start the pipeline through any route, and one who already started is not stopped (3) The price and what stays free are shown before any payment page
- **Tests:** API tests for both settings | Browser test of the plan card
- **Files likely affected:** `packages/core/src/billing/*`, `apps/api/src/billing/*`, `apps/web/src/app/(app)/onboarding/**`
- **Why this model:** Small check on finished entitlement code; reviewed because it gates money and access.

### T-872 — See where visitors stop

- **Model:** Sonnet 5.5 · **Size:** M · **Priority:** HIGH · **Lane:** I (Inbox & insights)
- **Depends on:** T-867, T-869
- **Blocked by decisions:** —
- **Hot files / collision group:** `apps/admin/funnel`
- **Delivers:** Counts and times for each step of doc 21 section 1: page opened, first message, first count, questions answered or skipped, resume added, account made, each card done, pipeline started, first application prepared. First-party events with a closed list of names and no content, facts, address or cookie value in them. An operator page with the steps by day and by device, the times against the targets in doc 21, model cost per visitor and per new account, and how often the rules-only mode was used. Alarms when the guest budget passes 80% and when the step from message to count drops sharply.
- **Acceptance criteria:** (1) Every step in doc 21 section 1 has an event, and an unknown event name or field is refused (2) No event can be tied to a person or a guest row (schema test) (3) The page shows time to first count and time to start at the median and p90, and cost per new account (4) Both alarms fire in a test
- **Tests:** Contract test | Alarm tests | Operator page authorization test
- **Files likely affected:** `packages/contracts/src/client-events.ts`, `apps/web/src/lib/*`, `apps/admin/src/routes/*`, `infra/src/constructs/observability.ts`
- **Why this model:** Known patterns (T-817, T-936) with a closed schema.
- **Unblocks:** T-874

### T-873 — The same start in the phone app

- **Model:** Sonnet 5.5 · **Size:** M · **Priority:** MEDIUM · **Lane:** U (User-facing UI)
- **Depends on:** T-870
- **Blocked by decisions:** —
- **Hot files / collision group:** `apps/mobile/onboarding`
- **Delivers:** The conversation on the phone, on the shared client code of T-867 and T-870, as the first thing a new person sees after sign-in, in front of the screens that T-925 has built. The app asks the AI question before the first message (Apple guideline 5.1.2) and starts signed in; a person who began on the website finds their facts there. Accessible with VoiceOver and TalkBack. The split with T-925: T-925 builds the full step-by-step first run and lands first; this item adds the conversation, opens T-925's screens for each card, and leaves the step list as the way to resume. T-942 and T-943 wait for T-925 and not for this item.
- **Acceptance criteria:** (1) A new person in the app gets a count after the AI question and one message (2) A start begun on the web and claimed there goes on in the app at the same card (3) Self-ID cards follow the phone's S3 screen rules (T-911) (4) Every acceptance test of T-925 still passes (5) Parity rows are done
- **Tests:** jest-expo screen tests | Emulator journey | Parity check
- **Files likely affected:** `apps/mobile/src/**`, `packages/app-client/src/start/*`, `docs/plan/mobile/parity-status/*`
- **Why this model:** Screens on shared, finished logic.

### T-874 — Exit gate: a stranger starts applying in one sitting

- **Model:** Opus 5.5 · **Size:** M · **Priority:** HIGH · **Lane:** U (User-facing UI)
- **Depends on:** T-828, T-834, T-870, T-872
- **Blocked by decisions:** —
- **Hot files / collision group:** `tools/journeys`
- **Delivers:** Proves the wave and opens the page (doc 21 section 10). Full journeys against the fixtures: a stranger with a resume, one without, a student, a person who needs sponsorship, a person who says no to AI, a person with an account already, and a screen reader user. An abuse rehearsal: scripted visitors from many addresses, hostile messages, attempts to copy the job list, planted cookies. A runbook to turn `start_chat` on and off. The wording for counsel (consent line, software notice, eligibility questions) goes in docs/legal/review.json.
- **Acceptance criteria:** (1) Each journey passes in the system test within its step budget, and the first reaches 'Autopilot is on' with no fact typed twice (2) In the rehearsal guest spending never passes the daily budget, signed-in people see no slowdown beyond their route budgets, and scripted visitors who change facts by message, answer, panel and form stay inside the count and job limits of T-863, per guest and per address (3) Counts shown on the page equal the search results the same person gets after sign-up, on the same data (4) The flag cannot be turned on in prod while a condition in doc 21 section 10 is unmet (test)
- **Tests:** System journeys | Abuse rehearsal script | Flag guard test
- **Files likely affected:** `tools/system-test/**`, `tools/load/start-abuse.ts`, `docs/runbooks/start-chat.md`, `docs/legal/review.json`
- **Why this model:** Decides whether strangers may use it; needs adversarial judgement.
