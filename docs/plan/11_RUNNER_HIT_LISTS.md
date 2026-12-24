# 11 — Runner hit lists (BF Xcape-style parallel execution)

Nine runners work through the whole roadmap in parallel: **three Opus 5.5 builders (O1–O3), five Sonnet 5.5 builders (S1–S5), and one Opus 5.5 watchdog (W)**. Each builder owns an ordered hit list computed from the dependency graph by `tools/lanes.py` (W0 first, then critical items and longest remaining path, with hot-area affinity so a runner keeps touching the same code). Design→impl items are split: the Opus design half (`T-xxx-design`, which writes `docs/design/T-xxx.md`) sits on an Opus list; the Sonnet implementation half sits on a Sonnet list and waits for it.

In flight when this was computed (excluded from lists, but still dependencies): T-001, T-002, T-005, T-007. Simulated finish: 41 size-units (S=1, M=2, L=3, XL=5) against a critical path of about 34, so the lanes run close to the best the dependency graph allows.

## Runner protocol (every builder)

1. Work your list **top to bottom**. For the next task, check its dependencies are merged on `main` (`git fetch origin main --depth=50` then `git log origin/main --oneline | grep 'T-xxx:'`). A `-design` dependency is met when `docs/design/T-xxx.md` exists on main.
2. If a task isn't ready, **skip ahead** to the next ready task in your list and come back later. If nothing in your list is ready, `sleep 600`, fetch, and check again. After 6 empty checks in a row, post `BLOCKED: waiting on <ids>` in your thread and keep checking every 10 minutes.
3. Build the task exactly as its block in doc 08 says; acceptance criteria and tests are the definition of done. For a `-design` task, write only `docs/design/T-xxx.md` (types, interfaces, edge cases, pending test names).
4. Branch `t-xxx-short-name` from the latest main, commit as `T-xxx: summary`, open a PR, then follow the merge rule below. Never force-push main.
5. Post one line in your thread per merged task: `DONE T-xxx (PR #n)`. Post `HEARTBEAT <task>` at least every 30 minutes while working, so the watchdog can tell slow from stalled.
6. If the code contradicts the block, or the same acceptance check fails twice, post `ESCALATE T-xxx: reason` and move on to the next ready task.
7. Before editing a hot area (doc 10 §3), check open PRs for it; if another runner holds it, take a different ready task first.

## Merge rule (D-22, chosen by cole 2026-12-19: auto-merge when checks pass)

- When a PR is done, the runner runs `pnpm merge:prep --queue` and moves on. The merge queue lands it (docs/runbooks/merge-queue.md); nobody merges by hand or renumbers a migration.
- PRs for items marked "Opus review" in doc 08, and any PR touching an invariant carrier (doc 09 §3), also need the watchdog's approving review before merge. So does any change the test lock holds, with the line `Test changes: approved`. An odd-numbered PR also needs the second reviewer's (`Second Opus review: APPROVED at <sha>`).
- Until CI exists (T-003 merged), "checks pass" means the runner ran `pnpm verify` and the task's tests and pasted the result in the PR.
- cole reviews after the fact; any merge can be reverted with a `T-xxx: revert` PR.
- Pure `-design` PRs (docs only) merge without review.

## Watchdog (W, Opus 5.5, every 20 minutes)

Each run: (1) list open PRs and the last 30 commits on main; (2) read each runner thread's latest lines; (3) a runner with no HEARTBEAT or DONE for 45 minutes and no PR activity is **stalled**: nudge it once; if still silent at the next run, ask the coordinator to restart that lane from its first unmerged task; (4) review every open PR that needs an Opus review (diff + item block only) and approve or request changes; (5) if a runner reports BLOCKED but its dependencies are merged, tell it to re-check; (6) post one status line: merged count, current task per runner, blocked tasks, escalations. Escalations go to cole only if they need a product decision. The watchdog writes no feature code.

## Hit lists


### O1 — Opus builder 1 (Opus 5.5, 12 tasks, load 20)

| # | Task | Title | Size | Waits on |
|---|---|---|---|---|
| 1 | T-006 | Infrastructure as code skeleton | L | T-002 |
| 2 | T-105-design | DESIGN: Audit log, tracing and redacting logger | S | T-101 |
| 3 | T-107 | Application state machine and durable workflows | L | T-101, T-105 |
| 4 | T-301 | Source connector framework and URL resolver | M | T-107, T-101 |
| 5 | T-203-design | DESIGN: Resume ingestion into experience facts | S | T-106, T-109 |
| 6 | T-306-design | DESIGN: Job normalization and enrichment | S | T-302, T-106, T-201 |
| 7 | T-401 | Tailoring pipeline with provenance validator | L | T-203, T-209, T-306 |
| 8 | T-404-design | DESIGN: Form answer resolution and free-text answers | S | T-205, T-401, T-202 |
| 9 | T-310 | Lane policy engine (Auto / One-tap / Manual) | M | T-205, T-309 |
| 10 | T-408-design | DESIGN: Browser extension (fill, review, user submits, save job) | S | T-405, T-103 |
| 11 | T-602-design | DESIGN: Voice practice mode with STAR feedback | S | T-601, T-109 |
| 12 | T-604-design | DESIGN: Outreach agent for top prospects | S | T-607, T-309 |

