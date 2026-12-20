# 12 — Audit 1 findings (whole codebase, 2026-12-19)

**Item:** T-700 (the audit itself). **Auditor:** Claude Fable 5.2, at commit `b319513` on main (207 commits, about 100,000 lines of source and 71,000 lines of tests). **Scope:** every app and package, infra, CI and the plan itself, looking for security shortcomings, bugs, technical debt, infrastructure that will not scale, UI and UX problems, and causes of latency. **Output:** 25 findings (F-01 to F-25) and the 29 W7 items in doc 08 that close them (T-701 to T-729). Hit lists are in doc 13.

**How it was done.** Read the request path end to end (API skeleton, route wrapper, auth, tenant transactions), the worker runtime (outbox, scheduler, workflows), the gateway, discovery, matching, the extension, infra constructs and CI; searched the whole tree for callers of every exported factory and job; compared the route contracts with what the web app calls; ran the web app with its fixture sources and looked at the screens at desktop and phone widths. Nothing was deployed and no load was applied, so every latency and capacity statement below is from reading the code, not from measurement (T-729 produces the measurements).

## 1. The headline

**The parts are well built and well tested, but the product has never run as a whole.** Package-level quality is high: default-deny routing with a contract per route, RLS with audited system scopes, strict schemas at every boundary, a provenance validator, a careful extension, cdk-nag clean infra, and almost no lint suppressions or TODOs. What is missing is the last mile that joins the parts:

