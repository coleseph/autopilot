# SLOs, alarms and the operations dashboard (T-718)

Design: docs/design/T-718.md. The numbers here are constants in
`packages/observability/src/alert-rules.ts` (`SLO`, `BURN_WINDOWS`, `OPS_ALARMS`). The alarms
and the dashboard are built from the same constants (`infra/src/constructs/slo-alarms.ts`), so
change a number there and here together.

Metrics come from the processes as CloudWatch Embedded Metric Format lines on stdout
(namespace `Autopilot/App`, `METRICS_EXPORT=emf` in staging and prod). The database gauges come
from the `ops.metrics_snapshot` job, once a minute. The dashboard is `autopilot-<env>`.

## SLOs

The window is 30 days, rolling.

| SLO                        | Indicator                                                                                            | Target            |
| -------------------------- | ---------------------------------------------------------------------------------------------------- | ----------------- |
| API availability           | `api.slo.requests` that are not 5xx ÷ all (health routes and unmatched paths are not counted)        | 99.5 %            |
| API latency                | p95 of `api.slo.duration`, `latency_class=standard` (every route outside the llm and upload classes) | ≤ 800 ms          |
| API latency (model routes) | p95 of `api.slo.duration`, `latency_class=llm`                                                       | ≤ 20 s            |
| Accept to ready for review | p90 of `review.ready.latency` (queued to awaiting_review or auto_ready), by lane                     | ≤ 15 min          |
| Board freshness            | minutes where `discovery.boards_fresh_ratio` ≥ 0.9                                                   | ≥ 95 % of minutes |
| Outbox delivery            | minutes where `outbox.oldest_pending_seconds` < 300                                                  | ≥ 99 % of minutes |

The phone app (T-936) has one more SLO, per platform (`ios`, `android`), over 7 days rolling:
crash-free sessions, `1 - mobile.crashes{crash_kind=js_fatal} ÷ mobile.sessions`, at least
99.5 %. The numbers are `MOBILE_HEALTH` in the same file; the alarms and the dashboard row
"Phone app" are built from it (`infra/src/constructs/mobile-health-widgets.ts`). How the phone
reports, and how to read a crash, is in `mobile-health.md`.

Upload routes have no latency SLO. Accept-to-review is on the dashboard only; `review-backlog-old`
alarms on the backlog instead.

## Burn-rate alarms

Availability, outbox delivery and board freshness each have two composite alarms. A composite
fires only when both of its windows burn; the window alarms (`-long`, `-short`) do not notify on
their own.

| Severity | Long window | Short window | Burn rate | Budget used when it fires |
| -------- | ----------- | ------------ | --------- | ------------------------- |
| `page`   | 1 h         | 5 min        | 14.4×     | 2 % in 1 h                |
| `ticket` | 6 h         | 30 min       | 6×        | 5 % in 6 h                |

- Availability is a ratio over each window: it fires at a 5xx share of 7.2 % (page) or 3 % (ticket).
- The per-minute SLOs count bad minutes. Outbox delivery fires at 9 of 60 and 1 of 5 minutes
  (page), or 22 of 360 and 2 of 30 minutes (ticket). Board freshness fires at 44 of 60 and 4 of 5
  minutes (page), or 108 of 360 and 9 of 30 minutes (ticket).
- **The 5-minute short window has only 5 samples**, so a single bad minute crosses every short
  threshold for the outbox SLO. The long window is what keeps these alarms from flapping, so never
  drop it to make an alarm fire sooner.

`page` and `ticket` go to the same SNS topic for now. The alarm name says which, so routing can
split them later.

## What to do for each alarm

Every alarm name is `autopilot-<env>-<id>`. Its description links to the line below.

- `outbox-lag`: the oldest due outbox row has waited 5 minutes or more for 3 minutes. Check the
  general workers are running (`/readyz`), then the `outbox.failed` and `outbox.dead` logs for the
  topic that is stuck (dashboard row 3, pending by topic). A handler that keeps failing backs off
  and does not count as lag; lag means nothing is draining.
- `ops-snapshot-missing`: no `ops.metrics_snapshot` data for 10 minutes. The gauges, `outbox-lag`
  and the outbox and board SLOs are blind until it is back. Check `scheduler-stale` and
  `scheduler-check-missing-general`, and the `scheduler.run` lines for `ops.metrics_snapshot`
  (an `insufficient_privilege` error means the definer or its scope is wrong).
- `job-search-reconcile-fixed`: the reconcile job had to repair search rows, so some path that
  changes a job did not refresh them (`refreshRole`, packages/db). Find what wrote the jobs just
  before; a single burst right after a first backfill is expected.