### O2 — Opus builder 2 (Opus 5.5, 13 tasks, load 27)

| # | Task | Title | Size | Waits on |
|---|---|---|---|---|
| 1 | T-008 | Real-employer submission guard | S | T-002 |
| 2 | T-101 | Core data model, migrations and RLS policies | L | T-002, T-005 |
| 3 | T-102 | Request-scoped tenant isolation harness and drift test | M | T-101 |
| 4 | T-104 | Field-level encryption and key management | M | T-101, T-102, T-006 |
| 5 | T-108-design | DESIGN: API service skeleton and typed client | S | T-002 |
| 6 | T-103-design | DESIGN: Authentication, sessions and step-up MFA | S | T-101, T-102, T-108 |
| 7 | T-113-design | DESIGN: LLM evaluation harness | S | T-106 |
| 8 | T-502 | Email classifier and evaluation set | L | T-106, T-113 |
| 9 | T-504 | Gmail OAuth (gmail.modify) integration from day one | L | T-502, T-104, T-103 |
| 10 | T-405 | ATS adapter framework and Greenhouse adapter | XL | T-007, T-008, T-404, T-107 |
| 11 | T-601-design | DESIGN: Interview prep pack | S | T-506, T-401 |
| 12 | T-409 | Auto lane cloud runner (off by default) | L | T-405, T-310, T-006 |
| 13 | T-512-design | DESIGN: Support console with consented, audited access | S | T-103, T-105 |

### O3 — Opus builder 3 (Opus 5.5, 12 tasks, load 21)

| # | Task | Title | Size | Waits on |
|---|---|---|---|---|
| 1 | T-003-design | DESIGN: CI pipeline and security gates | S | T-002 |
| 2 | T-106 | LLM gateway | L | T-101, T-105 |
| 3 | T-205 | Question Intent Library | L | T-101, T-106 |
| 4 | T-202-design | DESIGN: Profiles (personas) with inheritance | S | T-101, T-102, T-108 |
| 5 | T-309 | Fit scoring and application strength | L | T-308, T-202, T-204 |
| 6 | T-607 | Agent runner and guardrails | M | T-107, T-106 |
| 7 | T-513 | Google OAuth verification and CASA assessment | M | T-504, T-005, T-006 |
| 8 | T-507-design | DESIGN: Outcome analytics and strategy recommendations | S | T-411, T-502 |
| 9 | T-210-design | DESIGN: Data export and account deletion | S | T-104, T-105 |
| 10 | T-508-design | DESIGN: Billing, plans and usage metering | S | T-103, T-311 |
| 11 | T-503-design | DESIGN: User-owned Apps Script triage (deferred; only if OAuth approval stalls) | S | T-502, T-501 |
| 12 | T-510 | Launch security and compliance gate | M | T-408, T-504, T-513, T-508, T-210 |

### S1 — Sonnet builder 1 (Sonnet 5.5, 10 tasks, load 22)

| # | Task | Title | Size | Waits on |
|---|---|---|---|---|
| 1 | T-003 | CI pipeline and security gates | M | T-003-design, T-002 |
| 2 | T-105 | Audit log, tracing and redacting logger | M | T-105-design, T-101 |
| 3 | T-302 | Greenhouse, Lever and Ashby board connectors | M | T-301 |
| 4 | T-203 | Resume ingestion into experience facts | L | T-203-design, T-106, T-109 |
| 5 | T-404 | Form answer resolution and free-text answers | M | T-404-design, T-205, T-401, T-202 |
| 6 | T-408 | Browser extension (fill, review, user submits, save job) | L | T-408-design, T-405, T-103 |
| 7 | T-303 | SmartRecruiters, Recruitee and Workable connectors | M | T-301 |
| 8 | T-403 | Cover letters | M | T-401 |
| 9 | T-509 | Notifications | M | T-107 |
| 10 | T-603 | Follow-up agent | M | T-607, T-506 |

### S2 — Sonnet builder 2 (Sonnet 5.5, 11 tasks, load 23)

| # | Task | Title | Size | Waits on |
|---|---|---|---|---|
| 1 | T-004 | Cloud session environment and setup script | S | T-002 |
| 2 | T-108 | API service skeleton and typed client | M | T-108-design, T-002 |
| 3 | T-109 | File storage service with malware scanning | M | T-104, T-108 |
| 4 | T-306 | Job normalization and enrichment | L | T-306-design, T-302, T-106, T-201 |
| 5 | T-402 | Resume renderer (PDF and DOCX) | M | T-401 |
| 6 | T-411 | Application snapshots and artifact history | M | T-107, T-402 |
| 7 | T-601 | Interview prep pack | L | T-601-design, T-506, T-401 |
| 8 | T-304 | Company registry, seeding and board health | M | T-301 |
| 9 | T-406 | Lever adapter | M | T-405 |
| 10 | T-511 | Today (home) action dashboard | M | T-505, T-507 |
| 11 | T-604 | Outreach agent for top prospects | M | T-604-design, T-607, T-309 |

