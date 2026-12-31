# Worker processes: build, run and configure (T-701 part 1b)

One image, two ECS services (ADR-0026): `node apps/workers/dist/main.js` with
`WORKER_ROLE=general` or `WORKER_ROLE=privacy`. Build it with `pnpm build:apps`
(`BUILD_TARGET=prod` for the production image). In a checkout you can also run
`WORKER_ROLE=general pnpm exec tsx apps/workers/src/main.ts`.

The process reads only environment variables, validated once by
`apps/workers/src/runtime/config.ts` (`loadWorkerConfig`, shared helpers in
`packages/config/src/boot.ts`). A missing or malformed variable stops the boot with
exit code 78 and one line per variable naming it and the problem, never its value.

## Roles

| Role      | Runs                                                                                                                                                                                                                                                                            | Never                                  |
| --------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------- |
| `general` | resume import, match, prepare answers, agent runs, prep packs, practice (and voice), ghost timer, billing sync, Gmail sync, notifications (dev/test); scheduled: closed-job sweep, board crawl and health, enrich, embed, dedupe, Gmail poll, Stripe reconcile and meter report | unwraps a user DEK; runs a privacy job |
| `privacy` | data export, export download cleanup, account deletion; scheduled: deletion scheduler, retention purge, audio sweep, AI opt-out check, break-glass review                                                                                                                       | calls a model; parses hostile input    |

## Variables

Always required: `WORKER_ROLE` (no default), `DATABASE_URL`.

With defaults: `ENV` (dev), `LOG_LEVEL` (info), `SERVICE_VERSION`, `DB_POOL_MAX` (5),
`DBOS_DATABASE_URL` (the app database), `HEALTH_HOST` (127.0.0.1), `HEALTH_PORT`
(8081), `WEB_ORIGIN` (outreach opt-out link; https outside dev and test),
`LLM_REPLAY_DIR` (fixtures/llm-replay), `OUTREACH_USER_AGENT` (derived from `WEB_ORIGIN`).
`METRICS_EXPORT` (`emf` in staging and prod, `none` elsewhere: T-718 outbox, scheduler, workflow
and model-call metrics as CloudWatch EMF lines on stdout, flushed on graceful stop).

Required in staging and prod (dev and test fall back to stand-ins, each named in a
`dev stand-in in use` log line):

| Role      | Variables                                                                                   | Dev/test fallback                                                                         |
| --------- | ------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------- |
| both      | `AUTOPILOT_ENV` (must equal `ENV`), `AWS_REGION`                                            |                                                                                           |
| `general` | `LLM_MODE=live`, `LLM_ALLOW_LIVE=1`, `ANTHROPIC_API_KEY`, `VOYAGE_API_KEY`                  | replayed model answers; a missing fixture fails the call                                  |
| `general` | `CONTACT_KEYS` (`1:<base64>,...`, every retained version)                                   | ephemeral contact key                                                                     |
| `privacy` | `KMS_DATA_KEY_ID`                                                                           | local KMS; set `LOCAL_KMS_SEED` (as `pnpm dev:stack` does) to unwrap keys the API wrapped |
| `privacy` | `KMS_SHARED_COPIES_KEY_ID` (T-969, `alias/autopilot/<env>/sharedcopies`)                    | local KMS                                                                                 |
| `privacy` | `S3_QUARANTINE_BUCKET`, `S3_DOCUMENTS_BUCKET`, `S3_TRACES_BUCKET`, `DELETION_LEDGER_BUCKET` | in-memory export store and ledger; nothing to erase                                       |
| `privacy` | `BREAKGLASS_REVIEW_FUNCTION`, `BREAKGLASS_DB_LOG_GROUP`                                     | no break-glass review                                                                     |
| `privacy` | `KMS_CREDENTIALS_KEY_ID`, `STRIPE_SECRET_KEY`, `WORKOS_API_KEY` (account deletion hooks)    | local KMS; no Stripe or WorkOS hook                                                       |

Optional groups (all or nothing; when unset the boot logs `worker integration not
configured` with what stays off):

