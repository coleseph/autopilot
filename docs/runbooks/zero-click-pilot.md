# Zero-click pilot: the form census (T-958)

The pilot (docs/plan/17_W10_PLATFORM_PLAN.md) opens a hiring system to automatic sending only when its
record is complete. Step 1 is this census: how many live application forms carry a bot check, and of
which kind. Nobody has published that number, so we measure it. T-959 reads the report.

## What the tool does and never does

`tools/form-census` opens a sample of about 200 open application forms per system (Greenhouse, Lever,
Ashby), reads one value-free snapshot of each, classifies it with the runner's own detectors
(`detectChallenges`, `challengeClassOf`, T-954) and closes it.

- It never types, uploads, clicks or submits. The page it is given (`ReadOnlyPage`) has one call,
  `open`. A test scans the source for any call that could change a page.
- It opens a URL only if it is `https`, is not LinkedIn, Indeed or Glassdoor, and its host is exactly one
  of that system's application-form hosts (`FORM_HOSTS` in `census.ts`: `boards`/`job-boards` and their
  `eu` forms for Greenhouse, `jobs.lever.co` and `jobs.eu.lever.co` for Lever, `jobs.ashbyhq.com` for
  Ashby). Other hosts of the same system, such as `my.greenhouse.io` or `app.greenhouse.io` (sign-in and
  account pages), are not matched by suffix: a URL on one is counted as `refusedHost` and never contacted,
  not even for robots.txt. The browser also aborts any navigation of the page itself (every redirect hop)
  that leaves those hosts, so a redirect to a sign-in page or another site is never loaded. Scripts and
  frames the page loads, such as a vendor's check, still come from anywhere.
- It opens every page in a fresh, empty browser profile: no cookies, no storage, no sign-in. A page that
  asks for a sign-in counts as an interactive check (a login wall) and is closed.
- The browser aborts every request that is not a GET, so a script on a page cannot post anything,
  including to the application endpoint.
- It never touches, waits on or reads a check's token. The vendor's script loads as it does for any
  visitor, so the badge or frame is there to see; the tool then reads the DOM and leaves.
