# Loading the job database (T-834)

`pnpm ops:bootstrap-jobs` takes an empty job database to a full one. Nothing has loaded the real
employer directory yet; this is the first contact with real hosts at volume, so it goes in stages and
stops by itself. The real run waits for the first deploy.

## What it does

1. Checks `DATABASE_URL` and `ENV`. It refuses `ENV=prod` unless you add `--i-mean-production`.
2. Imports the company directory file (`--file`, JSON or CSV). Boards already stored are never added
   again, and the command prints the directory's CC BY 4.0 attribution. Keep that line wherever the data is shown.
3. Holds the new directory boards back (`due_at = 'infinity'`), so no worker claims one.
4. Releases them in stages (default 100, then 1,000, then all; `--stages 100,1000,all`). After each
   stage it waits until 95% of the released boards have been looked at, then reads the crawl ledger (T-828).

It reaches no hiring system itself; the crawl workers do, at their own budgets.

## Running and resuming

```
DATABASE_URL=... ENV=staging pnpm ops:bootstrap-jobs --file directory.csv
```

The same command resumes after a kill, a reboot or a stop: the state is in the database, and a second
import adds nothing. Exit codes: `0` done, `3` the stage has not settled within the hour (run it again later),
`4` stopped on a limit, `2` bad use.

## What is normal at each stage

- **100 boards**: most are read within minutes. A few failing boards (gone, no jobs) are normal; the
  tool stops above 15% failing, or when over half of one hiring system's looked-at boards fail (at least 5 boards).
  That is a bad connector: read the reason shown, fix it, run the command again.
- **1,000 boards**: the per-host budgets now matter. A host on hold means a budget was passed: the tool stops.
  Wait for the hold to end, or lower the lane's slots, then run again.
- **All**: the cold start takes the hours `docs/policies/crawler-policy.md` (capacity table) lists. Watch the
  crawler page (`/crawl`) and the alarms; the tool has nothing left to do once the last stage settles.

## When it stops

| Reason shown                                     | What to do                                                                                                                                 |
| ------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------ |
| N of M looked-at boards fail                     | Open the crawler page, group failures by reason, fix the connector or the list, run again. Boards already released stay released.          |
| the X connector fails                            | As above, for one hiring system. Retire or pause its boards if it is the site, not us.                                                     |
| boards are paused (bot check, robots.txt, terms) | Read each on the crawler page. Never work around a bot check: the board stays paused. Raise `maxPaused` only after you have read them all. |
| hosts passed their budget                        | Wait for the holds to end; do not raise a budget without the crawl-budget owner.                                                           |

## Steps only cole does himself

- Download the directory file from its source (CC BY 4.0) and keep the licence notice with it.
- Provide the production `DATABASE_URL` with the worker login, and set `ENV=prod` for the real run.
- Say yes to `--i-mean-production`; no agent passes it.
- Confirm the aggregator feeds' keys and terms (`job_sources` rows and the terms register) before the last stage.
- Read each paused board and each stopped stage before running again.
