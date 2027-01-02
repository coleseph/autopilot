# Deploying (T-702)

How a commit on `main` becomes running services, how to roll back, and what to do when it stops.
Design: `docs/design/T-702.md` section 8. Setting up an account first: `docs/runbooks/infra.md`.

## What a deploy does

`.github/workflows/deploy.yml` runs after `ci` succeeds on a push to `main` (it checks out main's tip, so a newer commit whose own CI is still running or red is refused until its own run triggers a deploy) (or by hand: Actions, deploy, Run workflow, optional commit). One at a time per environment, never cancelled midway. Skipped while `AWS_DEV_ACCOUNT_ID` is unset. Before any AWS credential is requested, `tools/deploy/verify-commit.sh` requires the commit to be a full sha, an ancestor of `origin/main`, with `ci-ok` green on it, so a manual run cannot deploy a PR head or fork commit.

1. **Build** the four service images and the Auto runner image (CO-17, `deploy/images/runner.Dockerfile`) on an arm64 runner (`tools/deploy/push-images.sh`), run `tools/build/image-check.sh` on each (non-root, no shell, read-only root), mirror the pinned ClamAV image (`deploy/clamav.ref`, amd64 only), push each under the immutable tag `<git sha>`, wait for the registry scan and stop on any CRITICAL finding. HIGH findings are logged and do not block: the registry's basic scan does not say whether a fix exists, so blocking on HIGH would stop deploys for issues nobody can fix; review the logged counts and tighten to blocking HIGH when the scan moves to a scanner that reports fixed versions. Re-running the same commit reuses the existing digests (tags are immutable). The tag also keeps the ECR lifecycle rules from ever expiring a live image.
2. **Platform stack** (`cdk deploy Autopilot-<env>-platform`), which updates infrastructure and the migrate task definition.
3. **Migrate task**: runs once as `autopilot_migrator_login`; the deploy needs exit code 0 and prints its log lines (names of applied migrations). On any other result **the services are not touched**.

   Seeding is not part of it. The Question Intent Library (`question_intents`, `intent_lexicon`) is filled by the general workers' scheduled job `intents.seed_catalog` (T-728 gap): the migrator login has no write grant on the catalog, and the job runs under the worker-only `intent_catalog` scope. It runs hourly (one `system_scope.use` audit row per run, nothing per intent), starts on the first scheduler tick after the workers boot (so a fresh database has the catalog within about a minute), is a no-op once the catalog is current, and writes a new version when the taxonomy version is bumped. Until it has run, every field is an `unknown_question` needs-you item; check `select count(*) from question_intents` (expected: the taxonomy size) after a first deploy and the `scheduler.stale` alarm if it stays empty.

   The job title list works the same way (T-989): the general workers' job `titles.seed_catalog` loads the curated list within about a minute of the first deploy, runs hourly, writes only rows that differ and never deletes. To check it, `select count(*) from title_catalog where source like 'overlay%'` is above zero and `job_runs` shows a success for `titles.seed_catalog`. Until then the title search in the first steps finds nothing.

   The **full O\*NET list** is optional and stays a command an operator runs once (and again for a new O*NET release): download the three files and load them with `pnpm --filter @autopilot/db seed:titles --onet-dir <dir> --download`, with `DATABASE_URL` naming a login that holds the worker role. It adds titles and leaves the curated ones. On AWS that is `autopilot_worker_login` with an IAM token as the password (`PGPASSWORD="$(aws rds generate-db-auth-token --hostname <db endpoint> --port 5432 --username autopilot_worker_login --region us-east-1)"`, `DATABASE_URL="postgres://autopilot_worker_login@<db endpoint>:15432/autopilot?sslmode=verify-full&sslrootcert=deploy/certs/rds-global-bundle.pem"`), through the bastion port forward with the endpoint name mapped to 127.0.0.1 in `/etc/hosts` (infra.md). This has not been tried against a real database, and once the organization's database access policy is attached (infra.md), only task and break-glass roles may connect, so load the list before that.

4. **Services stack** (`cdk deploy Autopilot-<env>-services`): waits for steady state; ECS's circuit breaker rolls a service whose tasks fail health checks back, and the step fails.
5. **Smoke test** (`tools/deploy/smoke.ts`, up to 2 minutes): `api /readyz` is 200; `app /login` is 200 with a CSP header and the sign-in link; `app /readyz` is 200 (web reaches the API). It only GETs; it never signs in and never follows a redirect.
6. **Last good**: on success the digests and commit are written to SSM `/autopilot/<env>/deploy/last-good`.

## When it fails

| Step          | What happened                                 | What to do                                                                                                                                                                                                          |
| ------------- | --------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Build or scan | A Dockerfile, image check or CRITICAL finding | Fix the cause (or the dependency) and merge; nothing deployed                                                                                                                                                       |
| Platform      | CloudFormation rolled back                    | Read the stack events; services still run the previous release                                                                                                                                                      |
| Migrate       | Non-zero exit                                 | The log lines are in the job output and in the `/autopilot/<env>/migrate` log group. Drizzle runs each migration in a transaction, so the schema is unchanged. Fix forward; services still run the previous release |
| Services      | Circuit breaker rolled back                   | Read the service events (`aws ecs describe-services`) and the task logs; CloudFormation already restored the previous task definitions                                                                              |
| Smoke         | A check failed for 2 minutes                  | The workflow redeploys the services with the last good digests and fails. If there is no last good (first deploy) it fails and leaves the services as they are: look at the failing check in the log                |

The schema is never rolled back. Migrations are expand/contract, so the previous release runs on the migrated schema; a contract migration ships only after the release that stopped using the old shape is live everywhere.

CI enforces this (T-815, `.github/workflows/compat.yml`). The targets are the PR's base plus the newest successful GitHub deployment of dev, staging and prod. `compat-static` diffs the catalog of a database migrated from each target against one migrated from the PR (`tools/deploy/compat.ts`); `compat-suite` runs each target's own integration tests (`tools/deploy/compat-suite.json`) on the PR's migrations; `rollback-rehearsal` boots the oldest target's API and workers on the new schema and runs the first five steps of the system journey. They run on PRs that touch `packages/db/migrations` or the schema, and nightly against main.

A breaking change (a column, table, function, enum value or CHECK value removed or renamed, a type narrowed, a column made NOT NULL, a unique key, unique index or trigger removed or changed, row-level security turned on, a privilege, role membership or policy removed or changed). A privilege granted directly to a login role fails the job outright: grant it to the group role passes only with a line in the same migration file, naming the commit that stopped using the object:

```sql
-- @contract drop-column jobs.legacy_url released-in 4c20aff1b2c3d4e5f60718293a4b5c6d7e8f9012
-- @contract revoke autopilot_worker select llm_spend_days released-in 4c20aff1b2c3d4e5f60718293a4b5c6d7e8f9012
```

Kinds: `drop-table`, `drop-column`, `alter-type`, `set-not-null`, `drop-function`, `drop-value`, `revoke`, `policy`, `drop-unique`, `trigger`. The commit must be an ancestor of every target, so the job fails until that release is live in every environment; a declaration that matches no change also fails. A branch behind main is refused (merge main first).

## Rolling back by hand

Re-run the workflow for an older commit (Actions, deploy, Run workflow, enter its sha). The images for it still exist as long as they are among the last 30 per repository (the lifecycle rule); an older digest is gone and the commit has to be rebuilt. If the platform stack itself is broken, an admin can `cdk deploy Autopilot-<env>-services -c images=<json of the last-good parameter>`.

## Configuration

GitHub **repository** variables, all plain, none secret (the account ids must not be environment variables: the workflow reads them before a job starts, so deploy jobs would be skipped silently). `<ENV>` is `DEV`, `STAGING` or `PROD`. An unset variable means "not configured". Every setting the infrastructure app reads is in this table, and `tools/deploy/workflow.test.ts` fails when the app, the workflow and the table disagree. The one setting not passed is the region (`us-east-1` everywhere).

| Variable                                    | What it is                                                                                                                                                                     |
| ------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `AWS_<ENV>_ACCOUNT_ID`                      | Set last: it switches that environment's deploys on.                                                                                                                           |
| `AWS_<ENV>_DOMAIN`                          | Product domain. Needed for services.                                                                                                                                           |
| `AWS_<ENV>_CERTIFICATE_ARN`                 | Public ALB. Needed for services.                                                                                                                                               |
| `AWS_<ENV>_ADMIN_CERTIFICATE_ARN`           | Internal admin ALB. Needed for services.                                                                                                                                       |
| `AWS_<ENV>_WORKOS_CLIENT_ID`                | Candidate sign-in. Needed for services.                                                                                                                                        |
| `AWS_<ENV>_WORKOS_STAFF_ORG_ID`             | Staff sign-in. Needed for services.                                                                                                                                            |
| `AWS_<ENV>_STAFF_EMAIL_DOMAIN`              | Staff sign-in. Needed for services.                                                                                                                                            |
| `AWS_<ENV>_ALERT_EMAIL`                     | Budget and alarm email.                                                                                                                                                        |
| `AWS_<ENV>_HARDWARE_KEY_AAGUIDS`            | Reviewed security keys; empty means nobody can enrol.                                                                                                                          |
| `AWS_<ENV>_INVITE_STAFF_EMAIL`              | The one staff account that may make sign-up codes; empty means nobody can.                                                                                                     |
| `AWS_<ENV>_BREAKGLASS_REVIEW`               | `live` once CO-15 is closed.                                                                                                                                                   |
| `AWS_<ENV>_EXTENSION_REDIRECT_URIS`         | Extension pairing.                                                                                                                                                             |
| `AWS_<ENV>_MOBILE_REDIRECT_URIS`            | Not a variable yet: `deploy.yml` passes `none` (phone pairing off) until the mobile launch gate (T-943). Turning pairing on is a reviewed edit of the workflow.                |
| `AWS_<ENV>_MOBILE_IOS_TEAM_ID`              | iOS app-link file.                                                                                                                                                             |
| `AWS_<ENV>_MOBILE_ANDROID_CERT_SHA256`      | Android app-link file.                                                                                                                                                         |
| `AWS_<ENV>_GMAIL_CLIENT_ID`                 | Gmail, all four or none.                                                                                                                                                       |
| `AWS_<ENV>_GMAIL_PUSH_SERVICE_ACCOUNT`      | Gmail, all four or none.                                                                                                                                                       |
| `AWS_<ENV>_GMAIL_PUSH_TOPIC`                | `projects/<p>/topics/<t>`; Gmail, all four or none.                                                                                                                            |
| `AWS_<ENV>_GMAIL_PUSH_SUBSCRIPTION`         | `projects/<p>/subscriptions/<s>`; Gmail, all four or none.                                                                                                                     |
| `AWS_<ENV>_MAIL_DOMAIN`                     | Email sending domain. Deploy the mail stack by hand first (notify-mail.md).                                                                                                    |
| `AWS_<ENV>_JOB_MAIL_DOMAIN`                 | Domain employers reply to. Permanent once used. Deploy the job mail stack by hand first (inbound-mail.md).                                                                     |
| `AWS_<ENV>_VAPID_PUBLIC_KEY`                | Web push public key; the private half is a secret.                                                                                                                             |
| `AWS_<ENV>_FCM_PROJECT_ID`                  | Android push, all three or none.                                                                                                                                               |
| `AWS_<ENV>_FCM_AUDIENCE`                    | Android push, all three or none.                                                                                                                                               |
| `AWS_<ENV>_FCM_SERVICE_ACCOUNT`             | Android push, all three or none.                                                                                                                                               |
| `AWS_<ENV>_NOTIFY_ALLOW_EMAILS`             | Outside prod, the only addresses or `@domain`s email reaches.                                                                                                                  |
| `AWS_<ENV>_NOTIFY_ALLOW_USER_IDS`           | Outside prod, the only user ids push reaches.                                                                                                                                  |
| `AWS_<ENV>_EMPLOYER_WORKOS_CLIENT_ID`       | Employer product (employer.md); unset means not built.                                                                                                                         |
| `AWS_<ENV>_AUTO_RUNNER_API_URL`             | Private attempt API; unset means no Auto runner.                                                                                                                               |
| `AWS_<ENV>_AUTO_RUNNER_API_CERTIFICATE_ARN` | Certificate for that URL's internal ALB.                                                                                                                                       |
| `AWS_<ENV>_AUTO_RUNNER_ZONES`               | Zones the runner network is built in. Leave unset for 1; `3` in prod before a hiring system opens to everyone ([auto-runner-gate.md](auto-runner-gate.md#network-size-t-759)). |

Gmail with all four set gives the api and workers the Gmail group (redirect URI `https://api.<domain>/v1/inbox/gmail/callback`, push audience `https://api.<domain>/v1/webhooks/gmail`) and the client secret from `google-oauth-client` (JSON `{GOOGLE_OAUTH_CLIENT_SECRET}`, set before the deploy). A partial Gmail or FCM set fails synth. The services stack is built only when the domain, both certificates and the three WorkOS values are all set; without them the deploy updates the platform stack and the migrate task but has no services to roll out, and the services step fails.

The pipeline deploys only the platform and services stacks. The job mail stack (`Autopilot-<env>-job-mail`, inbound-mail.md) and the mail stack (`Autopilot-<env>-mail`, notify-mail.md) are deployed by hand, and the services stack imports from both: deploy each **before** setting `AWS_<ENV>_JOB_MAIL_DOMAIN` or `AWS_<ENV>_MAIL_DOMAIN`, or the next pipeline run fails at the services step.

Secrets are never workflow variables: they are Secrets Manager entries set once per account (docs/runbooks/infra.md, "Set secret values"; JSON formats under "Services").

## Common changes

- **Add a required environment variable to a service**: add it to the process's boot schema and to `infra/src/constructs/service-env.ts` (plain value or a field of a secret). `infra/test/services.test.ts` feeds each task's environment to that process's own boot validation, so a missing or renamed variable fails a test instead of a deploy. Set a new secret field before the deploy that needs it.
- **Update ClamAV**: change the digest in `deploy/clamav.ref`, review the diff, merge. The scanner is the one x86_64 task.
- **First deploy to an account**: bootstrap, deploy the CI stack, set the variables and secrets (infra.md), run `pnpm ops:db-bootstrap` (docs/runbooks/db-iam.md), then dispatch the workflow. The first run has no last good release, so a failed smoke test cannot roll back; expect to read logs.

## Promotion to staging and prod

After `dev` succeeds, the `staging` job runs, and after `staging` the `prod` job. Neither builds anything. Each one:

1. checks out the commit the previous job deployed and runs `verify-commit.sh` (on main, ci green) before it asks for AWS credentials;
2. assumes its own account's `autopilot-<env>-github-deploy` role (OIDC subject `environment:<env>`);
3. runs `tools/deploy/promote-images.sh`: first `gh attestation verify` of the five images this repository built (api, workers, web, admin, runner) against the source registry, requiring provenance signed by this repository's `deploy.yml` on `main` for this workflow run's own sha (`ATTEST_RUN_SHA`: it is main's tip at dispatch, not the older commit when you redeploy one, so a rollback still verifies; the commit itself is tied to main with ci green by `verify-commit.sh`) (the `attest` job signs them after dev pushes; any failure, or a missing `gh`, stops the promotion before anything is copied; clamav is a pinned third-party mirror and has none); then `skopeo copy --all --preserve-digests` of each of the six images, by the digest the previous job reported, from the previous account's registry into its own, tagged with the commit sha; it refuses if the copy's digest differs from the source digest or the tag already holds another digest, then runs this registry's own scan gate (CRITICAL stops it);
4. deploys exactly as dev does (platform, migrate, services, smoke, rollback to its own last good release).

A job is skipped until `AWS_<ENV>_ACCOUNT_ID` is set. A failed smoke test rolls that environment back and fails the job, so the next environment never starts. Set the variables in the table above for each environment. Every job also passes all three account ids to `cdk`, and the app refuses to synthesize once staging or prod has an account unless dev and prod have one too.

Set up once, in GitHub: the `prod` environment needs required reviewers (the approval gate before anything reaches production) and `staging` and `prod` need the deployment branch rule `main`. In AWS, deploy the platform and CI stacks of the earlier environment with the next account configured first: that is what adds the registry's pull policy for the next deploy role and gives that role read access to the earlier registry. Deploy order for a new account is therefore: previous environment's platform stack (with `CDK_<NEXT>_ACCOUNT` set), then the new account's CI stack, then run the workflow.

Launch checklist before the first staging or prod run (both jobs skip while their account variable is empty, so neither blocks a merge):

- [ ] GitHub environment `prod` has required reviewers and deploys only from `main`. The workflow relies on this gate and cannot enforce it: a `GITHUB_TOKEN` is not guaranteed to read an environment's protection rules, so a check that fails when it cannot would block every prod deploy. Set it in Settings, Environments, prod.
- [ ] `staging` deploys only from `main`.
- [ ] The earlier environment's platform stack was deployed with `CDK_<NEXT>_ACCOUNT` set (this adds the repository pull policy and the key grant `PromotionDecryptViaEcr`, which lets the next deploy role decrypt only through ECR in this region).
- [ ] After the first real dev run: take the endpoint list from the harden-runner report of `deploy.yml` and `images.yml` and switch both from `egress-policy: audit` to `block` with `allowed-endpoints` (Docker Hub, ECR in each account, STS, CloudFormation, SSM, npm, GitHub).
- [ ] On the first real deploy, confirm in the logs that `gh attestation verify` passes for all five images (api, workers, web, admin, runner) in the staging promote step, and again in prod. The `attest` job runs in the dev run, and promotion verifies against the source registry before copying (CO-23, TM-SUP-02). Until a real run proves it, the verification is tested only against a stub `gh`.
- [ ] On the first real staging deploy, confirm the audit export works end to end (CO-20, TM-OBS-02): `audit.export` logs `audit.export.lag` every five minutes, objects appear under `audit/` and `staff-audit/` in the audit export bucket (list them with the MFA `AuditVerifierRole`), and the `audit-export-*` alarms are OK. Prod's bucket is in compliance mode (1095 days): a compliance lock cannot be shortened, so anything written to prod, test data included, stays three years.
- [ ] On the first real staging deploy, confirm a real clamd scan works over Service Connect TLS (V12.3.3, docs/design/V12.3.3.md): upload a file, see it `clean`, and observe one certificate rotation (the `ecs-sc!*` secret has a new version and `RotationFailed` did not fire; the KMS deny must not have blocked it), and capture a TLS handshake on the workers-to-scanner link (`openssl s_client -connect scanner.autopilot.internal:3310` from a workers task, which must show a certificate issued by the `autopilot-<env>-service-connect` CA, or a packet capture). AWS does not document TLS for a port with no `appProtocol`, so this is unproven until then. If it fails, cole signs `docs/security/exceptions/V12.3.3.md` and the `tls` block is removed.
- [ ] On the first real dev deploy, confirm the job title list loaded (`titles.seed_catalog`, above).
- [ ] On the first real dev deploy, confirm the intent catalog seeded (T-728 gap): `question_intents` has one row per taxonomy intent and `intents.seed_catalog` shows a success in `job_runs`. The full O*NET title import (T-201) is a separate step that is not scheduled (above).
- [ ] On the first real staging deploy, confirm that device tokens are signed with KMS (T-890): the API tasks started (at boot each one signs a probe, and exits if it may not), `GET https://api.<domain>/.well-known/jwks.json` lists one key, and pairing the browser extension works. Then run one rotation in staging, all three steps (docs/runbooks/api-process.md, "Rotate the token signing key"), before prod has users.
- [ ] Decide who reviews HIGH ECR scan findings and how soon. The deploy only logs HIGH (`scan_gate`), and stops on CRITICAL. Pick an owner and a window (for example, review within 7 days, fix or accept with a note within 30) and write it here. Keep `.trivyignore.yaml` empty for the first prod deploy: it holds the findings the PR-time Trivy gate in `images.yml` accepts for a while, each expiring within 14 days.

Not verified against AWS: the cross-account pull from the KMS-encrypted repositories (both the repository policy and the key grant are tested for shape only) and the runner's `skopeo` (preinstalled on the GitHub-hosted Ubuntu images; the script fails at its first call if absent).

## Not done here

`harden-runner` stays in audit mode in `deploy.yml` and `images.yml`: the block list needs the endpoint list from a first real run (Docker Hub, ECR in each account, STS, CloudFormation, npm). Once a run has produced it, switch `egress-policy: block` with `allowed-endpoints`. Until then the permissions, the commit check and the OIDC subject are the controls.