### S3 — Sonnet builder 3 (Sonnet 5.5, 10 tasks, load 21)

| # | Task | Title | Size | Waits on |
|---|---|---|---|---|
| 1 | T-201 | Pre-seeded title catalog | M | T-101 |
| 2 | T-103 | Authentication, sessions and step-up MFA | L | T-103-design, T-101, T-102, T-108 |
| 3 | T-110 | Web app shell and design system | M | T-108 |
| 4 | T-308 | Embeddings and vector index | S | T-106, T-306 |
| 5 | T-505 | Applications pipeline dashboard | M | T-411, T-110 |
| 6 | T-506 | Interview action queue | M | T-502, T-504, T-505 |
| 7 | T-508 | Billing, plans and usage metering | M | T-508-design, T-103, T-311 |
| 8 | T-602 | Voice practice mode with STAR feedback | L | T-602-design, T-601, T-109 |
| 9 | T-410 | Needs-you queue | M | T-404, T-107 |
| 10 | T-606 | Content agent (LinkedIn and blog drafts) | M | T-607 |

### S4 — Sonnet builder 4 (Sonnet 5.5, 11 tasks, load 21)

| # | Task | Title | Size | Waits on |
|---|---|---|---|---|
| 1 | T-209 | Voice profile and banned phrases | S | T-106 |
| 2 | T-113 | LLM evaluation harness | M | T-113-design, T-106 |
| 3 | T-204 | Targets and preferences | M | T-202 |
| 4 | T-311 | Ranked queue and caps | M | T-310 |
| 5 | T-507 | Outcome analytics and strategy recommendations | L | T-507-design, T-411, T-502 |
| 6 | T-503 | User-owned Apps Script triage (deferred; only if OAuth approval stalls) | L | T-503-design, T-502, T-501 |
| 7 | T-305 | Aggregator connectors (licence-gated) | M | T-301 |
| 8 | T-407 | Ashby adapter | M | T-405 |
| 9 | T-512 | Support console with consented, audited access | M | T-512-design, T-103, T-105 |
| 10 | T-111 | Typed config and feature flags | S | T-101 |
| 11 | T-112 | Observability wiring, dashboards and alerts | S | T-105, T-006 |

### S5 — Sonnet builder 5 (Sonnet 5.5, 10 tasks, load 21)

| # | Task | Title | Size | Waits on |
|---|---|---|---|---|
| 1 | T-202 | Profiles (personas) with inheritance | M | T-202-design, T-101, T-102, T-108 |
| 2 | T-501 | Plus-address and Gmail filter generator (fallback for users who decline Gmail access) | M | T-202 |
| 3 | T-206 | Universal answer bank (standard questions) | M | T-205, T-104 |
| 4 | T-207 | Title-family question packs | M | T-205, T-201 |
| 5 | T-210 | Data export and account deletion | M | T-210-design, T-104, T-105 |
| 6 | T-208 | Onboarding flow | L | T-201, T-202, T-203, T-204, T-206, T-207, T-103 |
| 7 | T-307 | Dedupe, freshness and ghost-job heuristics | M | T-306 |
| 8 | T-312 | Jobs feed UI with lanes | M | T-311, T-110 |
| 9 | T-412 | Review and approve screen | M | T-401, T-404, T-110 |
| 10 | T-605 | Portfolio / personal site generator | M | T-607, T-203 |

## Runner start prompt

```text
You are runner {LANE} ({MODEL}) on Autopilot, repo coleseph/autopilot. You work through your entire hit list, not one item.

Read once: CLAUDE.md (if present), docs/plan/11_RUNNER_HIT_LISTS.md (your list under "### {LANE}", the runner protocol and the merge rule), docs/plan/06_ENGINEERING_STANDARDS.md, docs/plan/05_SECURITY_MODEL.md. For each task read only its block in docs/plan/08_IMPLEMENTATION_ROADMAP.md, the ADRs and docs/design files it cites, and the code it names.

Loop: pick the first ready task in your list (dependencies merged on main), build it to its acceptance criteria with tests, open a PR 'T-xxx: summary', merge per the merge rule, post 'DONE T-xxx (PR #n)', continue. Post 'HEARTBEAT <task>' every 30 minutes. If nothing is ready, sleep 600 and re-check. Stop only when every task in your list is merged, then post 'LANE COMPLETE'.

Never submit to a real employer, never touch a CAPTCHA or bot challenge, never call a model SDK outside packages/llm-gateway, never write applications.state outside the state machine, never add a user table without RLS. If the code contradicts a block or a check fails twice, post 'ESCALATE T-xxx: reason' and move on.
```

Watchdog prompt: "You are the Autopilot watchdog (Opus 5.5) for repo coleseph/autopilot. Every 20 minutes, follow the Watchdog section of docs/plan/11_RUNNER_HIT_LISTS.md. You review and coordinate; you write no feature code."
