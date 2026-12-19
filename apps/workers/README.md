# @autopilot/workers

Worker entrypoints, one per queue/workflow family.

See docs/plan/04_ARCHITECTURE.md section 2.

## Egress guard (T-008)

Call `installEgressGuard({ extraAllowedHosts })` at worker start-up before any I/O. Outside prod it wraps `fetch` and `node:http`/`node:https` so only loopback fixtures and listed hosts are reachable; real employer and job-board domains are refused even if listed. In prod it is a no-op (infra egress rules from T-006 apply).

## Durable workflows (T-107, ADR-0007)

`src/workflows` wraps DBOS Transact. DBOS keeps its state in the `dbos` schema of the system database (`configureEngine({ systemDatabaseUrl })`); register workflows, then `launchEngine()`, which also recovers this executor's unfinished runs.

- `defineWorkflow(name, zodSchema, body)`: input is a strict Zod object of ids and enums (T-005 S1); the caller's trace carrier rides along. The workflow id is the idempotency key.
- `step(name, fn, { retry })`: checkpointed step, 5 attempts with 2 s doubling backoff (capped at 5 min) by default. A step re-runs if the process dies before it returns, so its effects must be idempotent: use `effectKey(label)` for outbox or external keys.
- `transitionStep(data, name, input)`: applies a state transition under system scope `workflow_step`; recognises a transition it already committed (crash between commit and checkpoint) and reports `not_applicable` when the user moved the application meanwhile.
- `waitForUser(...)`: needs_you human wait via `DBOS.recv`; raises the application's needs-you queue item (T-410) naming the workflow. The user resolves it on Today; the API enqueues `workflow.needs_you_resolved` and `forwardNeedsYouResolution(data)` sends `'resolved' | 'withdraw'` on `NEEDS_YOU_TOPIC`.
- `prepareAnswers(...)` raises a field item (`deps.raise`, `raiseFieldNeedsYou`) for each field it could not answer.
- `registerGhostTimer(data)`: durable sleep, then `ghost_timeout` if nothing moved the application.
- `drainOutboxOnce(data, handlers)`: leases outbox rows (scope `outbox_drain`) and hands each to its topic handler; `startsWorkflow(topic, wf, toInput)` starts a workflow whose id is the outbox key, so redelivery never runs twice.

Tests: `workflows.int.test.ts` kills a worker (SIGKILL) inside a step after its effect committed, restarts it, and checks the run completes with one event per edge and one effect, then scans the `dbos` tables for S2/S3 values; `engine.int.test.ts` covers dispatch dedupe, the ghost timer and needs_you.

## Notifications (T-509)

`src/notify` turns the outbox topics `notify.needs_you` and `notify.status_change` into email and
web-push messages. Bodies are built from ids and enums only (no S2/S3 values), headers reject
CR/LF, and delivery is claim-first on `notifications(user_id, dedupe_key)` so retries and outbox
redelivery never send twice. `flushDeferred` releases messages held by quiet hours and
`sendDigest` sends the per-user daily digest. Transports (`EmailSender`, `PushSender`) are
injected; the SES and web-push adapters, the push-target loader (decrypts the auth secret with the
user's key) and the cross-user scheduler that calls `flushDeferred` and `sendDigest` are wired at
deploy time.

## Resume tailoring (T-401)

`src/tailor` exports `tailorResumeForJob({ data, gateway }, { userId, jobId })`, the step the application workflow calls before T-402 renders the resume:

1. It loads inputs in the user's transaction (`loadTailoringInputs`): citable facts only (verified and not never-use), roles, skills, voice, and the posting with its latest enrichment.
2. Outside any transaction, it derives posting terms, selects facts and calls `tailorResume` once.
3. `assembleTailoredResume` copies headers from stored roles and keeps only what the provenance validator accepts. A role whose bullets all fail falls back to its facts' own words.
4. A missing job, no citable facts, a refusal, the budget or a gateway error returns `needs_you` with a reason. The step never returns an unvalidated document.

Spans carry ids, counts and the prompt version, never text. The test is `tailor.int.test.ts`.
