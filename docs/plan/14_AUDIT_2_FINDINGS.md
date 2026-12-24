# 14 — Audit 2 findings (whole codebase, 2026-12-24)

**Item:** T-800 (the audit itself). **Auditor:** Claude Fable 5.2, at commit `faccaed` on main (464 commits, about 156,000 lines of source and 97,000 lines of tests). **Scope:** every app and package, infra, CI and the plan, looking for gaps in security, performance, technical debt, traceability, unit testability and regression testing. **Output:** 20 findings (F-26 to F-45, continuing doc 12's numbering) and the 19 W8 items in doc 08 that close them (T-801 to T-819). Hit lists are in doc 15.

**How it was done.** Unlike audit 1, most of this one was measured, not read:

- ran the exact unit command CI runs (6,765 tests pass) and found it collects no coverage, then measured coverage with a temporary provider: the unit project alone, and the integration project (1,504 tests pass) against a local Postgres 16 with pgvector and a Valkey-compatible store;
- migrated a database from empty and queried the catalog for tables without row security, definer functions without a pinned search path, grants, and foreign keys without an index;
- wrote two throwaway probes against the real route table and limiter (results under F-26 and F-27; the probes were deleted);
- searched the tree for trace-id handling, optional dependencies no composition root supplies, concurrent queries on one transaction, sleeps in tests, lint suppressions and duplicate code (jscpd);
- read the request path from the browser through the web server to the API, the CI workflows and the check results of the 30 most recently merged PRs.

Nothing was deployed. Statements about production behaviour come from the code and the probes, not from a running environment.

## 1. The headline

**Audit 1 found parts that had never run together. They now do, for one user on one path. Audit 2 finds that the checks around that path are thinner than they look, and that two limits will fail the first time real people use the product.**

- A signed-in person who loads more than ten pages or actions in a minute is sent back to sign in (F-26), and all visitors share one address as far as the API can tell, so the whole product gets about ten sign-in starts a minute per web task and one person's failed callbacks lock sign-in for everyone (F-27). Both are green in every test because every test is one user making a few requests.
- CI asks for coverage and gets none (F-35); the browser and system tests are not part of the merge gate (F-36); there is one system journey (F-37); 321 acceptance criteria have no machine-checked link to a test (F-38).
- An action cannot be followed end to end: half the outbox publishers drop the trace, key state changes are stored with no trace id (F-42), and the web tier has no logs, metrics or alarms of its own (F-43).

The code itself remains in good shape (section 4): this audit found no injection, no tenant-isolation hole and no secret in the tree.

## 2. Findings

Severity: **Critical** breaks the product for real users or is a security control that fails in production; **High** is a real defect, a missing control or a gap that hides defects; **Medium** is debt or polish with a clear cost.

### Security and correctness

| ID | Severity | Finding | Evidence | Item |
|---|---|---|---|---|
| F-26 | Critical | Session lookup is rate limited like a credential route. `GET /v1/auth/me` is in the `auth` class (10 a minute per user); the web server calls it for every page render and server action; any failure, a 429 included, is treated as signed out and redirects to /login. | Probe on the real limiter: lookups 1 to 10 return 200, 11 to 14 return 429. `packages/contracts/src/routes/auth.ts` (`authMe`, `rateLimit: 'auth'`), `apps/api/src/routing/defineRoute.ts` (`RATE_LIMITS.auth`), `apps/web/src/lib/api-session.ts` (`fetchSession`), `apps/web/src/lib/session.ts` | T-801 |
| F-27 | Critical | The API sees the web server's address, not the visitor's. The web calls the API over Service Connect and forwards only cookies; only the unsubscribe calls forward the client address. Anonymous limits (`ip:` key) and the callback-failure lockout are therefore shared by every visitor behind a web task, and audit `ip_hash`, the new-device signal and the address passed to the identity provider are the web task's. | Probe: the 10th sign-in start from one address returns 429. `apps/web/src/lib/auth-flow.ts` (`startSignIn`, `completeSignIn` send cookies only), `apps/web/src/lib/notify-api.ts` (`clientIpOf`, used by two callers), `apps/api/src/routes/auth.ts` (`RULES.callbackFailure` keyed on `ctx.ip`), `infra/src/constructs/service-env.ts` (`API_INTERNAL_ORIGIN`, `TRUST_PROXY_HOPS: '1'`) | T-802 |
| F-28 | High | A deletion request does not revoke sessions, although the T-210 design says it does in the same request. The privacy service calls an optional `revokeSessions` that the composition root never supplies. The same optional-hook pattern leaves three billing signals unreported. | `apps/api/src/privacy/service.ts:153`, `apps/api/src/compose.ts:405` and the TODO at :337, `docs/design/T-210.md` (immediate effects); `apps/workers/src/billing/reconcile.ts:89,98`, `billing/meter.ts:134` | T-803 |
| F-29 | Medium | The web app sends no Strict-Transport-Security header (the API and admin do), and the CSP has no reporting endpoint, so violations in production are invisible. | `apps/web/src/lib/csp.ts` (`securityHeaders`, `buildCsp`), `apps/web/src/proxy.ts`; no response-headers policy in `infra/src` | T-804 |
| F-30 | Medium | `companies.added_by_user_id` is readable by every signed-in user: the app role has table-level SELECT on the shared `companies` table and no column restriction. | catalog query on a migrated database (`information_schema.column_privileges`) | T-806 |

### Performance and reliability

| ID | Severity | Finding | Evidence | Item |
|---|---|---|---|---|
| F-31 | High | 45 foreign keys have no index that starts with their columns. The costly ones are `matches.job_id` (matches grows as users times jobs; closing or purging a job and any per-job lookup scans it), `applications.match_id` and `profile_id`, `auto_attempts.user_id` (cascade on account deletion), and the `application_id` columns of `outcome_facts`, `interview_items`, `prep_packs` and `attempt_traces`. | catalog query on a migrated database; `pg_indexes` for `matches`, `applications`, `auto_attempts` | T-806 |
| F-32 | Medium | The connection pool has no acquire timeout, so with the pool exhausted a request waits until the 30 s request timeout instead of failing fast; the worker and privacy logins have no statement timeout (the app, support, ops and break-glass logins do). | `packages/db/src/client.ts` (`createPool`), `packages/db/migrations/0057_t702_login_roles.sql` | T-806 |
| F-33 | Medium | Five places start several queries at once on one transaction client. node-postgres queues them, so nothing is gained, the integration run prints a deprecation warning, and pg 9 removes the behaviour. | `apps/api/src/insights/service.ts:76`, `practice/service.ts:108`, `profiles/resolved.ts:63`, `profiles/service.ts:70,261`; warning in the integration log | T-807 |
| F-34 | Medium | The web app has no performance budget: nothing limits the JavaScript a route ships or the API calls a server render makes, and nothing measures a phone on a slow connection. The API and database have budgets (T-729, T-715). | no size or timing check under `apps/web`, `tools` or `.github` | T-813 |

### Unit testing and regression

| ID | Severity | Finding | Evidence | Item |
|---|---|---|---|---|
| F-35 | High | Coverage is not measured. CI runs `pnpm test -- --coverage` with no coverage provider installed and the flag after `--`; the job prints no coverage and enforces no floor. Measured here: section 3. | `.github/workflows/ci.yml:86`, `package.json` (`test` script), no `@vitest/coverage-*` in the lockfile; run log | T-808 |
| F-36 | High | The merge gate does not include the browser or system tests. `ci-ok` needs 13 jobs, not `fixtures-e2e` (33 browser test files) and not the `system` workflow. Main is unprotected (CO-4), so the gate is a habit: the 30 most recent merges were green, but nothing enforces it. Nightly system and load failures only show on the Actions tab. | `.github/workflows/ci.yml` (`ci-ok.needs`), `system.yml`, `nightly-load.yml`; branch protection API returns 404 | T-809 |
| F-37 | High | There is one system journey, for one user on the happy path, and the 23 web browser test files run against fixture sources or a fake API. The 24 server-action files (about 1,800 lines) meet the real API only inside that journey. Nothing at system level covers a second user, limits under normal use, caps, export and deletion, sign-out, failure recovery or two API tasks. F-26 and F-27 are what that leaves through. | `tools/system-test/journey.system.test.ts` (8 steps), `apps/web/src/e2e-sources.ts`, `apps/web/e2e/support/harness.ts`; coverage of `apps/web/src/app/**/actions.ts` is 0% outside browser tests | T-810, T-811 |
| F-38 | Medium | Acceptance criteria are not traceable to tests. The plan has 108 items and 321 criteria; 31 items have a test that names a criterion; nine items are named in no test file. Security requirements have this link (the launch-gate register resolves every evidence pointer); product criteria do not. | `docs/plan/tools/items.py`, search of test titles for `T-xxx … AC n`; `docs/security/tools/launch_gate.py` for the contrast | T-812 |
| F-39 | Medium | The suites are slower and more timing-dependent than they need to be: the unit run spends 58% of its time re-importing modules (1,543 modules evaluated 6,259 times), the integration run is one serial ten-minute process, and 67 wall-clock sleeps sit in 32 test files. | vitest run summaries; search for `setTimeout`-based waits in `*.test.ts` | T-814 |
| F-40 | Medium | Nothing tests the previous release against the new schema. Deploys migrate first and roll back services on a failed smoke test, so old code on new schema is a normal state; expand/contract is kept by review alone. | `.github/workflows/deploy.yml`, `tools/deploy/`; no compatibility test under `packages/db` or `tools` | T-815 |
| F-41 | Medium | Assertion strength on the rule-carrying code is unmeasured. Line coverage there is high (core 97%, crypto 99%, gateway 94%), but no mutation testing shows that a wrong line would fail a test. | no mutation tool in the repo; section 3 | T-816 |

### Traceability

| ID | Severity | Finding | Evidence | Item |
|---|---|---|---|---|
| F-42 | High | The trace breaks between processes. The outbox `trace` carrier is optional in all 26 topics and 9 of the 17 modules that publish never pass it; state transitions are stored with `traceId: null` for review approval, the extension's reports, prepared answers and drafts; the `account.delete.request` audit row has no trace or session id; the web server sends no `traceparent`. | `packages/contracts/src/applications.ts` (`OUTBOX_PAYLOADS`), `apps/api/src/applications/review-actions.ts:42`, `apps/api/src/extension/service.ts:112,215,299`, `packages/db/src/application-answers.ts:52`, `application-drafts.ts:52`, `apps/api/src/privacy/service.ts:143`; no `traceparent` under `apps/web/src` | T-805 |
| F-43 | High | The web tier is unobserved: no logger, no `onRequestError`, no metrics and no alarm of its own. Next's default handler prints unredacted error text to stdout; the error page shows a digest that matches no structured log line; the one load-balancer alarm counts errors generated by the balancer, not by targets; the web scrubber has no caller. | `apps/web/src/instrumentation.ts`, `apps/web/src/lib/scrub.ts` (no importer), `apps/web/src/app/(app)/error.tsx`, `infra/src/constructs/observability.ts:509` (`ELB_5XX_COUNT`) | T-817 |

### Debt

| ID | Severity | Finding | Evidence | Item |
|---|---|---|---|---|
| F-44 | Medium | Lint passes with about 300 untracked warnings: 189 functions over 60 lines, 74 over complexity 10, 43 files over 400 lines, led by `apps/admin/src/app.ts` at 1,248 lines. Unused exports in packages are not measured (the dead-factory check covers app factories only). | `pnpm lint` output, `eslint.config.mjs:64-90`, `tools/ci/dead-factories.ts` (`APPS`) | T-818 |
| F-45 | Medium | Documents and tools have drifted: doc 04 section 2 omits 9 of 20 packages and 2 of 6 apps, and the boundary rules say nothing specific about most of them; `tools/plan/status.py` reports merged items as not started on a shallow clone; the API logs "kv store is per process until T-709" in every deployed environment although T-709 merged; two TODOs name finished items. | `docs/plan/04_ARCHITECTURE.md`, `.dependency-cruiser.cjs`, `tools/plan/status.py` (`git log` with no depth check), `apps/api/src/compose.ts:186-193,337` | T-819 |

## 3. Coverage as measured

Line coverage by v8, source files under `apps/*/src` and `packages/*/src`, tests excluded. "Combined" takes, per file, the better of the unit and integration runs, so it slightly understates a true merge. Browser and system tests are not included (they run a built bundle).

| Scope | Lines |
|---|---|
| Unit project alone | 57.1% (branches 50.3%, functions 49.7%) |
| Integration project alone | 58.1% |
| Combined | 80.9% |

| Package or app | Combined lines | Note |
|---|---|---|
| apps/runner | 0.5% | browser tests only |
| packages/ats-adapters | 28.7% | browser tests only for the DOM half |
| apps/web | 31.5% | pages and all server actions untested outside the browser (F-37) |
| packages/ui | 42.4% | visual tests cover the rest |
| packages/billing | 67.2% | |
| packages/ats-core | 67.3% | `dom/snapshot.ts` and `driver/dom.ts` at 0% |
| apps/extension | 69.4% | side panel at 0% |
| packages/contracts, kv | 80%, 82% | |
| apps/workers, packages/db, evals | 86%, 89%, 88% | |
| apps/api, apps/admin | 92%, 93% | |
| core, crypto, llm-gateway, inbox, sources, agents, intents, observability, config, files, speech, documents | 94% to 100% | |

70 source files are touched by no unit or integration test. T-808 sets the floors at these numbers so they can only rise.

## 4. What the audit found in good shape

- **Database isolation.** All 75 tables with row security have it forced; the 31 tables without it are shared catalogs, staff tables and system tables protected by grants. All 81 SECURITY DEFINER functions pin `search_path` and none is executable by PUBLIC. No login role is a superuser or bypasses row security.
- **Dependencies.** `pnpm audit` reports no known vulnerability in production dependencies; actions are pinned by SHA; Dependabot, osv-scanner, licence, gitleaks, Semgrep, CodeQL, Trivy and checkov gates exist.
- **Code hygiene.** No `@ts-ignore` or `@ts-expect-error` outside tests, 20 lint suppressions in the whole tree, no empty catch, four TODOs, and 0.6% duplicated lines.
- **Request path.** `defineRoute` still enforces authentication, CSRF, strict schemas, ownership and response stripping in one place; the shared limiter fails closed for auth and model routes.
- **Model path.** One gateway, untrusted fields delimited, an injection set per route that reads untrusted text, prompt caching on the system prefix.
- **Infra.** No cdk-nag suppressions; WAF, multi-AZ, deletion protection and backups are configured for staging and prod.
- **Audit 1.** Every W7 item has merged build work; `T-409`'s launcher and `T-605b` remain the only known unwired factories, both listed.

## 5. Already tracked elsewhere (no new item)

- **Cole-only launch gates** (`docs/security/launch-gate.md`): CO-3 real WorkOS tenant, CO-4 branch protection, CO-5 the 500,000-job benchmark, CO-6 real ATS selectors, G2, G3, G4, G6, G7, G9, G10, the Anthropic DPA and zero retention. T-809 makes CO-4 a single setting.
- **Tests on real database logins:** PRs #503 and #506 are moving the integration and system suites off the superuser connection, which hid two launch blockers (#480, #494). Not repeated here.
- **Egress allow-lists per service** (the TODO in `infra/src/constructs/compute.ts`): accepted residual under DSC-01 by the watchdog; unchanged.
- **Auto lane launcher (T-409) and site publishing (T-605b):** still unwired by design; Auto stays off.
- **T-503** (Apps Script triage): design only, deferred on purpose.
- **Not measured in this audit:** unused exports in packages, real load (T-729's nightly job has the numbers), and anything that needs a deployed environment.

## 6. Model assignment for W8

Same rule as doc 09: by ambiguity, blast radius and correctness risk; only Opus 5.5 and Sonnet 5.5.

- **Opus 5.5 (1):** T-810.
- **Opus design then Sonnet build (3):** T-802, T-805, T-815.
- **Sonnet 5.5 (15):** T-801, T-803, T-804, T-806 to T-809, T-811 to T-814, T-816 to T-819. Of these, T-801, T-803, T-804, T-806, T-807, T-809, T-816 and T-817 take an Opus review because they change an auth limit, session revocation, a security header, packages/db, the transaction helper's lint, the CI gate, the tests that define invariants, or logging.

**Order.** T-801 and T-802 first: they are small and they break sign-in for real users. Then the measuring items (T-808, T-809, T-812) so every later change lands under coverage, the full gate and the traceability check. T-810 is the wave's exit gate.

No new decision is needed. Coverage floors start at the measured values and ratchet up, so there is no number for cole to pick.
