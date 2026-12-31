# Mobile release (T-939)

The phone app reaches the stores only through three workflows. Design: docs/design/T-939.md.

- `.github/workflows/mobile-release.yml` runs on a pushed `mobile-v*` tag. It builds the app once
  with no secrets, attests the unsigned build, signs it in the protected `mobile-release`
  environment, uploads it to TestFlight and the Play internal track, and records the signed hashes
  in a GitHub release named after the tag. A manual dispatch is a dry run: it builds and checks
  signing with a throwaway key, and never uploads.
- `.github/workflows/mobile-promote.yml` is dispatched by hand. It moves a build that is already in
  the store through the rollout, in the protected `mobile-promote` environment. It never builds or
  uploads.
- `.github/workflows/mobile-cert-expiry.yml` runs monthly. It opens an issue 30 days before the
  Apple distribution certificate expires.

No developer machine holds a signing key or a store credential, and none can upload a build.

## One-time setup (cole)

These steps block only the first store upload; the dry run works without them. The same list is in
docs/plan/mobile/02_DECISIONS.md under "Steps only cole can do".

1. **Store accounts.** Apple Developer Program and Google Play Console on the company accounts (MD-03),
   with 2-step verification. Create the app record in each, with bundle id and package
   `com.autopilotjobs.app` (the prod variant, `apps/mobile/src/config/variants.ts`).
2. **Play App Signing.** Turn it on when you create the Play app, so Google keeps the app signing key.
   Generate the upload key locally, once, and keep a copy in the company password manager:
   `keytool -genkeypair -v -keystore upload.jks -alias upload -keyalg RSA -keysize 4096 -validity 9125`.
   Register its certificate as the upload key in Play Console.
3. **Apple certificate and profile.** In the developer portal, create an Apple Distribution
   certificate and an App Store provisioning profile for `com.autopilotjobs.app`. Export the certificate
   with its private key as a `.p12` with a password.
4. **App Store Connect API key.** Users and Access, Integrations, App Store Connect API: a team key
   with the App Manager role. Download the `.p8` (it can be downloaded only once). Note the key id
   and the issuer id.
5. **Play access without a key file (D7).** In a Google Cloud project owned by the company:
   - create a workload identity pool with an OIDC provider for `https://token.actions.githubusercontent.com`,
     with the attribute condition `assertion.repository == 'coleseph/autopilot' && assertion.environment in ['mobile-release', 'mobile-promote']`;
   - create a service account with no Google Cloud roles, and let the pool impersonate it
     (`roles/iam.workloadIdentityUser` on the service account, for the principal set of that pool);
   - enable the Google Play Android Developer API;
   - in Play Console, Users and permissions, invite the service account's email with the "Release
     manager" permissions for this app only.
6. **Environments.** GitHub, Settings, Environments. Create `mobile-release`, `mobile-promote`,
   `mobile-release-dev` and `mobile-release-prod`, each with:
   - Required reviewers: cole (and one more maintainer when there is one). Prevent self-review.
   - "Allow administrators to bypass configured protection rules": off.
   - Deployment branches and tags: "Selected branches and tags", with one rule, of type **tag**, named
     `mobile-v*`. Nothing else.
     Both workflows check these settings with `tools/ci/mobile-env-check.sh` before any job that
     reads a secret or assumes a role, and refuse to go on if one is missing.
     `mobile-release-dev` and `mobile-release-prod` hold no secrets. Only the `upload-symbols` job uses
     them, one per AWS account (T-936 D7). Its OIDC token can assume only that account's
     `autopilot-<env>-mobile-symbols` role, which may only put under `symbols/` in
     `autopilot-<env>-mobile-symbols-<account>`. The role and bucket come from the infra deploy
     (docs/runbooks/infra.md); the role's trust names this workflow, a `mobile-v*` tag and exactly
     this environment. Both environments wait for a reviewer, and the symbols bundles live in a
     1-day artifact: approve `mobile-release-dev` and `mobile-release-prod` within a day of the
     build, or that release has no symbols. If the first real run stops at `gh attestation verify`,
     look at the job's egress first: the CLI also fetches the attestation bundle and a trust root
     from `tuf-repo.github.com`, and neither host is on the allowed list (not checked yet).