- Resume import (general role only, T-203): `RESUME_EXTRACT_FUNCTION` (the
  no-egress sandbox Lambda) with the storage group, and `KMS_IMPORT_KEY_ID`
  (`alias/autopilot/<env>/import`, required outside dev and test). The worker reads
  the resume from the clean bucket (owner's key only, never DEK-encrypted, at most
  one byte past the 4 MiB sandbox cap), invokes the Lambda synchronously and
  Zod-validates the reply; a Lambda timeout is `extraction_timeout`, any other
  function error `extraction_failed`. Text is staged under a per-import key
  (ADR-0026 amendment) and `workflow.resume_import_purge` drops it after 24 hours.
  Without the function or the buckets the import fails closed (`extraction_failed`,
  no file read) and the boot logs `workflow.resume_import` as disabled.
- Storage: `S3_QUARANTINE_BUCKET`, `S3_DOCUMENTS_BUCKET`. With `KMS_OBJECTS_KEY_ID`
  the general role turns on the voice path (Transcribe); the privacy role runs the
  audio sweeper and AI opt-out check.
- Stripe (general): `STRIPE_SECRET_KEY` (live keys only in prod), `STRIPE_BILLING_HMAC_KEYS`
  for `billing.sync`. The privacy role needs only `STRIPE_SECRET_KEY`.
- Gmail (general): `GOOGLE_OAUTH_CLIENT_ID`, `GOOGLE_OAUTH_CLIENT_SECRET`,
  `GMAIL_REDIRECT_URI`, `GMAIL_PUSH_TOPIC`; plus `KMS_CREDENTIALS_KEY_ID` outside dev
  and test. With it the general role also runs `inbox.gmail_poll`.
- Executor slots (T-702): `WORKER_MAX_SLOTS` (1 to 64; the deployed services set it, dev and tests
  leave it unset). Set, the task leases a slot of its role at boot (waiting up to two minutes for one to
  free up, then failing to start) and runs DBOS under that slot's executor id; it renews every 10 s
  and, if no renewal succeeds for 40 s or one reports the lease lost, stops the engine and exits (log
  `worker.slot.lost`). On SIGTERM the engine stops first and then the slot is released. Every task
  sweeps slots nobody holds and recovers their workflows (`worker.slot.recovered`, alarmed at 3 an hour).
  Slot 0 uses the role-wide executor id `autopilot-workers-<role>`; the others add `-<n>`. To look at
  the leases use the migration's functions under scope `worker_slots` (the table has no grants); to
  free a stuck slot by hand wait 70 s after its holder died, or delete the row as the migrator.
- Crawl store (crawl and general, T-703 part 2b, T-950): `CRAWL_KV_URL`, `CRAWL_KV_KEY_SECRET`
  (`crawl-key-secret`, never the API's `kv-key-secret`). With `rediss://` also
  `CRAWL_KV_USER` (output `KvWorkersUser`), `CRAWL_KV_CACHE_NAME` and `AWS_REGION`:
  the worker signs in with an IAM token. A plain `redis://` store is for dev and test
  only. The board crawl runs in the `crawl` role (`WORKER_ROLE=crawl`), one loop per lane
  (`ats_feed`, `company_site`, `job_board`; `source_finding` is reserved for T-971) with the
  slots, leases and deadlines of `CRAWL_LANES` (`packages/sources/src/core/lanes.ts`). It
  claims no outbox topic and runs no scheduled job; `discovery.crawl` no longer exists. The
  general role runs `discovery.registry_health`. Both run only with this store and an https
  `WEB_ORIGIN` (the crawler's contact page): the crawl role refuses to boot without them
  outside dev and test, and the general role warns `discovery.registry_health` and the
  scheduler logs `scheduler.disabled` (alarmed), because nothing crawls on a per-process
  budget. An idle lane sleeps until its next board is due (at most 30 s) and wakes early on
  `NOTIFY crawl_due`. Per-lane logs: `crawl.lane.refreshes`, `crawl.lane.timeouts`,
  `crawl.lane.lease_lost`, `crawl.lane.due_backlog` and `crawl.lane.oldest_due_age_s`
  (the alarms and autoscaling are T-950 part 4). If `crawl.budget_unavailable` persists
  (alarm `crawl-budget-unavailable`), restart the crawl service: a task whose first
  connection to the store failed stays fail-closed until it restarts.
- Terms watcher (general, T-953): the weekly `terms.watch` job fetches each terms page the register
  names, through a fetcher that may reach only those pages' hosts (`TERMS_WATCH_HOSTS`, derived from
  the register and added to `WORKER_EGRESS_HOSTS`), keeps the newest 12 fetches per page, and opens a
  review task when a page changed, failed three runs in a row, or an entry's re-read date is 30 days
  away. It never edits an entry or a confirmation. It needs an https `WEB_ORIGIN` for its contact page
  and is listed as disabled (`terms.watch`) without one. A person closes a task in the admin console.
  The database refuses any page whose host is not on the register's list (`terms_watch_host_ok`; a
  test ties it to `TERMS_WATCH_HOSTS`, so a register edit that adds a host needs a migration that adds it
  there). A second change while a `changed` task is open moves that task to the newest hash. Each run logs
  one `terms_watch.task_overdue` line (kind and age) per task open 14 days or more, and the `terms-task-overdue` alarm
  pages on it (daily window). Close the task in the admin console to stop it.
