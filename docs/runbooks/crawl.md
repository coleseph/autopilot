# Crawl workers: scaling, alarms and paused boards (T-950)

The crawl is its own ECS service, `crawl-workers` (`WORKER_ROLE=crawl`, the workers image). It runs
the lane loops of `apps/workers/src/discovery/lane-loop.ts` and nothing else: no outbox topic, no
workflow, no scheduled job. The general workers no longer schedule `discovery.crawl`, so **without
this service no board is refreshed**. `infra/test/crawl-service.test.ts` fails if the service is
missing while `discovery.crawl` is absent from the schedule catalogue.

## What the service can reach

| Resource                     | Access                                                                                                                                                                  |
| ---------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Database                     | `autopilot_crawl_login` (migration 0113), a member of `autopilot_worker` and no other group. See "Confinement".                                                         |
| Valkey                       | the workers' cache user, `crawl:` keys only: the per-host budget every task and lane shares.                                                                            |
| Secrets                      | `crawl-key-secret` (the budget's key HMAC) and nothing else.                                                                                                            |
| KMS, S3, Lambda, model, mail | **none.** The task role holds no data-key or credentials-key statement, no bucket and no function, and the environment names none (`infra/test/crawl-service.test.ts`). |
| Network                      | HTTPS egress (crawled sites), Postgres and Valkey. No ingress.                                                                                                          |

A crawler compromised through a hostile page therefore reaches the shared host budget and whatever
the `autopilot_worker` group may do in the database.

### Confinement

The database login is separate (its sessions are apart in pgaudit, and a later step can narrow its
grants) but today it inherits every `autopilot_worker` grant. What keeps the crawl to its own tables
is **code**: the role composes only the lane loops (`boot-crawl.ts`). Narrowing the login to
`company_boards`, `crawl_host_holds`, `crawl_board_events` and the job write path is a follow-up,
done as CO-28 did for Gmail (a narrow group first, then the contract step dropping `autopilot_worker`).

## Scaling

One to ten tasks in prod (dev runs one). Step scaling on `crawl.lane.oldest_due_age_s`, the maximum
over every lane, sampled each minute by each task:

- **Out, +2 tasks:** the oldest due board has waited over 2 hours (twice the 1-hour minimum refresh
  interval) for 10 minutes. Cooldown 5 minutes.
- **In, -1 task:** under 30 minutes for 30 minutes. Cooldown 10 minutes. No report never scales in.

More tasks cannot raise any host's request rate: every task spends the same Valkey budget per host.
They only finish the boards that are waiting. `WORKER_MAX_SLOTS` is 20, twice the maximum, so a
rolling deploy can start tasks before old ones stop.

## Alarms

| Alarm (`autopilot-<env>-…`)    | Kind   | Fires when                                                                                               | First look                                                                                                                                                                                                                                              |
| ------------------------------ | ------ | -------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `crawl-backlog-old`            | ticket | a board has been due for over 2 hours, for 30 minutes (scaling had its chance)                           | Is the service at 10 tasks? `crawl.lane.timeouts` per lane: a lane whose hosts hang holds slots until its deadline. `crawl.lane.refreshes` by outcome.                                                                                                  |
| `crawl-lease-lost-high`        | page   | over 5% of refreshes found their lease taken, for 15 minutes                                             | Leases too short for the lane's real fetch time, or tasks stalling (CPU, event loop). Boards are being refreshed twice. Check task CPU and `crawl.lane.timeouts` before changing `CRAWL_LANES`.                                                         |
| `crawl-host-paused`            | ticket | more than 50 boards are paused on one host, for 15 minutes                                               | The `crawl.paused_per_host` line names the host. Read that host's answer (bot check or robots.txt) before lifting anything.                                                                                                                             |
| `crawl-shape-changed-<system>` | ticket | 5 or more boards of one hiring system failed in an hour because most of their postings could not be read | The system changed its response. Its boards keep their jobs and close none. Read one failing board's answer against the connector's schema (`packages/sources/src/ats/<system>.ts`); `posting_quarantine` shows the field path single postings fail on. |
| `crawl-detail-wanted-old`      | ticket | a posting someone wants has waited over an hour for its form to be read, for 30 minutes                  | See "The detail queue" below. `crawl.detail.deferred` by system: is one host's budget spent on lists? `crawl.detail.read` at zero with rows waiting means the detail loop is not claiming.                                                              |
| `crawl-detail-new-old`         | ticket | a new posting's detail has waited over 7 days                                                            | The queue is not draining: compare `crawl.detail.read` per hour with the detail column of the capacity table in crawler-policy.md.                                                                                                                      |
| `crawl-detail-sweep-old`       | ticket | a weekly re-read has waited over 14 days                                                                 | Stored forms may be older than a week. Expected for some days after a first load of many boards; otherwise as above.                                                                                                                                    |
| `CrawlWorkersDown`             | page   | fewer than one crawl task running for 5 minutes                                                          | ECS service events and the `crawl-workers` log group. No board refreshes meanwhile.                                                                                                                                                                     |

The metrics are metric filters on the crawl log group (`infra/src/constructs/observability.ts`,
`crawl-metrics.ts`). The budget filters (`CrawlBudgetUnavailable`, `CrawlHostBudgetUsed`) cover this
group too, because the crawl now writes those lines.

## The detail queue

A refresh stores postings from the board's list; the form, and on Greenhouse and SmartRecruiters the pay and
full text, are read afterwards from `posting_detail_queue` (T-821, docs/design/T-821.md). A posting whose
form has not been read cannot be drafted or sent; its job line says the form is still being read.

- **Gauges** (once a minute, per lane): `crawl.detail.waiting`, `crawl.detail.oldest_wanted_age_s`,
  `.oldest_new_age_s`, `.oldest_sweep_age_s`. They count only rows that can be claimed now: rows of a
  paused or retired board, or of a held host, are left out, so a pause raises `crawl-host-paused` and
  nothing here.
- **Counters** (per hiring system): `crawl.detail.read`, `.superseded` (read for nothing: the listing
  changed meanwhile), `.gave_up` (unreadable three times; the job says to apply on the employer's page),
  `.gone` (the posting's page is gone), `.deferred` (the host's budget sent a batch away to wait) and
  `.blocked_changed` (a changed list entry made a stored form unusable until it is read again). If
  `.blocked_changed` is high for one system, its listing hash covers a field that changes without the
  form changing: narrow the hash in the connector, never the block.
- **Order:** priority 0 (wanted) first, then new, changed, sweep. A pass once a minute looks at the next
  1,000 rows and moves the waiting ones someone wants to the front; a user who sees a job in their queue moves it too.
- **A wanted detail is old:** details wait behind lists on the same host budget. Look at
  `crawl.host.budget_used` for the host; if lists use it all, the board cadence is the lever, not a
  second budget. The limits in crawler-policy.md may not be raised to drain the queue.
- **One posting keeps failing:** a call that fails in transit (network, 5xx, a 4xx other than 404 and 410) counts only on that posting (`transit_failures`, one minute doubling to six hours). The rest
  of its batch comes back after 30 seconds and is read without it.
- **A row dropped unread** (its job closed, its board was retired) makes the job forget its
  `listing_hash`, so a posting that comes back is stored and queued again and its old form is not
  used meanwhile.
- **Reading a row:** `state` is `waiting`, `given_up` or `gone`; `reason` new, changed or sweep;
  `unreadable_count` and `transit_failures` say why it is late; `leased_by` and `lease_until` say
  who is reading it. A worker that stops loses at most its batch of 10: the lease runs out and the
  next claim takes the rows again.
- Nothing in this queue may be edited by hand to skip a bot check or a robots.txt refusal. A refusal
  while reading details pauses the board like one in a refresh (see below).

## Lifting a pause

A site's bot check or robots.txt refusal pauses its boards for 7 days, doubling to 30 (T-950 D5).
**Never work around a challenge.** If the site's answer has changed (the operator confirms the check is
gone, or robots.txt now allows us), an administrator opens the console's **Paused crawl boards** page
(`/crawl`), enters the ticket reference and lifts the pause. The action:

- records a `resumed` event on the board (`crawl_board_events`) with the pause it lifted,
- drops the host's robots or bot-check hold, so the host is tried,
- writes the audit event `crawl.pause_cleared` (actor `support:<staff id>`, no user, reason
  `<paused reason>;ticket=<ref>`), at most 20 an hour per administrator.

A site that refuses again is paused again from the first step. Support staff cannot lift a pause.

## Retention

`crawl_board_events` keeps one year. The retention job may delete a row older than a year in scope
`retention_purge`; every other delete, and every update or truncate, is rejected (migration 0114).
`crawl_host_holds` rows are overwritten, never deleted.

## Rollout

The infra and the workers image must ship together: the old general workers run `discovery.crawl`
until the image carrying #816 replaces them, and the new service starts the lane loops. Do not deploy
an environment between #816 and this part (docs/design/T-950.md section 12).

After the first deploy that carries migration 0106, a contract migration can set `crawl_lane` and
`host_key` NOT NULL (the trigger already fills them on insert and when a board's address changes).
The compat gate needs `-- @contract set-not-null company_boards.crawl_lane released-in <deployed commit>`
for each column, so it waits for that deploy.

Pay columns (T-822): `jobs.pay_min` and `pay_max` (bigint) are the expand step for `comp_min` and
`comp_max`. Readers take `coalesce(comp, pay)`: a task on the old image still writes only `comp_*`,
so that column is the fresher one while a deploy rolls or after a rollback, and the new image leaves
it empty only when the figure does not fit 32 bits or there is none. One case stays: when a task on
the old image removes a job's pay, readers show the previous figure until a new task refreshes the
job. This is accepted: it ends by itself. The contract migration that drops `comp_min` and
`comp_max` waits for the first deploy.

## User-added pages before the visibility filters (T-894)

A careers page a person adds stays unconfirmed until an import or staff confirm it, and only that person sees its jobs. Boards written before T-894 have no record of who added them, so run `pnpm ops:backfill-user-boards` once with the worker connection before the first deploy of the filters. It gives each such board a company named from the board, moves its jobs, and records the person who added it. It is safe to run again and does not use the network. It prints `{"fixed":n,"remaining":n}`; `remaining` should be 0.

## Two boards with one source key (T-971)

Every board has one source key in `company_boards.source_key`: `ats:<system>:<slug>` for a board on
a hiring system, `site:<host>` for a careers page and `feed:<name>:<slug>` for a feed reader. The
database derives it from `ats`, `slug` and `url` on every insert and change, and a unique index
refuses a second row for the same source. Nobody writes the column by hand.

The migration that added the key stops when two existing rows share one, for example
`greenhouse/Acme` and `greenhouse/acme`, or `www.acme.com` and `acme.com` as careers pages. Its
error lists each key with the ids of its rows. Code never merges them, because jobs, matches and
people's own boards hang on each row. For each key:

1. Look at both rows and their open jobs:
   `SELECT id, ats, slug, url, retired_at, confirmed_via, (SELECT count(*) FROM jobs j WHERE j.board_id = b.id AND j.closed_at IS NULL) FROM company_boards b WHERE id IN (...)`.
2. Keep the row that is confirmed, or else the one with open jobs. Give the other a slug that says
   what it is, for example `UPDATE company_boards SET slug = slug || '.dup', retired_at = coalesce(retired_at, now()) WHERE id = '<the other id>'`.
   A retired board is not crawled, and its jobs close with the next sweep.
3. Run the migration again.

After the migration the same case cannot be created: an import or a person who names a known source
another way gets the existing board.

## The source finder's weekly report and its ticket (T-971)

The job `source_finder.weekly_report` counts the week that just ended (Monday to Monday, UTC) and stores one row in `source_finder_reports`. It runs daily and rewrites the same week, so a missed Monday is caught up. An administrator reads the last 12 weeks in the console under **New job sources** (`/crawl/sources`): sources added by finder, rejections by finder and reason, duplicates, employers found at a new address, each finder's budget use, and the dead share.

**The dead share** of a finder is the part of the boards it added in the last 90 days that are now retired or failing (3 or more failed reads in a row). The alarm `source-finder-dead-share` is a ticket, not a page: it fires when a finder with at least 10 such boards is above 50% two weeks running.

What to do with the ticket:

1. Open the report and find the finder. Compare its rejections by reason with earlier weeks: a rise in `not_live` or `no_jobs` on the way in usually comes before a rise in dead boards.
2. Look at a sample of its dead boards (`source_candidates` joined to `company_boards` on `board_id`, by `finder`). A pattern in the addresses (one hiring system, one kind of page) points at the rule to tighten in `packages/sources/src/finders`.
3. If no rule can be fixed quickly, leave `SOURCE_FINDERS` unset for the workers until one is. The finders and the checker stop; boards already added keep their normal crawl and retire by the usual rules.

Nothing is deleted by the report or by turning the finders off. Candidates are the registry's history and are kept.

## Crawl measures and their alarms (T-828)

The scheduled job `crawl.measures` (general role, every 10 minutes, scope `discovery`) writes the hour's row of
`crawl_measures` for each hiring system and sets the gauges below. Ratios are never stored: `crawlRatios`
(`packages/db/src/crawl-measures.ts`) divides, and a system with fewer than 20 active boards, or nothing to divide
by, publishes nothing ("no data", never 0% or 100%). Targets and thresholds live in `CRAWL_MEASURES`
(`packages/observability/src/alert-rules.ts`); the pass, the alarms and this page read them from there.
`crawl_latency_hourly` (kept 90 days) holds the counts of measures 3 and 4, added to by the role step and the
closing step in their own transaction; `crawl_measures` is kept 400 days.

**All of these alarms are tickets, not pages, and ship with actions switched off.** Turn them on two days after
part 1 (the ledger and the reasons) is live everywhere: until then a board is "never read" until a new worker has
read it, which takes up to one cadence (26.4 hours). The first load of many boards also sets off
`crawl-searchable-<system>`; a stalled step is caught sooner by `processing-lag-*` (T-824).

| Alarm                          | Fires when                                                                                  | What to look at                                                                                  |
| ------------------------------ | ------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------ |
| `crawl-coverage-<system>`      | under 95% of the listed postings are stored (target 98%)                                    | `listed` against `stored` in `crawl_measures`; `leftover` is "open here, not on the site"        |
| `crawl-coverage-drop-<system>` | coverage is 3 points under the same hour yesterday                                          | a bug that drops postings on the way in; compare `crawl_board_runs.written` and `quarantined`    |
| `crawl-listed-drop-<system>`   | the same boards list 20% fewer postings than a day ago                                      | the site changed (a shape change shows in `fail_reason`) or it lists less; coverage stays fine   |
| `crawl-freshness-<system>`     | under 90% of active boards read well inside twice their cadence, 2 hours (75% for `jsonld`) | paused and failing boards (`fail_reason`), a stale host                                          |
| `crawl-searchable-<system>`    | under 80% of new postings are searchable within an hour, 2 hours                            | the role step: `processing-lag-roles`; jobs without `role_id` older than an hour count as misses |
| `crawl-closed-<system>`        | under 80% of removed postings are closed within 36 hours, 6 hours                           | second listings: a board with open jobs at `missing_count >= 1` that is not read again           |
| `crawl-stale-host`             | one host with 5 or more active boards has fewer than half of them fresh                     | the host's pause (`crawl_host_holds`), its robots.txt or a bot check; the page names the hosts   |

Release order: the migration only adds. `app_ops_snapshot` keeps today's definition of a fresh board until part 4
(it then reads `read_ok_at`, not before part 1 has been live for two days).

## Crawl board actions (T-828 part 3)

`/crawl` lists paused boards; "Find a board" (`/crawl/board`) opens one board by system and slug. Admin role only; every action needs a ticket reference, is recorded as a board event and as an audit row (`crawl.recheck`, `crawl.pause`, `crawl.retire`, `crawl.restore`, actor `support:<staff>`), and is limited to 20 an hour per person (60 for recheck).

| Action  | Effect                                                                                                                                                                                                                   | Refused when               |
| ------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | -------------------------- |
| Recheck | The board is due now (host budget and holds still apply).                                                                                                                                                                | paused, retired            |
| Pause   | 7, 30 or 90 days, reason `operator`. A refresh already running writes nothing (the lease number is raised).                                                                                                              | paused, retired            |
| Retire  | You type the slug again. The board stops being read; other boards of the same system that share the company, or list postings stored under another board, are read in full at once and take over the postings they list. | retired                    |
| Restore | Only for a retirement by an operator. The next listing is read in full.                                                                                                                                                  | not retired by an operator |

A board an operator retired is brought back by nothing else: not a good health probe, not the feed pass. The jobs nobody took over are closed (reason `board_retired`, 500 a transaction) by the `crawl.measures` job once every sibling board has read since the retirement, or after 24 hours; they are not counted in the closed-within-36-hours measure. A restore before that closes nothing.

Before the first real retirement in production, count how many boards a retirement would wake. Retire makes every board of the same system with `elsewhere_count > 0` due at once (on Greenhouse that can be thousands), so read the number first and retire at a quiet hour if it is large:

```sql
SELECT ats, count(*) FROM company_boards WHERE elsewhere_count > 0 AND retired_at IS NULL GROUP BY ats ORDER BY 2 DESC;
```

A person who adds a board an operator retired is told "We cannot read that kind of page yet" (the closed code `unsupported`) and gets no row, so the retirement cannot be undone by adding the page again. Only Restore brings it back.

## The crawler page (T-828 part 3)

`/crawl` (admin role) shows, from `crawl_measures` (so opening it costs nothing): totals, the four measures per system with the counts behind each percentage and the state in words, and the last hour of each of the last 30 days. It reads live: failing boards by reason with a sentence for each code, the 50 worst boards by open jobs affected (a link opens the board), and the backlogs (due boards by lane, details waiting). The page says when the numbers were measured and warns when they are older than the job's schedule allows. A system with fewer than 20 active boards shows "no data", never 0% or 100%. The age of the oldest job at each step after the crawl is not on the page yet.