7. **Secrets**, set on the environment, never on the repository:
   - `mobile-release`: `ANDROID_UPLOAD_KEYSTORE_B64` (`base64 -w0 upload.jks`),
     `ANDROID_UPLOAD_KEYSTORE_PASSWORD`, `IOS_DIST_CERT_P12_B64`, `IOS_DIST_CERT_PASSWORD`,
     `IOS_APPSTORE_PROFILE_B64`, `ASC_API_KEY_P8` (the `.p8` file's text).
   - `mobile-promote`: `ASC_API_KEY_P8`.
8. **Variables** (not secret), on the repository:
   - `MOBILE_ANDROID_UPLOAD_KEY_ALIAS` (`upload`) and `MOBILE_ANDROID_UPLOAD_CERT_SHA256` (the
     upload certificate's SHA-256 fingerprint, as `keytool -list -v` prints it). The sign job
     refuses a keystore whose certificate has another fingerprint.
   - `MOBILE_PLAY_WIF_PROVIDER` (`projects/<number>/locations/global/workloadIdentityPools/<pool>/providers/<provider>`)
     and `MOBILE_PLAY_SERVICE_ACCOUNT` (its email).
   - `MOBILE_APPLE_TEAM_ID`, `MOBILE_IOS_PROFILE_NAME` (the profile's name as the portal shows it),
     `MOBILE_ASC_KEY_ID`, `MOBILE_ASC_ISSUER_ID`, `MOBILE_ASC_APP_ID` (the numeric Apple id of the
     app record).
   - `MOBILE_IOS_DIST_CERT_PEM`: the distribution certificate's public half, for the expiry check:
     `openssl pkcs12 -in dist.p12 -clcerts -nokeys | openssl x509`.
   - On each of `mobile-release-dev` and `mobile-release-prod` (environment variables, not
     repository ones): `MOBILE_SYMBOLS_AWS_ACCOUNT` (that environment's 12-digit AWS account id)
     and `MOBILE_SYMBOLS_AWS_REGION` (its region, for example `us-east-1`).
9. **Tag ruleset (D1).** Settings, Rules, Rulesets, New tag ruleset: enforcement active, target tags
   matching `mobile-v*`, rules "Restrict creations", "Restrict updates", "Restrict deletions" and
   "Block force pushes". Add the Repository admin role to the bypass list so that cole can create
   tags; nobody else, and no app or workflow token. A release tag can then be made only by cole
   and never moved to other bytes.
10. **Immutable releases.** Settings, General, Releases: turn on "Enable release immutability". The
    promote job reads the signed hash from the tag's GitHub release, and with this setting no token
    can change that record after it is published. Play's own stored hash is checked as well, so this
    is a second guard.

**First run check.** The verify job reads each environment's protection through the workflow's own
token (`actions: read`). If it fails with "the environment does not exist or cannot be read" although
the environment exists, GitHub has not let that token read it: give the job a token from the merge
App with the "Environments: read" permission, or, as a stopgap, run `bash tools/ci/mobile-env-check.sh
mobile-release` locally with `REPO=coleseph/autopilot` and an admin `gh` login to confirm the settings,
then record the outcome here. Do not remove the check.

## Each release

1. Make sure main is green and holds the code to ship. Nothing in code is bumped: the version and
   the build number come from the tag (D3).
2. Create an annotated tag on that main commit and push it:
   `git tag -a mobile-v1.4.0+1 -m "Mobile 1.4.0" <sha> && git push origin mobile-v1.4.0+1`.
   The number after `+` is 1 to 99. A failed upload is retried with `+2` on the same version, never
   by moving the tag.
3. The verify job refuses a tag that is lightweight, not on main, whose commit has no green `ci-ok`,
   or that the environments do not protect. Then the build, the Android smoke flow and the
   attestation run.
4. Approve the `mobile-release` deployment when GitHub asks. The sign jobs check that the bytes are
   the attested unsigned build of this tag before they read any secret.
5. When the run is green, the build is in TestFlight and on the Play internal track, and the tag's
   GitHub release lists both signed hashes.
6. On a real iPhone and a real Android phone, install from TestFlight and the internal track, and run
   the smoke flow by hand: sign in, open the queue and one review screen, background and foreground
   the app. On iOS this is the only check of the exact signed bytes, since CI smoke-tests a
   simulator build of the same sources.

## Staged rollout

Each step is a dispatch of `mobile-promote` from the release tag (Actions, mobile-promote, "Use
workflow from": the tag), with `platform` and `step`, and its own approval.

| Step            | Android (Play production track)   | iOS (App Store)                                                                                              |
| --------------- | --------------------------------- | ------------------------------------------------------------------------------------------------------------ |
| `start`         | 1% of users, after the hash check | Attaches the build and submits it for review; once Apple approves, the 7-day phased release starts by itself |
| `5`, `20`, `50` | 5%, 20%, 50%                      | Refused: Apple's phased release sets its own pace over 7 days                                                |
| `complete`      | 100%                              | Releases to everyone now (only while the phased release runs)                                                |
| `halt`          | Stops the rollout (status halted) | Pauses the phased release                                                                                    |
| `resume`        | Resumes at the same fraction      | Resumes the phased release                                                                                   |

Wait at least a day between Android steps and look at crash and error rates (T-936) before each one.
The steps only move forward; the workflow refuses a smaller fraction or a build that is not this
tag's.

## Halt and fix forward

1. Dispatch `mobile-promote` with `step=halt` for each affected platform. This stops new installs of
   the bad build. There is no store rollback.
2. Fix on main and cut a new tag (`mobile-v1.4.1+1`), then roll it out as above.
3. Once the fix is live, refuse the bad build: raise `mobile.min_version` for that platform with
   `pnpm ops:switch` (T-914; until T-914 lands, this switch does not exist and the halt is all there
   is). Older builds then see only an update page.

## Key loss or leak

In every case, afterwards look at recent uploads in both consoles and in the tag releases, and
record the incident (docs/runbooks/incident-response.md).

- **Android upload key.** Play Console, App integrity, request an upload key reset, with a new
  upload certificate. The app signing key stays with Google, so installed apps are not affected.
  Replace `ANDROID_UPLOAD_KEYSTORE_B64`, its password and `MOBILE_ANDROID_UPLOAD_CERT_SHA256`.
- **Apple distribution certificate.** Revoke it in the developer portal, create a new one and a new
  App Store profile, and replace `IOS_DIST_CERT_P12_B64`, `IOS_DIST_CERT_PASSWORD`,
  `IOS_APPSTORE_PROFILE_B64` and `MOBILE_IOS_DIST_CERT_PEM`. Installed apps keep working.
- **App Store Connect API key.** Revoke it in App Store Connect, create a new one, and replace
  `ASC_API_KEY_P8` in both environments and `MOBILE_ASC_KEY_ID`.
- **Play federation.** Remove the service account from Play Console users, or disable the workload
  identity provider. Nothing is stored in GitHub to rotate.

## Rotation

- The Apple distribution certificate is valid for a year, and its App Store profile with it.
  `mobile-cert-expiry` opens an issue 30 days ahead. Create the new certificate and profile, replace
  the secrets and `MOBILE_IOS_DIST_CERT_PEM` as for a leak (without revoking the old one first),
  run the workflow by hand to confirm, and close the issue.
- The Android upload key (25 years) and App Store Connect API keys do not expire. The Play access
  token lives 10 to 15 minutes and is made fresh on each run.

## Native locks

The generated `ios/` and `android/` projects are never committed (Expo CNG), so their dependency
locks live in `apps/mobile/native/`: `Podfile.lock` and Gradle's `verification-metadata.xml`
(SHA-256 of every Maven artifact and Gradle plugin). The store build copies them in
(`tools/ci/mobile-native-locks.sh apply`), runs `pod install --deployment`, and lets Gradle verify
every download. Anything not in the locks fails the build.

When a PR changes the app's dependencies, the `mobile-native-locks` workflow runs on it, resolves
both platforms from scratch and fails if the result differs from the committed locks. Gradle writes only what a run downloaded, so an Android resolve that pins nothing new (no new artifact, no changed hash) is not drift. To refresh:

1. Read the diff of the new locks in the run's artifacts. A new pod or Maven artifact should match a
   dependency change in the same PR.
2. `gh run download <run id> -p 'native-locks-*' -D /tmp/locks && cp /tmp/locks/*/* apps/mobile/native/`
3. Commit both files in the same PR. They are reviewed like code.

The workflow can also be dispatched by hand on any branch to refresh the locks without a dependency
change, for example to pick up a CocoaPods CDN fix.