- It reads robots.txt first (the crawler's own `RobotsCache`) and skips a page that is not allowed. It
  keeps one request at a time per host, at least 5 s apart (`--min-interval-ms`), with the crawler's
  User-Agent (`AutopilotBot/1.0 (+<our site>/bot)`).
- The report holds counts and check kinds only: no URL, employer, job or field value.

## Running it (an operator, from the repo root)

1. Export the application-form URLs of open postings, per system, to `postings.json`:
   `{ "greenhouse": [...], "lever": [...], "ashby": [...] }`. Use the apply page of each posting. The
   tool picks the sample itself, spread over as many employers as there are (seeded, so `--seed 1`
   reproduces it).
2. Run it. A live run needs `--live`; without it the tool refuses and says why.

   ```
   pnpm tsx tools/form-census/cli.ts --live --contact-origin https://<our site> \
     --urls postings.json --out docs/pilot/form-census-YYYY-MM-DD.json
   ```

3. Commit the report. It holds no candidate data. Run it from a normal connection, not from the app's
   production network.

## What the report says

Per system: `sampled`, `refusedHost`, `skippedRobots`, `failed`, `noForm`, `forms` (the base for every share), `none`,
`passive`, `interactive` with their shares, `kinds` (per vendor, passive and interactive), and the
certification counts T-955 asked for: `accuracyCertification` (a field certifying the application is true
and complete), `aiUseCertification` and `anyCertification`. The certification fields come from the same
phrase lists the answer engine uses for `accuracy_attestation` and `ai_use_attestation`.

A check counts as passive only when it asks nothing of a person (a script badge, hidden frames, a hidden
response field). Anything uncertain is interactive, so the interactive share is an upper bound.

## Reading the forms: does our reader meet real ones (T-990, CO-6)

`--read-forms` runs the same tool in reader mode. It keeps every rule above, and adds: each form is read
with the parser the extension and the runner use, and for Greenhouse it is compared with the questions
the public posting data lists (one more GET per posting, after robots.txt and within the same per-host
interval). Lever and Ashby publish no questions, so for them a missed field is a control on the page
that the reader did not turn into a field. A page with an interactive bot check or a sign-in wall is
counted (`interactiveCheck`) and left unread. Only the first step of a multi-step form is seen, because
nothing is clicked. No test, runner or schedule starts it.

An operator runs it with `postings.json` as above, 50 postings per system (the default in this mode):

```
pnpm tsx tools/form-census/cli.ts --live --read-forms --contact-origin https://<our site> \
  --urls postings.json --out docs/pilot/form-reading-YYYY-MM-DD.json
```

The report holds, per system, `forms`, `unread`, `readWhole`, `compared`, `compareRefused`,
`compareFailed`, `missedRequired` (question labels) and `unknownKinds` (such as `input:range`):
counts, kinds and labels, never a value, URL or employer. A label that only one employer's forms
carried is counted as `(single employer)`, because it may hold that employer's name. The tool prints
those labels on the terminal only: read them there, and do not paste them into the repository.

**CO-6 closes** when, for each of the three systems, at least 40 forms were read, at least 95% of them
were read whole (a form in `unread` is one the parser could not read at all, and is never whole), for
Greenhouse `compared` is at least 30, and every label (named or withheld), every kind in
`unknownKinds` and every unread form has a fix or an issue that says why it stays a needs-you
question. Commit the report with the change that closes it.

## The in-app route: jobs employers write in the app (T-969)

The row `('autopilot', 'in_app')` in `send_routes` starts at `nobody`. It needs no census, because the form is our own. An operator opens it in this order, each step through the functions of `packages/db/src/send-routes.ts` on the operations login. There is no console page for them yet.

1. **Staging first.** Mark a staff organisation as a test one (`app_set_org_test`), list a job in it, and run the in-app fixture tests against staging. Outside production only a test organisation can receive anything.
2. **Owner, in production.** Mark the staff organisation there as a test one, set the pilot owner (`app_set_send_pilot_owner`), and open the route to `owner`. A test organisation receives only from the pilot owner.
3. **Twenty sends.** The owner approves twenty applications to jobs of the test organisation and the worker sends them. After each one, a member of that organisation opens the application in the employer app within 72 hours and compares it with the candidate's receipt. Then record it with `app_record_in_app_pilot_run`. The database accepts it as good only when the worker sent it, the stored copy is the one on the receipt and the employer opened it. If anything looked wrong, record `wrong_submit` or `unclear` instead: the count starts again.
4. **Review and open.** Record the review of the deployed commit (`app_record_pilot_review`) after the twentieth send, and set the route to `everyone`. The database refuses if any of this is missing.

Closing the route (`app_close_send_route`) also moves the sends that were waiting to one click, and sends made before the close no longer count.

## Tests

Fixtures only: `tools/form-census/census.test.ts` (classification, sampling, politeness, the read-only
surface), `reader.test.ts`, `reader.e2e.test.ts` (reader mode) and `census.e2e.test.ts` (the fake Greenhouse, Lever and Ashby sites in a real browser, a POST
blocked at the browser, and the refusal to start a live run without its flags).

# Opening a send route, system by system (T-959)

Automatic sending is decided per hiring system (`greenhouse`, `lever`, `ashby`) and per route
(`runner`, `extension`) by one row in `send_routes`. Every row starts at `nobody`. This is the only
switch: no environment value, config key or admin page opens a route (docs/design/T-959.md D3).
The steps below are for one system and one route. Do them again for the next one.

A route opens to everyone only when the database itself finds the record complete. Nobody can
assert it. Until T-959 and T-953 part 2d are finished and cole has said so, stop before step 6: a
route stays at `owner`.

## Where to look

- Admin console, **Send routes** (`/send-routes`, administrators only). It reads and never writes.
  For each system and route it shows who may send, each part of the record, the last health check
  and whether the route is held. It shows no user: whether an owner is set, never who.
- `Export as JSON` on that page, then
  `node --experimental-strip-types tools/auto-gate/gate.ts routes <export.json>` prints one line per
  route with what its record still lacks. It exits 1 if a route is open to everyone without a
  complete record or if a route is held. It reads the file only.

## How an operator writes

Every write is a database function owned by the migrator and granted to `autopilot_ops` only. Use
the incident switch login (`autopilot_ops_login`, docs/runbooks/infra.md), in one transaction:

```sql
BEGIN;
SET LOCAL ROLE autopilot_ops;
SELECT set_config('app.system_scope', 'ops_switch', true);
-- one of the calls below; <staff> is your own staff_users id, <trace> a fresh trace id
COMMIT;
```

Each call checks that `<staff>` is an active staff member, writes an audit event with the trace id
and refuses anything the record does not support.

## The steps

1. **Census.** Run the form census above and commit the report. Record it:
   `SELECT app_record_pilot_census('<ats>', '<sha256 of the report file>', <forms>, '<YYYY-MM-DD>', '<staff>', '<trace>');`
   It counts for 90 days and needs at least 150 forms.
2. **Owner.** The pilot owner is one user, cole. Set it once:
   `SELECT app_set_send_pilot_owner('<user id>', '<staff>', '<trace>');`
   Changing the owner closes every route that is open to the owner.
3. **Open to the owner.** First see that the terms register holds a current confirmation for the
   system (admin console, Terms; T-953): without one no application is placed for automatic
   sending, whatever the route says. Then:
   `SELECT app_set_send_route('<ats>', '<route>', 'owner', false, '<staff>', '<trace>');`
   From now on the daily health check must run for this route (see "Held" below).
   **Invisible bot checks on the route `runner` (T-1022).** The fourth argument is the system's
   invisible-check switch. It starts `false`: the runner then hands every form with a check back
   to the person, and only forms without one are sent. **On the route `runner` it stays `false`
   until part 3b of T-1022 (the kind of check stored by the server and used by the pilot record)
   is on main and deployed,** whatever else this step says. Set it to `true` for the owner
   (`app_set_send_route('<ats>', 'runner', 'owner', true, ...)`) after three watched runs without
   a check that the page confirmed; this step does not wait the 72 hours. If the T-958 count shows
   that fewer than 1 in 10 of the system's forms have no check, start with `true` instead, one run
   at a time, the next only after the page confirmed the last. Not before the system's check can
   load in the runner (docs/runbooks/auto-runner-gate.md, "Bot checks the runner cannot load").
   The server reads the switch when the attempt starts and again at the click, and the click is
   refused when it is not exactly `true` for a page with an invisible check. Nothing about the
   browser is ever changed in order to pass more checks.
4. **Watch 20 runs.** The owner sends real applications of their own; a staff member watches each.
   This step is production only, and every send goes through SubmitGate. No test, development or
   staging environment ever runs it: nothing outside production submits to a real employer.
   After each one: `SELECT app_record_pilot_run('<attempt id>', NULL, '<none|passive|interactive>', '<staff>', '<trace>');`
   With `NULL` the database decides: the run is `ok` only if the page confirmed the send **and** an
   employer confirmation email was matched within 72 hours, so record a run three days after it. The
   watcher can pass only a bad verdict (`wrong_submit`, `unclear`, `check_mishandled`). Any bad run
   sets the count back to zero. The record needs the last 20 to be `ok`.
   A run that was sent and whose report also names a check (result `submitted` with `challenge`
   set: a bot check was asked for after the runner's last look and could not load, T-1022) is
   recorded by the watcher as `check_mishandled`, never left to count as `ok`.
   **For a runner attempt, also record what it cost** (T-759), once it has ended:
   `SELECT app_record_pilot_measure('<attempt id>', <runner image size in bytes>, '<staff>', '<trace>');`
   The image size is the deployed runner image's `imageSizeInBytes`
   (`aws ecr describe-images --repository-name <runner repository> --image-ids imageTag=<deployed tag>`).
   The database works out the minutes from the attempt's own start and end and copies the check the
   runner reported (`none`, `captcha`, `email_code`, `login_wall` or `other`). The row holds no
   person, employer or answer, is written once per attempt, and does not count toward opening a
   route. To read the pilot's cost:
   `SELECT ats, count(*), avg(runner_minutes), max(image_bytes), count(*) FILTER (WHERE check_met <> 'none') AS stopped FROM send_pilot_run_measures GROUP BY ats;`
5. **Review.** A reviewer reads the deployed commit's send path and the 20 runs, then:
   `SELECT app_record_pilot_review('<ats>', '<route>', '<deployed commit sha>', '<YYYY-MM-DD>', '<staff>', '<trace>');`
   It counts only if it names the commit that is deployed now (the deploy passes
   `DEPLOY_COMMIT_SHA`; a deploy without it clears the commit) and is recorded after the 20th run.
   A new deploy needs a new review.
6. **Open to everyone.** Only with cole's go-ahead, and only when Send routes shows
   `Record complete: yes`:
   `SELECT app_set_send_route('<ats>', '<route>', 'everyone', false, '<staff>', '<trace>');`
   The function recounts the record in the same call and refuses if any part is missing.
   Passive bot checks (`true` as the fourth argument) need five of the 20 runs to have met a passive
   check, and ADR-0034: never an interactive check, never a disguise.

## What watches an open route

The daily job `send_route_health` compares, per open route, the share of automatic sends and of
hand sends that got an employer confirmation email within 72 hours:

- window: sends in the last 28 days that are at least 72 hours old, from people with Gmail connected;
- minimum: 100 automatic and 100 hand sends; below that it records `insufficient_sample` and
  changes nothing;
- it closes the route when the upper bound (99%) of automatic minus hand is below -0.05, that is,
  when automatic sends are confirmed clearly less often;
- it never opens or widens anything.

A send with no intent, a duplicate send or a mishandled check closes the route at once.

Closing sets the route to `nobody`, moves that system's queued automatic applications back to one
click with a reason the person sees, tells the affected people, and raises the `send-route-closed`
alarm. An operator closes a route the same way at any time:
`SELECT app_close_send_route('<ats>', '<route>', 'operator', 'support:<staff>', '<trace>');`

**Re-opening needs a new record.** Only runs and reviews after the last close count, so steps 4 and
5 are done again in full.

## Held: the alarm `send-route-held`

An open route with no health check row and no change of its own for 48 hours reads as closed to
everyone, the owner included. Nothing is written: the row still says `owner` or `everyone`. Send
routes shows `Held since`, and the alarm fires when a hold has lasted more than a day.

1. Look at the scheduler: is `send_route_health` running (alarm `scheduler-stale`, the job's last
   run in `job_runs`)? Fix the job. The first health row it records lifts the hold; no operator
   step re-opens the route.
2. If the job cannot be fixed soon, close the route (`operator`) so that the page, the people's
   queues and the record all say the same thing.
3. Do not lift a hold by touching `send_routes`: no role but the migrator can, and a route with no
   working health check must stay shut.

## Before the browser route opens (T-957)

The extension's send route (`extension` in `send_routes`) opens per hiring system with its own record,
measured from its own runs. Runs of the cloud runner do not count for it, and the other way round.
Before step 3 above for this route, on the build that will run it:

1. **Extension version.** The published build is the one with the send module, and the API's minimum
   extension version is not below it.
2. **Greenhouse only: the MyGreenhouse markers.** Open a real application page twice, signed out and
   signed in to a real person's own MyGreenhouse account (cole's), never one made for this check. Only
   open and read the page: fill nothing and press nothing. Read the page's facts (`send.page`) with the extension's
   developer tools. Signed out must say `signedIn: false`, signed in `true`. If either is wrong, the
   Greenhouse route stays closed and `isGreenhouseSignedIn` is fixed first.
3. **The pages after the press.** The extension calls an application sent when it sees the system's
   confirmation page, and rejected when it sees an error there. Both were read from fixtures only.
   Compare the confirmation page in the first watched real send. Compare the error page only when a
   real send happens to meet one, or on a board of our own with that system. **Nobody provokes an
   error on an employer's form**: a press that is not a real application of a real person is a test,
   and tests never reach an employer. Until an error page has been seen on a system, treat "rejected"
   from the extension there as "check this one".
4. **Watch the tab.** The form opens in the background, in the group named Autopilot. It is filled,
   sent and closed without taking focus.
5. **The first real send is watched** with the same steps as the runner's first one
   (docs/runbooks/auto-runner-gate.md). There is no shorter path for the extension.

A run counts only with a used permit. "Check this one" in the person's list means that the browser
pressed Submit and saw neither a confirmation nor an error. Look for the employer's email before
marking such a run.
