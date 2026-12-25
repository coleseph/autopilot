# Phone app health: crashes, start time, slow screens and failed calls (T-936)

Design: docs/design/T-936.md. The app reports to our own API only: there is no crash or analytics
SDK (MD-09). The SLO and the alarms are in `slo.md`; this page is how to read them and what to do.

## Where the data comes from

The app posts a small batch of events to `POST /v1/client/events` (signed in, phone audience,
6 batches a minute per user, 20 events and 16 KB a batch). The API checks each event against the
closed schema in `packages/contracts/src/client-events.ts`, counts it, and writes one
`client.event` log line per event. The line has no user id, pairing id, IP address or user agent.

| Event         | Metric                                                      | Log fields besides the common ones                                     |
| ------------- | ----------------------------------------------------------- | ---------------------------------------------------------------------- |
| `app.start`   | `mobile.sessions` (scaled by `sample`), `mobile.cold_start` | `coldStartMs`, `sample`                                                |
| `app.crash`   | `mobile.crashes` by `crash_kind`                            | `crashKind`, `errorClass`, `screen`, `uptimeMs`, `restarted`, `frames` |
| `screen.slow` | `mobile.screen_slow` by `screen`                            | `screen`, `renderMs`, `sample`                                         |
| `call.failed` | `mobile.call_failed` by route, status class and error code  | `route`, `status`, `errorCode`, `durationMs`, `callTraceId`            |

The common fields are `clientEvent`, `sessionMs`, `platform`, `osMajor`, `appVersion` and
`buildId`. A version the API does not know (older than the T-914 minimum, or newer than the API)
is counted as `app_version=other`.

## The dashboard row

The `autopilot-<env>` dashboard has a "Phone app" row:

- Crash-free sessions per platform, hourly. Only `js_fatal` crashes count; `js_nonfatal` and
  `unhandled_rejection` are on the log only. A quiet hour with few sessions swings hard: read it
  next to the 7-day figure at the bottom of the row.
- Cold start p50 and p95 per platform, with the alarm line at 4 s.
- The 10 screens with most slow renders, and the 10 route, status class and error code
  combinations with most failed calls. A `network` status class is a call that got no response at
  all (timeout, offline).

## Reading a crash

1. In CloudWatch Logs Insights on the API log group:

   ```
   fields @timestamp, platform, appVersion, buildId, errorClass, screen, frames
   | filter event = "client.event" and clientEvent = "app.crash" and crashKind = "js_fatal"
   | stats count() by errorClass, buildId, screen
   ```

   One build and one screen is a bug in that release. Every build at once points at the API: a
   response the app cannot parse, or a contract change.

2. Copy one whole log line and symbolicate it with your operator SSO session:

   ```
   AWS_PROFILE=autopilot-prod-operator pnpm mobile:symbolicate \
     --bucket autopilot-prod-mobile-symbols-<account> --event '<the log line>'
   ```

   It copies `symbols/<buildId>/<platform>/js/<bundle>.map` from the private symbols bucket and prints each
   frame as function and file. A frame that says `no map` is a bundle the release did not upload;
   `no mapping` is a position outside the app's own code (React Native or Hermes internals). For a
   local build pass `--map <file>` instead of `--bucket`.

The release workflow (T-939) uploads the Hermes source maps, the iOS dSYM and the Android R8
mapping to that bucket. Both platforms share a build id, so the layout is per platform:
`symbols/<buildId>/<ios|android>/js/<n>.map` (composed Hermes maps, 0 is the main bundle),
`symbols/<buildId>/ios/dsym/` and `symbols/<buildId>/android/mapping.txt`. It uses its own role, `autopilot-<env>-mobile-symbols`, which may only put
under `symbols/`. GitHub can assume that role only from the `mobile-release.yml` workflow, in the
`mobile-release-<env>` environment, on a `mobile-v*` tag: the role trust checks `sub`,
`environment` and `job_workflow_ref`. The bucket policy denies every other principal a put, an ACL
change or a delete, and the main-branch deploy roles have no access to the bucket.

The upload runs in its own job, never in the signing jobs' `mobile-release` environment. Before any
workflow step assumes the role (T-939):

- `mobile-release-dev` and `mobile-release-prod` get the same protection as `mobile-release`
  (cole as required reviewer, no admin bypass, `mobile-v*` tags only), on cole's checklist and
  checked by `mobile-env-check.sh`, so a release fails closed if one is unprotected.
- They hold no signing or store secrets.
- The upload job's environment name is pinned in `mobile-release.test.ts`.

The repository is public, so symbols leave CI only as a 1-day artifact (`symbols-<buildId>`)
verified against the build attestation: the upload job checks the download's sha256 against the
attested one before any put. The bucket keeps them 400 days, longer than a release stays in the
stores.

## Native crashes

Native crashes (Swift, Kotlin, out of memory, watchdog kills) never reach our API. Look in Xcode
Organizer (Crashes) and in the Play Console under Android vitals, Crashes and ANRs. Both collect
reports under the user's own OS-level consent. Match them to our builds by version and build
number.

## Fixing a crash loop

There are no over-the-air updates (MD-07). When a release crashes on start:

1. Halt its staged rollout in App Store Connect and the Play Console.
2. Ship a fixed build through the normal release.
3. If the broken build is already on many phones, raise the minimum version (the T-914 switch) to
   the fixed build, so the broken one shows the update screen instead of crashing.

If the crashes come from an API change, roll back the API first (`deploy.md`).

## A support call with an error reference

The app's error screen shows an 8-character error reference: the start of the failed call's trace
id. Search the API log group within 10 minutes either side of the time the person gives:

```
fields @timestamp, route, status, errorCode, callTraceId
| filter event = "client.event" and clientEvent = "call.failed" and callTraceId like /^<reference>/
```

The `callTraceId` is also the API's own request id (`x-request-id`) when the call reached the API,
so the API's lines for that request are found by the same id.