- `board-freshness-low`: under 90 % of active boards have been refreshed within twice their
  cadence for 30 minutes. Check `crawl-budget-unavailable`, `crawl-host-budget-high` and the
  crawl role's lanes (`crawl.lane.oldest_due_age_s`, `crawl.lane.lease_lost`); a provider outage shows as many boards with failures at once.
- `review-backlog-old`: an application has waited in queued or drafting for an hour or more, for
  15 minutes. Check the `workflow.draft_application` deliveries and `workflow-failures`, and the
  model gateway (`llm-refusals-high`, `llm-budget-settle-failed`).
- `staff-queue-overdue`: a staff work queue item (`/queue` in the admin console) has waited past its
  promised time (`promiseHours` per kind in `packages/contracts/src/staff-queue.ts`), for 10 minutes.
  Open `/queue`, work the overdue rows first; the gauge `staff.queue_overdue_kinds` counts kinds, and
  it covers dead background tasks and unconfirmed boards (paused crawl boards have no start time).
- `staff-queue-due-soon` (ticket): a queue item is due within 24 hours, or is already overdue
  (`staff.queue_due_soon_kinds`). Same page, `/queue`; the alarm text names no kind, count or person
  because everyone on the alarm topic reads it.
- `processing-lag-rules`, `processing-lag-roles`, `processing-lag-embed`, `processing-lag-model`: the
  oldest stored job has waited too long at that step (`processing.oldest_waiting_seconds` by
  `stage`; limits in `PROCESSING_LAG`). In order: the rules read title, place, level, work type and
  pay (`discovery.rules`); duplicates, role and search row (`discovery.dedupe`); the vector
  (`discovery.embed_jobs`); the model's requirements and knockouts for titles somebody targets
  (`discovery.enrich`). Look at the `scheduler.run` lines of that job first: `failed` means every try
  ends in the same error, and no line means no general worker runs. Only a job that fails on its own
  is set aside, and the rest go on, so a high value with good runs is one bad posting: find it with
  the predicate in packages/db/src/processing-stages.ts. `embed` alone points at the embedding
  provider. `model` alone means the day's budget is too small for what people target
  (`llm.route.spend_forecast`); the first three never use that budget. During the first import of the
  whole directory a wait of up to two hours is expected.
- `workflow-failures`: 10 or more workflow runs failed in 15 minutes. Dashboard row 3 shows which
  outcome; the worker logs name the workflow. A recovered run counts again, so a crash loop shows
  here too.
- `start-guest-pot-empty` (ticket): the daily model budget for visitors without an account is spent, so
  the start chat reads messages by rules only until midnight UTC. People with accounts are not affected.
  Look at `start.model_refused` by outcome: many `address` refusals beside it point to a script, a rise
  in visitors without them to real use. `START_GUEST_DAILY_MICROS` raises the budget; 0 turns the model
  off for visitors.
- `llm-refusals-high`: 50 or more model calls were refused for budget in an hour, so users are
  hitting their daily caps. Check whether one route or one user is the cause before raising a
  limit (`DEFAULT_LIMITS` in packages/llm-gateway).
- `llm-budget-near-limit` (ticket): a model route or the people or background pot passed 70% of its
  daily limit (`llm.budget.near_limit`, sum of both scopes) before anyone was refused. The worker
  log has one `llm.budget_near_limit` line per route or pot, process and hour, with the name and the
  percentage: query it to see which one. A route near its limit while its pot is not: look for one
  runaway caller before raising `perActive` in packages/llm-gateway/src/pots.ts. A pot near its
  limit: the day's ceiling (`llmDailyCeilingUsd` in infra/src/config.ts, `LLM_DAILY_CEILING_USD`)
  is the number to raise, and it is money: only cole changes it (docs/runbooks/capacity.md).
- `scan-failures`: 3 or more upload scan attempts failed in 15 minutes (`files.scans` outcome
  `error`), so uploads stay pending (fail closed) and the hourly sweep removes them after 24 hours.
  Check the scanner service is running and reachable from the workers on port 3310
  (`docs/runbooks/infra.md`), then the quarantine bucket permissions. Find the failing runs in the
  `files.scan` workflow status (its error is an S3 or clamd error class; this code logs no file id
  or key). An outage ends when clamd answers again and the sweep requeues.
- `scanner-signature-stale`: for 15 minutes, clamd's signature database was more than 24 hours old
  (`scanner.signature_age_seconds`, from clamd `VERSION`), clamd's VERSION reply had no readable
  date (the gauge then reads 86401 and the workers log `scanner.signature_unreadable`; an engine
  upgrade may have changed the reply, so check `parseClamdVersion`), or no worker reported the gauge.
  Scans still run, but with old signatures. For an old database check the scanner task's freshclam
  logs (the mirror may be down or rate limiting the task); restarting the scanner task pulls a fresh
  one. With no data at all, check the workers are up and `CLAMD_HOST` is set; an unreachable clamd
  also raises `scan-failures`.
