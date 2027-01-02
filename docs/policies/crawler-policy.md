# Crawler policy

- **Owner:** discovery (T-714). **Code:** `CRAWL_POLICY` in `packages/sources/src/core/crawl-policy.ts`. A test (`crawl-policy.test.ts`) pins the code to the tables below, so neither changes alone.
- **Changing it:** a limit may only go down without review. Raising any limit needs a policy change reviewed by the watchdog (Opus review), in the same PR as the code change.

## What we fetch

- Public job-board APIs that the ATS documents for this purpose (Greenhouse, Lever, Ashby, SmartRecruiters, Workable), and company career pages that publish jobs (Recruitee hosts, JSON-LD career pages).
- One page of an employer's own careers site, only to repair a link (T-822): when a posting's careers link is `http`, we ask the `https` form of that link once per host and refresh, as a crawled page (robots.txt and the `company` limits apply). If it answers, the link is stored as `https`; if not, or if it is refused, the hiring system's own page for the posting is stored instead. Nothing is retried and no page content is kept. One refresh checks at most 5 different hosts this way; past that, the hiring system's own page is stored without asking. LinkedIn, Indeed and Glassdoor are never asked, and a link to one of them on a hiring system's board is replaced by the system's own page.
- To find new sources (T-971): Common Crawl's public URL index at `index.commoncrawl.org`, of which we read only the `url` field of each record and never a stored page, and the homepage of a company we know plus at most one careers link on the same host. See "Finding new sources" below.
- Never LinkedIn, Indeed or Glassdoor (ADR-0011).
- Never anything behind a login, CAPTCHA, bot challenge or email code.
- A further hiring system (T-973: Workday, Personio, JazzHR, BambooHR, Teamtailor, iCIMS) only after its terms and robots.txt are read and a note in `packages/sources/src/ats/reading-notes.ts` says it may be read. The note names the terms address and the day it was read. A test refuses a reader without such a note.

### Hiring systems we do not read

| System  | Read on    | Why not                                                                                                                                                                                                                                                             | What would change it                                                            |
| ------- | ---------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------- |
| Workday | 2026-12-31 | Workday documents no public listings API. Its Online Terms of Service (last updated 08/13/2026) forbid robots, data gathering and unapproved applications on its sites, and do not say whether employers' careers sites on myworkdayjobs.com are among those sites. | A lawyer's answer on whether the terms reach those sites, or Workday's consent. |

### Hiring systems a note allows

| System     | Read on    | What is read                                                                                                                                                                                 | State                                                                                                                                                                                                                                                                               |
| ---------- | ---------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Teamtailor | 2026-12-31 | The public job feed of a company's careers site (`<co>.teamtailor.com/jobs.rss`), which Teamtailor's help centre offers for sharing jobs elsewhere. Crawl mode: robots.txt is checked first. | Read by the crawler since T-973 part 3, in the company-site lane with each employer's host as its own budget. Only `<co>.teamtailor.com` is read: a careers site on the employer's own domain or on a regional host is not a Teamtailor board here. Applying stays with the person. |

A person can still add a Workday job by its link, and applying there stays with the person (ADR-0003).

## Per-host limits

All workers share these limits through one budget (Valkey, `SharedHostLimiter`). They are what we promise, not the most a host would tolerate.

| Host class | Hosts                                                                                                                             | Window | Requests per window | Hourly cap | In flight per worker |
| ---------- | --------------------------------------------------------------------------------------------------------------------------------- | ------ | ------------------- | ---------- | -------------------- |
| `ats_api`  | `boards-api.greenhouse.io`, `api.lever.co`, `api.eu.lever.co`, `api.ashbyhq.com`, `api.smartrecruiters.com`, `apply.workable.com` | 1 s    | 2                   | 6,000      | 2                    |
| `company`  | every other host (per-company hosts such as `<co>.recruitee.com`, career pages)                                                   | 2 s    | 1                   | 600        | 1                    |

