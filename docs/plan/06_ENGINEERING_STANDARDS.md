# 06 — Engineering standards

cole's bar: every piece of code is testable, traceable, secure, fast and efficient, with no spaghetti. These rules make that checkable.

## 1. Structure
- **Layers:** route/handler (HTTP only) → service (use case, transaction boundary) → repository (SQL) and domain (`packages/core`, pure). Domain code has no I/O and is unit-tested exhaustively.
- **Pure core, thin shell:** policy engine, state machine, scoring, fill planning, provenance validation, intent matching and filter generation are pure functions over typed inputs.
- **Contracts first:** a change to an API or queue message starts in `packages/contracts`; generated client and OpenAPI are committed.
- **One way to do each thing:** one DB access layer, one model gateway, one state transition function, one audit writer, one config loader. Lint and Semgrep rules enforce the chokepoints.
- **Size limits:** functions ≤ 60 lines, files ≤ 400 lines (lint warnings), cyclomatic complexity ≤ 10 in `packages/core`.
- **No hidden globals:** dependencies passed explicitly (factory functions); no singletons except the logger and tracer.

## 2. Testability
- Test pyramid: unit (pure core, ≥ 90% branch coverage in `packages/core`), integration against real Postgres (repositories, RLS, migrations, workflows), contract tests (API schema), fixture e2e (Playwright against `/fixtures` ATS sites), extension tests (Playwright with the unpacked extension).
- LLM routes are tested in **replay** mode with recorded responses; golden tests assert schema validity, provenance and banned phrases. A separate nightly **eval** job runs live calls on small datasets with cost caps and posts scores.
- No test may reach the public internet. CI runs with egress blocked except package registries.
- Every bug fix lands with a failing test first.
- Test order: a unit test never depends on another test. In an integration file (`*.int.test.ts`) a test may build on the tests before it in the same file (a story over one database), but never on another file. The nightly shuffled runs check both: unit tests in a random order, integration files in a random order with each file's tests in order (T-814 AC 3).

## 3. Traceability
- Every request, job and workflow step carries a trace id (OpenTelemetry). `application_events`, `llm_calls`, `audit_events` and `attempt_traces` store it, so one application can be replayed end to end: which job version, which match score and policy version, which prompt version, which facts, which fields, which screenshots.
- Prompts, scoring weights, lane policy and lexicons are versioned files; their version is stored with every decision they influence.
- Commits reference the roadmap item: `T-xxx: <summary>`. PR template lists acceptance criteria and tests from the item block.

## 4. Security (summary; doc 05 is binding)
RLS on every user table; Zod at every boundary; secrets only in the secret manager; S3-class data never logged or sent to models; default-deny authorization; dependency and secret scanning in CI.

## 5. Performance and efficiency
- Budgets in doc 04 §14 are tested: k6 or autocannon smoke tests for API p95; a benchmark for fill planning; cost assertions on LLM routes in replay (token counts recorded).
- Database: every query on a hot path has an index reviewed in the PR; `EXPLAIN` snapshots for the job feed and match queries in tests; no N+1 (lint via query counting in integration tests).
- LLM efficiency: cache per job not per user, batch where latency allows, smallest adequate model per route, structured outputs (no retries for parse errors), token budgets per route.
- Discovery: conditional GETs, backoff, per-host concurrency limits.

## 6. Definition of done (every item)
1. Acceptance criteria in the item block met; tests named in the block added and passing.
2. Typecheck, lint, Semgrep, unit, integration green; no new high/critical vulnerabilities.
3. Traces and audit events emitted for any new user-visible or sensitive action.
4. Docs: ADR if a decision was made; README for a new package; runbook for a new worker.
5. Opus review done if the item touches an invariant carrier (doc 09 §3).
6. Reachable: the capability has a UI, API or worker path; dead code doesn't count.
7. Migrations: the previous release must still run on the new schema (T-815). The `compat` CI job diffs the old and new catalog. A migration that drops or renames something old code reads, narrows a type or a CHECK, adds a NOT NULL column without a default, or removes a privilege, policy or function must carry `-- @contract <kind> <object> released-in <sha>` for the commit that removed the last reader, and that commit must be deployed everywhere (docs/runbooks/deploy.md).

## 7. Repo CLAUDE.md (draft, committed in T-002)

```
# Autopilot — rules for every session
Read docs/plan/00_README.md, then your item's block in docs/plan/08_IMPLEMENTATION_ROADMAP.md.

Never:
- submit to a real employer from tests, dev or staging; adapters submit only when ENV=prod and the SubmitGate passes
- solve, bypass or interact with any CAPTCHA, bot challenge, email code or login wall; abort to needs_you
- automate LinkedIn, Indeed or Glassdoor
- invent experience: every generated claim carries fact IDs and passes the provenance validator
- auto-delete user email; label/archive only, with undo
- call a model SDK directly; use packages/llm-gateway
- write applications.state except via core/state-machine.transition
- log or send to a model any field classified S3 (EEO, disability, veteran, criminal, DOB, IDs)
- add a user-owned table without an RLS policy in the same migration

Always:
- Zod-validate every boundary; default-deny authorization
- emit trace ids and audit events for sensitive actions
- prefer deterministic code over LLM calls where the structure is known
- write the failing test first for bug fixes
- stage files by explicit path; commit as `T-xxx: summary`
- use expand/contract migrations; never edit a merged migration
```