- Notifications (general, T-717): `KMS_NOTIFY_KEY_ID`, `NOTIFY_KEYS` (every retained K_notify as
  `1:<base64 of 32 bytes>,...`), `SES_FROM_ADDRESS`, `SES_CONFIGURATION_SET`,
  `NOTIFY_EVENTS_QUEUE_URL`, `NOTIFY_VAPID_SECRET_ID`. With all six, email goes through SES, push
  through web-push (the VAPID pair is read from Secrets Manager on the first push) and the
  `notify.ses_events` job drains the bounce queue. With none, dev and test deliver to memory and any
  other environment leaves the `notify.*` topics unhandled (`notify.*` in the boot warning); the
  outbox keeps the rows. See `notify-mail.md`.
  Outside prod the senders reach only test recipients: `NOTIFY_ALLOW_EMAILS` (addresses or
  `@domain`, comma list) for email and `NOTIFY_ALLOW_USER_IDS` (user ids) for push. Unset means
  nobody; a malformed entry stops the boot. Prod ignores both.

## Account deletion hooks (T-701 part 1e)

Before the database delete, the privacy role runs these hooks in order. Each one is idempotent and
writes one `account.delete.hook` audit row: no subject user, the user id as target, and the hook in
the actor (`system:hook.<name>`). A hook that throws stops the deletion before the database step,
and it is retried.

1. `stripe.cancel`: cancels every live subscription.
2. `google.revoke`: opens the Gmail refresh token (`GmailTokenRevokeOnDeletion`, same key and
   context as the inbox worker) and revokes the grant at Google. A 5xx retries. A 4xx refusal is
   logged by status only and the deletion continues, since the token row is deleted with the account.
3. `site.unpublish`: removes every published portfolio site. There is no site publisher until
   T-605b, so a published site fails the deletion closed. No code can publish one today.
4. `workos.delete_user`: deletes the user at WorkOS, which ends their sessions. A 404 counts as done.

## Refused on purpose

- `LLM_MODE=record` in any worker (it is for the eval harness).
- The Auto submit workflow (`workflow.submit`) is in `UNCONSUMED_TOPICS` (owner
  T-409) until the ECS runner launcher and `autoAvailable` exist; Auto is off for
  everyone (`auto_runner`) until then.
- Notifications have no production sender until T-717; outside dev and test the
  `notify.*` topics stay pending.

## Health and shutdown

- `GET /healthz`: 200 while the process runs.
- `GET /readyz`: 200 once DBOS has launched and the database answers within 2 s;
  503 before that and while stopping.
- SIGTERM or SIGINT: readyz turns 503, the drain loop and scheduled jobs finish their
  current pass, DBOS shuts down, the pool closes, exit 0 (25 s ceiling, then exit 1).
- A loop failure (database gone) or a crash logs the error class only (driver errors
  can quote query parameters), drains the same way and exits 1.

## Egress

The egress guard is installed before any client exists. Outside prod a worker may
reach loopback fixtures and `api.anthropic.com`, `api.voyageai.com`,
`oauth2.googleapis.com`, `gmail.googleapis.com`, `api.stripe.com`, `api.workos.com`
and `*.amazonaws.com`; employer and job-board hosts are refused even if listed. So in
staging the outreach agent's crawl is blocked by design.

## IAM

Account deletion erases every version under `users/`, `exports/`, `exports-tmp/`,
`traces/` and `audio/` followed by the user id, in the documents, quarantine and
traces buckets (`AccountDeletionObjects`, `AccountDeletionListVersions` on the
privacy role; prefixes in `infra/src/constructs/storage.ts`, pinned equal to the
worker's list by an infra test). None of the three buckets has Object Lock, which
would make a version undeletable and the deletion step retry forever; the infra test
fails if one gains it (that bucket would need a crypto-shred path instead).