- `csp-violations-sustained`: browsers reported 25 or more Content-Security-Policy violations in
  each of three 5-minute periods (`web.csp.violations`, by `csp_directive`; reports reach
  `POST /v1/csp-report` on the API host through the CSP `report-uri`). The API logs one
  `csp_violation` line per report with the directive, the blocked origin (or `inline`, `eval`,
  `data`, `blob`, `browser-extension`) and the page path with ids replaced; nothing else of the
  report is kept. A blocked origin that is not ours on a script directive is a possible injection:
  treat it as an incident (`incident-response.md`). Our own origin or `inline` right after a deploy
  is a regression in the nonce or the new script: roll back. `browser-extension` blocks come from
  visitors' own extensions and are noise; one extension can raise the alarm on its own, so look at
  the blocked column before paging anyone. The route is public, so anyone can post forged
  reports from many addresses and trip this alarm: check the directive mix and the blocked origins
  against what a real violation would look like before acting.
- `web-error-rate`: the web server answered 5% or more of its requests with an error in each of
  three 5-minute periods (`web.request.errors` over `web.requests`; fewer than 20 requests a period
  counts as 0). Each failure is one `web_request_error` log line in the web log group with the
  route, the route type, the error class, the trace id and the digest. The digest is the reference
  the person sees on the error page, so a support ticket with a reference is found by searching the
  log group for it. A single route points at a deploy: roll back. An `ApiError` class on many routes
  points at the API: look at `api-latency-standard` and the API's own 5xx before touching the web.
  The line never holds the error message, so a cause that needs the message is found in the API's
  log by the trace id.
- `mobile-crash-loop-ios`, `mobile-crash-loop-android` (page): crash-free sessions on that
  platform are under 97% over 30 minutes, with at least 100 sessions in the window (fewer counts
  as crash-free, so one crash on a quiet night pages nobody). A release or a server change is
  crashing the app on start. Find the error class and top frame in the `client.event` log lines
  (`clientEvent=app.crash`, by `appVersion` and `buildId`), symbolicate one
  (`pnpm mobile:symbolicate`, `mobile-health.md`), and if one build is the cause halt its staged
  rollout in the store console and raise the minimum version past it (T-914). If every build
  crashes at once, look at what the API changed: a response the app cannot parse is the usual
  cause, so roll back the API.
- `mobile-crash-free-ios`, `mobile-crash-free-android` (ticket): crash-free sessions are under
  99.5% over 24 hours with at least 500 sessions. Open a ticket, rank the crashes by error class
  and frame, and fix the largest in the next release.
- `mobile-cold-start-ios`, `mobile-cold-start-android` (ticket): the p95 of cold start (process
  start to first screen drawn, `mobile.cold_start`) is over 4 s in 3 of 5 hours. Compare by
  `appVersion` in the `client.event` lines: a new release points at its start-up work; every
  release at once points at the session check against the API (`api-latency-standard`).
- `alb-target-5xx`: the web or API targets answered 10 or more requests with 5xx in each of 2
  periods of 5 minutes (the load balancer's `HTTPCode_Target_5XX_Count`; `alb-5xx` counts only the
  5xx the balancer makes itself). Split by target group in the console to see which service, then
  go to `web-error-rate` or the API availability burn alarms.
- `api-latency-standard`: the p95 of standard API routes is over 800 ms in 3 of 5 minutes. Check
  dashboard row 2 (p95 by route) for the slow route, then the database (`db-hot-paths.md`).
- `api-latency-llm`: the p95 of model routes is over 20 s in 3 of 5 minutes. Check the provider
  status and the gateway's overload breaker (`circuit_open` in `llm.calls`).
- `slo-availability-burn-page`: the API is burning its availability budget 14.4 times too fast.
  Treat it as an incident (`incident-response.md`): dashboard row 2, 5xx by route, finds the route.
- `slo-availability-burn-ticket`: the API is burning its availability budget 6 times too fast.
  Open a ticket and find the failing route within the day.
- `slo-outbox-burn-page`: outbox lag is eating the delivery budget fast. Same checks as
  `outbox-lag`; treat it as an incident.
- `slo-outbox-burn-ticket`: outbox lag keeps coming back over hours. Look for one slow topic or a
  handler near its timeout.
- `slo-board-freshness-burn-page`: most boards are stale. Same checks as `board-freshness-low`;
  treat it as an incident if discovery has stopped.
- `slo-board-freshness-burn-ticket`: board freshness is slipping over hours. Check the crawl
  budget caps and the adaptive cadence (T-714) before the day's budget is gone.