- no process can start with real dependencies (F-01) and nothing is deployable (F-02);
- nothing schedules discovery, enrichment, embedding, deduplication or any other recurring job (F-03);
- accepted applications are never drafted (F-04) and matching is never triggered (F-05);
- the web app cannot list applications (F-07) or approve one (F-08), and seven of eleven navigation sections are placeholders (F-20);
- the Auto lane runner (T-409) was never built: only its design merged (#121).

Because each package was verified alone against fixtures, none of this fails a test today. T-728 adds the test that would have caught it.

## 2. Findings

Severity: **Critical** blocks the product from working or is a security control that fails in production; **High** is a real defect or a limit hit early; **Medium** is debt or polish with a clear cost.

### Make it run

| ID | Severity | Finding | Evidence | Item |
|---|---|---|---|---|
| F-01 | Critical | No composition root. `start(deps)` and the worker `main(build)` have no callers; every `create*Service` factory in `apps/api` is referenced only by tests. | `apps/api/src/server.ts:8`, `apps/workers/src/runtime/main.ts:25`; repo-wide caller search | T-701 |
| F-02 | Critical | Nothing is deployable: no Dockerfiles (except the resume sandbox), no ECR, task definitions, services, web hosting, staging environment or app deploy workflow; the ALB listener returns a fixed 503. | `infra/src/constructs/compute.ts:64`, `infra/src/constructs/edge.ts` (fixedResponse 503), `.github/workflows/` | T-702 |
| F-03 | Critical | No scheduler for recurring work. Only two privacy jobs are scheduled; `runDiscovery`, `runEnrichPass`, `runEmbedJobsPass`, `runDedupePass`, `runHealthPass`, `flushDeferred`, `sendDigest`, `pollGmail`, Gmail watch renewal, `reconcileBilling` and the meter report are never called. The existing loop has no lock, so two tasks run a job twice. | `apps/workers/src/runtime/compose.ts` (`workerScheduledJobs`), `apps/workers/src/workflows/scheduled.ts` | T-703 |
| F-04 | Critical | `workflow.draft` has no consumer, so an accepted application stays `queued` forever. The tailor, cover, answers and render steps exist with no orchestrator. | `apps/workers/src/runtime/compose.ts:40` (UNCONSUMED_TOPICS), `packages/core/src/state-machine/transition.ts:117` | T-704 |
| F-05 | Critical | `enqueueMatchRefresh` has no caller: the match workflow never starts and every queue is empty. | `packages/db/src/match-repo.ts:389` | T-705 |
| F-06 | High | Postings are never closed when they leave a board. `closed_at` is only cleared on upsert and set by dedupe, so users are offered dead jobs and the jobs table and vector index grow without bound. | `packages/db/src/discovery.ts:163`, `packages/db/src/dedupe.ts:19` | T-706 |
| F-07 | Critical | `GET /v1/applications` and `GET /v1/applications/:id` do not exist; the production pipeline source rejects, so Applications, application detail and three Today sections show an error. | `apps/web/src/pipeline/source.ts`, `packages/contracts/src/routes/applications.ts` | T-707 |
| F-08 | Critical | Review edit, approve cover template, approve and skip all reject as unavailable; a user cannot approve an application. | `apps/web/src/review/api-source.ts:37` | T-708 |
| F-24 | Critical | No test exercises the journey across processes, which is why F-01 to F-08 are invisible to CI. | test inventory (`*.e2e.test.ts`, `*.int.test.ts`) | T-728 |

### Security and reliability

| ID | Severity | Finding | Evidence | Item |
|---|---|---|---|---|
| F-09 | Critical | Auth state and rate limits are per process. The only `KvStore` is in memory and `@fastify/rate-limit` uses its in-memory default. With two API tasks: pairing codes fail across tasks, a revoked extension device keeps working on other tasks until their 30-second activity cache expires, lockouts and every route limit multiply by the task count, and a restart clears them. | `apps/api/src/auth/kv.ts`, `apps/api/src/app.ts` (`rateLimit` registration), `apps/api/src/auth/extension-tokens.ts` | T-709 |
| F-10 | High | (a) No `unhandledRejection` or `uncaughtException` handlers. (b) `void s.audit.record(...)` with no catch: a database error while auditing an expired session terminates the API process. (c) That audit row takes its trace id from the client's `x-request-id`, which the server otherwise ignores. (d) `runDrainLoop` leaks one abort listener per idle pass. (e) Shutdown always waits 25 s. | `apps/api/src/auth/principal.ts:40-44`, `apps/workers/src/runtime/start.ts` (`runDrainLoop`), `apps/api/src/server.ts` | T-710 |
| F-11 | High | Outbox dispatcher: handler failures are swallowed by a bare `catch {}` (no log, metric or stored error) and dead rows are invisible; messages run one at a time, so one slow send delays every topic and a batch can outlive its lease; each idle poll writes two rows to append-only `audit_events` (about 86,000 a day per worker). | `apps/workers/src/workflows/dispatcher.ts` (`drainOutboxOnce`), `packages/db/src/tx.ts` (`withSystemTx`) | T-711 |
| F-12 | High | Gateway budgets are check-then-call with no reservation, so concurrent calls overshoot the cap; route spend and the response cache are in process memory; every transport error is `transport_failed`, so a 400 is retried like a 429 and there is no breaker. | `packages/llm-gateway/src/gateway.ts` (`checkBudget`), `budget.ts` (`createMemoryRouteSpend`), `anthropic-transport.ts` | T-712 |
| F-16 | Medium | File completion buffers the whole upload in API memory, scans inline and re-uploads the bytes; abandoned uploads stay pending with no sweep. | `apps/api/src/files/service.ts` (`complete`) | T-716 |
| F-17 | High | Notifications cannot be delivered: no email or push sender, no SES identity, no preferences or push-subscription route or screen. | `apps/workers/src/notify/senders.ts`, route inventory | T-717 |
| F-18 | High | No application metrics, dashboards for the app, SLOs or worker health endpoint; traces and logs only. | `packages/observability/src/` | T-718 |
| F-22 | Medium | The extension ignores application forms embedded in iframes on company career pages (`all_frames: false`), and tokens in `storage.session` mean pairing again after every browser restart. | `apps/extension/src/manifest.ts`, `apps/extension/src/background/tokens.ts` | T-726 |

### Scale, cost and latency

| ID | Severity | Finding | Evidence | Item |
|---|---|---|---|---|
| F-13 | High | Enrichment makes two model calls per posting, both sending the full description, for every job discovered whether or not anyone targets it; the default route budget then caps throughput well below a realistic backlog. | `apps/workers/src/enrich/pass.ts` (`callModel`), `packages/llm-gateway/src/budget.ts` | T-713 |
| F-14 | High | Politeness limits are per process (N workers multiply the rate against one ATS host; one worker tops out near 3,600 boards an hour per host); every board refreshes hourly; Greenhouse and SmartRecruiters refetch every posting's detail each time; discovery, match and embedding writes are one statement per row. | `packages/sources/src/core/politeness.ts`, `scheduler.ts`, `packages/db/src/discovery.ts:133`, `match-repo.ts:325`, `vector.ts` (`upsertJobEmbeddings`) | T-714 |
| F-15 | Medium | Hot queries lack composite indexes (title recall sorts after a single-column index; queue list runs a correlated subquery over up to 500 rows per request); every user transaction spends two setup round trips. The 500,000-job benchmark (CO-5) has never run. | `packages/db/src/match-repo.ts:186`, `queue.ts` (`loadQueueCandidates`), `tx.ts` (`withUserTx`) | T-715 |
| F-21 | Medium | Web pages await API calls in series, nothing streams, the session is looked up again in every action, and the cookie-forwarding block is copied into 16 files. | `apps/web/src/app/(app)/page.tsx`, repo search for `cookieHeader: jar` | T-725 |
| F-25 | Medium | No load tests or capacity numbers; pool sizes, task counts and instance classes are untested, and one database carries OLTP, vectors, the workflow engine and the outbox. | `infra/src/config.ts`, `packages/db/src/client.ts` | T-729 |

### UI and UX

| ID | Severity | Finding | Evidence | Item |
|---|---|---|---|---|
| F-19 | High | The interface is functional but unfinished: a seven-component kit and 248 lines of CSS, a pipeline "board" that is a vertical list, browser-default filters, a misaligned answers table, view switches shown as bullet links, no account identity in the shell, full-page redirects with query-string banners for every form result, and on a phone the navigation fills the first screen. | screenshots of the fixture build at 1280 and 390 px; `packages/ui/src/` | T-719, T-720 |
| F-20 | High | Profiles, Experience, Answers, Inbox, Insights, Agents and Settings are placeholder pages although their APIs exist; only Support access is built under Settings. The Today insight card has no production source. | `apps/web/src/app/(app)/[section]/page.tsx`, `apps/web/src/today/insight.ts` | T-721, T-722, T-723, T-724 |

### Debt

| ID | Severity | Finding | Evidence | Item |
|---|---|---|---|---|
| F-23 | Medium | Broken drizzle snapshot chain (19 snapshots for 40 migrations) and no schema-versus-database drift test; a committed `__pycache__` that changes on every generator run; unbounded list routes; test fixtures imported into the production web bundle; no tool that reports which roadmap items actually merged (how T-409 was missed). | `packages/db/migrations/meta/`, `docs/plan/tools/__pycache__/`, `apps/web/src/instrumentation.ts` | T-727 |

## 3. Already tracked elsewhere (no new item)

- **T-409, Auto lane cloud runner:** build still open; it is on the W7 hit lists (doc 13). `workflow.submit` stays unconsumed until it lands.
- **Launch-gate carry-overs** CO-3 to CO-15 and gates G1 to G10 (`docs/security/launch-gate.md`): real-tenant WorkOS test, branch protection, selector verification against real pages, CASA, legal review, pen test, restore drill. T-702 closes CO-10 and T-715 covers CO-5.
- **T-605b, compose site publishing (follow-up, not counted in the item total):** T-701 part 1e found that nothing composes the T-605 site generator: no sites bucket on its separate domain, no `SitePublisher` adapter, no publish route or workflow, nothing writes `portfolio_sites`, and the link blocklist (`createHostBlocklist`) has no feed. It is listed in `KNOWN_GAPS` in `tools/ci/dead-factories.ts`. Until it lands, the `site.unpublish` deletion hook fails closed if a published site exists.
- **Needs cole** (unchanged): AWS account, Stripe account and keys, Google verification, Chrome Web Store account, domain.

## 4. What the audit found in good shape

Route registration (`defineRoute`) enforces authentication, CSRF, strict schemas, ownership and response stripping in one place. Tenant isolation is by RLS with role switching and audited system scopes. The SSRF-safe fetcher resolves and pins addresses and caps bytes on the wire. The extension never submits, validates every message and keeps hosts on an allow-list. The gateway is the only path to a model, with replay fixtures and a ledger. Infra passes cdk-nag with the data key isolated to the privacy worker role. These are why the W7 items are mostly wiring, scale and interface work and not rewrites.

## 5. Model assignment for W7

Same rule as doc 09: by ambiguity, blast radius and correctness risk. **Opus 5.5 (7):** T-701, T-703, T-704, T-709, T-711, T-712, T-728. **Opus design then Sonnet build (10):** T-702, T-705, T-708, T-713, T-714, T-716, T-717, T-718, T-719, T-726. **Sonnet 5.5 (12):** T-706, T-707, T-710, T-715, T-720 to T-725, T-727, T-729; of these T-706, T-710, T-715 and T-727 take an Opus review because they edit an invariant carrier.

Two decisions are recorded as proposed in doc 03: **D-23** (shared store: ElastiCache Serverless for Valkey recommended) and **D-24** (extension pairing after a restart: keep session-only tokens with one-click re-pair recommended).