Overrides (each may only lower its class's limits): one, for `index.commoncrawl.org`, in the table under "Finding new sources" below.

## Rules that always win

1. **Retry-After.** A 429 or 503 pauses the host for every worker until Retry-After (clamped to 24 hours), or an exponential backoff from 30 seconds to 1 hour when the server sends none.
2. **robots.txt.** Crawled pages are fetched only where robots.txt allows (RFC 9309). A `Crawl-delay` that is stricter than the table lowers the host to one request per delay (at most one an hour). ATS API hosts are called through their public APIs and never robots-checked, so they always keep the class budget. The shared per-window slot is keyed by the window length, so while two workers disagree on a host's Crawl-delay (one has robots.txt cached, one not yet) each can admit one start per its own window: per-window politeness for that host can briefly double. The hourly cap is shared regardless, and the disagreement ends once both have the robots entry.
3. **Fail closed.** When the shared budget cannot be reached, nothing is fetched. Workers never fall back to per-process limits.

## Finding new sources (T-971)

Three finders propose candidate sources; none of them writes a job or a board. Each run stops at the first of its limits and the next run resumes where it stopped. The limits are `FINDER_BUDGETS` in `packages/sources/src/finders/budgets.ts`, pinned to this table by `budgets.test.ts`. They come on top of the per-host limits above, which every request of a finder also draws from. The finders run only where `SOURCE_FINDERS=1` is set; the index finder needs `SOURCE_FINDER_INDEX=1` as well. A request in this table is one request on the wire: each redirect a fetch follows counts as one more, up to the fetcher's redirect limit.

<!-- finders:begin -->

| Finder         | Requests per run | Megabytes per run | Minutes per run | Items per run | Hours between runs |
| -------------- | ---------------- | ----------------- | --------------- | ------------- | ------------------ |
| `common_crawl` | 200              | 50                | 20              | -             | 24                 |
| `homepage`     | 1,500            | 150               | 30              | 500           | 6                  |
| `posting_link` | 0                | 0                 | 5               | 10,000        | 1                  |

<!-- finders:end -->

The one per-host override, pinned to `CRAWL_POLICY.overrides` by `crawl-policy.test.ts`:

<!-- overrides:begin -->

| Host                    | Window | Requests per window | Hourly cap | Why                                                          |
| ----------------------- | ------ | ------------------- | ---------- | ------------------------------------------------------------ |
| `index.commoncrawl.org` | 2 s    | 1                   | 300        | A shared public service that asks clients to pace themselves |

<!-- overrides:end -->

- **`common_crawl`** asks only `index.commoncrawl.org`: the list of crawls, then one query per hiring-system address pattern against the newest crawl, one page a request. It reads each crawl once and never an older one. After a crawl is read to the end it makes no request for 7 days, then looks for a new crawl. A 503 or any answer it does not understand ends the run with the cursor unchanged, so the next try is a day later.
- **`homepage`** makes at most three requests for a company: `robots.txt`, the homepage, and one careers link on the same host. It obeys `robots.txt` for the homepage too, runs no scripts and follows nothing else. A homepage that redirects to another site is not read further; one that redirects to another host of the same site (say `www.`) is used only when that host's `robots.txt` allows it too, which is one more request.
- **`posting_link`** makes no request. It reads addresses already in our data.
- An address on LinkedIn, Indeed, Glassdoor or another job board is never proposed and never fetched by any finder.

**Common Crawl's terms.** Terms of Use at `https://commoncrawl.org/terms-of-use`, last updated 2024-03-07, read 2026-12-31. They grant a limited licence to use the service, forbid interfering with or disrupting it and forging headers, set no attribution rule, and neither permit nor forbid commercial use: they recommend legal advice before any use, commercial use included. That question is on the list for the lawyer, and the index finder's own switch, `SOURCE_FINDER_INDEX`, stays off until it is answered; the other two finders do not wait for it. Their FAQ (read the same day) asks clients of the index server to pause between calls, not to run several at once, to send a proper User-Agent, to slow down on a 503, and to wait 24 hours when blocked. One run at a time (a lease), one request every 2 seconds, our usual User-Agent and the daily cadence meet each of these.

### Checking a found source before it is crawled (T-971)

A candidate becomes a board only after the checker (`source_finder.check`, every 30 minutes, at most 50 candidates a run, behind the same `SOURCE_FINDERS` switch) passes it through five steps, cheapest first. The first step that fails ends the check with its reason, and the candidate never reaches a crawl lane.

1. **Policy, no request.** The address must still give the same source key. LinkedIn, Indeed and Glassdoor (`terms`), feeds, job boards and unsafe addresses (`forbidden_host`), and sources we have no reader for, such as a company's own careers site (`unsupported`), stop here.
2. **robots.txt**, for a source we would read as pages. A disallow is `robots_disallowed`; a file that cannot be read is `robots_unreadable` and is tried again. A hiring system's documented public API is not subject to this step, as for the crawl.
3. **Live.** One listing request through the system's own reader. A 404 or 410 is `not_live`. A bot check is `bot_check`: it is met once and never retried with anything changed.
4. **Has jobs.** An empty listing is `no_jobs`. The listing is counted and discarded; the checker stores no posting.
5. **Not known under another address.** When the place a candidate was found names a company we have a confirmed board for, the two listings are compared by title and place. An overlap of 0.8 or more on at least 3 jobs makes the candidate a `duplicate` of a live board, or the new home of a retired or failing one (recorded as `moved_from_board_id`). A company a person added is never matched.

Every candidate address is untrusted, also one a person submitted: a company's own site stops at step 1 with no request, the hosts we never automate are refused on every redirect hop by the fetcher, and a run checks at most 50 candidates, each with at most a robots.txt and one listing request. Boards another search proposes as where a retired board's employer moved (`board_proposals`, T-829) enter here as candidates of the finder `board_move`, at most 20 a run, and get their outcome written back.

**Confirming.** A board the checker accepts is asked once against the shared company check (`checkDomainLink`, T-894): only when a registry company's own front page links to the board does it become that company's, at most three companies and three requests each. The jobs of a retired board, a matching name or a matching slug never give a board a company.

A failure that may pass (an unreadable robots.txt, a timeout, a server error) is tried again after 1, 3 and 7 days and then turned down. Other reasons stand for 90 days; after that a finder that sees the source again reopens it, except `forbidden_host` and `terms`, which stand while the rule does. When the shared host budget is down the run stops and gives its candidates back unchecked.

**A board the checker adds is not confirmed.** It gets a company of its own, named from its address, and `confirmed_via` stays empty, so by the rule for boards people add (T-894) its jobs are crawled but shown to nobody until the board is confirmed. Chosen on 2026-12-31 over showing such jobs as unverified, or not crawling them: it is the safest of the three and easy to loosen later.

## Identification

The User-Agent is `AutopilotBot/<version> (+https://<product domain>/bot)`: the product name and a contact page on the product's own domain. It never carries a personal name or email address.

## Capacity at the seeded registry size

Steady state for 9,000 boards (T-714 §6), from `capacityRows()` in `packages/sources/src/core/capacity.ts`. Cold start is the time to drain a first full pass (every list and every detail) at the hourly cap.

<!-- capacity:begin (generated by pnpm gen:capacity) -->

| Host                       | List req/h | Detail req/h | Total/h | Cap/h | Headroom | Cold start |
| -------------------------- | ---------- | ------------ | ------- | ----- | -------- | ---------- |
| `boards-api.greenhouse.io` | 990        | 1,296        | 2,286   | 6,000 | 62%      | 30.8 h     |
| `api.lever.co`             | 440        | 0            | 440     | 6,000 | 93%      | 0.3 h      |
| `api.eu.lever.co`          | 33         | 0            | 33      | 6,000 | 99%      | 0.0 h      |
| `api.ashbyhq.com`          | 264        | 0            | 264     | 6,000 | 96%      | 0.2 h      |
| `api.smartrecruiters.com`  | 211        | 259          | 470     | 6,000 | 92%      | 6.2 h      |
| `apply.workable.com`       | 110        | 0            | 110     | 6,000 | 98%      | 0.1 h      |
| `<co>.recruitee.com`       | 0          | 0            | 0       | 600   | 100%     | 0.0 h      |

<!-- capacity:end -->

### Lanes (T-950)

The crawl runs one loop per lane in a `crawl` worker (`CRAWL_LANES`, `packages/sources/src/core/lanes.ts`). Each lane's slots are fixed, so a lane whose sources hang fills only its own slots. Throughput is slots x workers x 3,600 / mean seconds per refresh. The per-host caps above stay the binding limit. Inside a lane the slots are shared fairly (T-823): one host holds at most the share its request budget can feed (4 of the 16 feed slots for a hiring-system API, 1 for a company host, never more than half a lane), and a free slot goes first to a host that holds none, so a busy hiring system cannot keep the others from being read. Waiting for a host is not a failure: when a host is paused or its budget only opens after a refresh's deadline, the board is given back with the time the host opens, with no failure count and no backoff. A board somebody is waiting on (an open job with a title an active profile targets, or an application under way on one of its jobs) is checked every 6 hours at most; the others up to every 24 hours.

<!-- lanes:begin (generated by pnpm gen:capacity) -->

| Lane             | Slots per worker | Refreshes needed/h | Throughput/h (3 workers) | Headroom |
| ---------------- | ---------------- | ------------------ | ------------------------ | -------- |
| `ats_feed`       | 16               | 1,936              | 144,000                  | 74x      |
| `company_site`   | 8                | 77                 | 24,000                   | 312x     |
| `job_board`      | 2                | 0                  | 2,700                    | n/a      |
| `source_finding` | 2                | 0                  | 2,700                    | n/a      |

<!-- lanes:end -->

### Lists first, details afterwards (T-821)

A refresh asks a board only for its list and stores every posting from it. The detail of a posting (its application form, and on some systems its pay or full text) is read afterwards from a queue, 10 postings of one board at a time, under the same per-host limits as every other request: a detail read never has a budget of its own. A slot reads details only when no board of its lane is due, so lists always come first, and one worker reads one batch per host at a time. So a board is never too large to store: its postings are visible after one list request, and the cold start column above is the time until every detail has been read, not until the jobs are stored. Order in the queue: postings someone wants (an application under way, a title an active profile targets, or a job a user has in their queue view) first, then new postings, changed ones, and the weekly re-read last. Until a posting's form has been read it cannot be drafted or sent, and its job line says that the form is still being read. A bot check or a robots.txt refusal met while reading details pauses the board exactly as in a refresh, and is never retried or worked around.
