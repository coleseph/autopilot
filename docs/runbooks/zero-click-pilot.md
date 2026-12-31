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
