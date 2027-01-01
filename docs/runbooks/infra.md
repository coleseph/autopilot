# Runbook: AWS accounts, bootstrap and deploys

Use one AWS account per environment (dev, prod), in an AWS Organization, region `us-east-1`.

## First deploy of an environment, in order

From an empty AWS account to a passing smoke test. **Admin** is a person with administrator rights in the new account (SSO, never an IAM user) and in the GitHub repository, working from a workstation with Node 22, pnpm, the AWS CLI with the Session Manager plugin, Docker with buildx, `jq` and `openssl`. **Workflow** is the `deploy` GitHub Actions workflow. Each step needs only what an earlier step made. The commands use `dev`; for another environment change the name everywhere and read "Staging and prod" below first.

```sh
export ENV=dev ACCOUNT=<12 digits> AWS_REGION=us-east-1
```

### Before you start

- **Money.** See "What dev costs" below: the fixed cost is close to dev's 550 USD budget (T-981 priced it above the floor), so check `infra/src/config.ts` before you add something.
- **Fargate quota.** A new account starts with at most 6 Fargate On-Demand vCPUs per region. Dev's services use 3.5. Production runs about 4 and more during a rollout, so ask for a higher quota (Service Quotas, "Fargate On-Demand vCPU resource count") before the first prod deploy.
- **Stripe.** The API refuses to start with a placeholder key. Dev needs a test key (`sk_test_` or restricted `rk_test_`); **production needs a live key** (`sk_live_`/`rk_live_`) to start at all.
- **Domain and accounts elsewhere.** A domain you control, a WorkOS application and staff organization, and keys for Anthropic and Voyage.

### Steps

| #   | Who                  | Do                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  | It worked when                                                                                            |
| --- | -------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------- |
| 1   | Admin                | Create the account in the AWS Organization and sign in with SSO. Set the GitHub repository's OIDC subject template (once per repository): `gh api -X PUT repos/coleseph/autopilot/actions/oidc/customization/sub -F use_default=false -f 'include_claim_keys[]=repo' -f 'include_claim_keys[]=context' -f 'include_claim_keys[]=ref'`                                                                                                                                                               | `aws sts get-caller-identity` shows `$ACCOUNT`; the same `gh api` path with GET lists the three claims    |
| 2   | Admin                | `aws iam create-policy --policy-name autopilot-cfn-exec --policy-document file://infra/org/cfn-exec.policy.json`                                                                                                                                                                                                                                                                                                                                                                                    | The command returns the policy ARN                                                                        |
| 3   | Admin                | From `infra/`: `pnpm exec cdk bootstrap aws://$ACCOUNT/$AWS_REGION --cloudformation-execution-policies arn:aws:iam::$ACCOUNT:policy/autopilot-cfn-exec`                                                                                                                                                                                                                                                                                                                                             | Stack `CDKToolkit` is `CREATE_COMPLETE`                                                                   |
| 4   | Admin                | Request two certificates in ACM (`us-east-1`), validated by DNS: a public one for `app.<domain>` and `api.<domain>`, and one for `admin.<domain>`                                                                                                                                                                                                                                                                                                                                                   | Both show "Issued"                                                                                        |
| 5   | Admin                | Create the resume extractor's repository and first image ("Resume extractor image" below)                                                                                                                                                                                                                                                                                                                                                                                                           | `aws ecr describe-images --repository-name autopilot/resume-extract` shows tag `bootstrap`                |
| 6   | Admin                | From `infra/`: `CDK_DEV_ACCOUNT=$ACCOUNT pnpm exec cdk deploy Autopilot-dev-ci` (CI cannot create its own role; if the account has a GitHub OIDC provider already, add `-c devOidcProviderArn=<arn>`)                                                                                                                                                                                                                                                                                               | Role `autopilot-dev-github-deploy` exists                                                                 |
| 7   | Admin                | From `infra/`: `CDK_DEV_ACCOUNT=$ACCOUNT CDK_DEV_CERTIFICATE_ARN=<public cert> CDK_DEV_ALERT_EMAIL=<you> pnpm exec cdk deploy Autopilot-dev-platform`. Confirm the alert email that AWS sends. This creates the network, the database, the secrets (random placeholders), the registries and both load balancers                                                                                                                                                                                    | The stack is `CREATE_COMPLETE` with outputs `DatabaseEndpoint`, `BastionInstanceId` and `LoadBalancerDns` |
| 8   | Admin                | Set every secret ("Set secret values" below)                                                                                                                                                                                                                                                                                                                                                                                                                                                        | No secret still holds its placeholder: each `get-secret-value` returns your JSON                          |
| 9   | Admin                | Bootstrap the database ("Database bootstrap" below)                                                                                                                                                                                                                                                                                                                                                                                                                                                 | It prints `db-bootstrap: ok`                                                                              |
| 10  | Admin                | DNS: CNAME `app.<domain>` and `api.<domain>` to the `LoadBalancerDns` output; point `admin.<domain>` at the internal load balancer (`aws elbv2 describe-load-balancers`)                                                                                                                                                                                                                                                                                                                            | `dig +short api.<domain>` answers                                                                         |
| 11  | Admin                | GitHub, Settings, Environments, `dev`: deployment branches "Selected branches", `main` only (for `prod` also required reviewers). Then Settings, Secrets and variables, Actions, **Variables** (repository variables): `AWS_DEV_DOMAIN`, `AWS_DEV_CERTIFICATE_ARN`, `AWS_DEV_ADMIN_CERTIFICATE_ARN`, `AWS_DEV_WORKOS_CLIENT_ID`, `AWS_DEV_WORKOS_STAFF_ORG_ID`, `AWS_DEV_STAFF_EMAIL_DOMAIN`, `AWS_DEV_ALERT_EMAIL` and any optional setting (docs/runbooks/deploy.md, "Configuration"). No secrets | The variables are listed                                                                                  |
| 12  | Admin                | **Last**, add the repository variable `AWS_DEV_ACCOUNT_ID`. It switches deploys on: the workflow reads it in job conditions and its top-level `env`, before a job starts. A variable of a GitHub _environment_ does not exist at that point, and every deploy job would be skipped without an error                                                                                                                                                                                                 | It is listed under repository variables                                                                   |
| 13  | Admin, then Workflow | Actions, deploy, Run workflow (on `main`). It builds the images, updates the platform stack, runs the migrate task, creates the services and smoke-tests                                                                                                                                                                                                                                                                                                                                            | The run is green; its last step reports the smoke test passed                                             |
| 14  | Admin                | Read the job log for the migrate task's applied migrations, then run the database membership checks below                                                                                                                                                                                                                                                                                                                                                                                           | Each query lists only the expected login                                                                  |

If step 13's smoke test fails on a first deploy there is no last good release to return to: the services stay up, so fix what the log names (usually DNS, a secret or a variable) and run the workflow again.

### What the execution policy does not stop

The policy of step 2 stops mistakes, and the direct creation of IAM users and access keys. It does not contain a hostile template: a template can give an `autopilot-*` role any inline policy and run code with that role. What protects the account is who can deploy: `main` only, and the required reviewers on `prod`.

### Resume extractor image

The platform stack points the `ResumeSandbox` Lambda at repository `autopilot/resume-extract`, tag `bootstrap` (T-203), and does not create the repository. From the repository root:

```sh
aws ecr create-repository --repository-name autopilot/resume-extract \
  --image-tag-mutability IMMUTABLE --image-scanning-configuration scanOnPush=true \
  --encryption-configuration encryptionType=KMS
pnpm --filter @autopilot/workers exec tsx src/resume/sandbox/build-lambda.ts
docker build --platform linux/arm64 --provenance=false -f apps/workers/src/resume/sandbox/Dockerfile -t resume-extract .
aws ecr get-login-password | docker login --username AWS --password-stdin $ACCOUNT.dkr.ecr.$AWS_REGION.amazonaws.com
docker tag resume-extract $ACCOUNT.dkr.ecr.$AWS_REGION.amazonaws.com/autopilot/resume-extract:bootstrap
docker push $ACCOUNT.dkr.ecr.$AWS_REGION.amazonaws.com/autopilot/resume-extract:bootstrap
```

Later images get a new immutable tag per release; the Dockerfile pins the base image by digest, so bump that digest deliberately when the Lambda Node.js base image ships a security fix.

### Set secret values

Each secret is a JSON object whose keys are environment variable names. A task reads one field per variable, so a secret left as its random placeholder stops the task from starting.

```sh
aws secretsmanager put-secret-value --secret-id autopilot/$ENV/anthropic-api-key \
  --secret-string '{"ANTHROPIC_API_KEY":"<value>"}'
```

`key` below means `openssl rand -base64 32`; each one is different. "Versioned" means the value `1:<key>`.

| Secret (`autopilot/<env>/…`)                              | JSON keys                                                                                                                                                                                                                    |
| --------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `anthropic-api-key` / `voyage-api-key` / `workos-api-key` | `ANTHROPIC_API_KEY` / `VOYAGE_API_KEY` / `WORKOS_API_KEY`                                                                                                                                                                    |
| `stripe-secret-key`                                       | `STRIPE_SECRET_KEY` (restricted key, docs/design/T-508.md section 10)                                                                                                                                                        |
| `stripe-webhook-secret`                                   | `STRIPE_WEBHOOK_SECRETS` (`whsec_…`)                                                                                                                                                                                         |
| `stripe-billing-hmac-key`                                 | `STRIPE_BILLING_HMAC_KEYS`, versioned                                                                                                                                                                                        |
| `api-auth-keys`                                           | `AUTH_GRANT_KEY`, `AUTH_CSRF_KEY`, `AUTH_CONTEXT_KEY`, `AUTH_REFRESH_PEPPER`, `AUTH_COUNTER_KEY` (five different keys), `WORKOS_COOKIE_PASSWORD` (a key). Device tokens are signed with a KMS key the platform stack creates |
| `contact-keys`                                            | `CONTACT_KEYS`, versioned                                                                                                                                                                                                    |
| `email-fingerprint-key`                                   | `EMAIL_FINGERPRINT_KEYS`, versioned (CO-24; a rotation adds a version)                                                                                                                                                       |
| `client-assertion-key`                                    | `CLIENT_ASSERTION_KEYS`, versioned (T-802; web and API only)                                                                                                                                                                 |
| `notify-hmac-key`                                         | `NOTIFY_KEYS`, versioned (T-717; keep old versions when rotating)                                                                                                                                                            |
| `invite-code-key`                                         | `INVITE_CODE_KEY` (at least 32 characters; API and admin only)                                                                                                                                                               |
| `kv-key-secret` / `crawl-key-secret`                      | `KV_KEY_SECRET` / `CRAWL_KV_KEY_SECRET` (two different keys)                                                                                                                                                                 |
| `admin-session-secret`                                    | `SESSION_SECRET` (a key)                                                                                                                                                                                                     |
| `google-oauth-client`                                     | `GOOGLE_OAUTH_CLIENT_SECRET` (with Gmail configured; otherwise any value)                                                                                                                                                    |
| `employer-auth-keys`, `employer-client-assertion-key`     | only with the employer product: docs/runbooks/employer.md                                                                                                                                                                    |

To rotate `client-assertion-key` use three deploys of web and API together: put `1:<old>,2:<new>` (the first entry signs, every entry verifies), then `2:<new>,1:<old>`, then drop `1:` after at least 5 minutes. Rotate vendor keys at the vendor at least every 90 days and on any suspected leak. The database master secret rotates by itself every 30 days.

### Database bootstrap

The database is private. Reach it through the bastion with your own SSO session (not the break-glass role) and the master password the platform stack generated. TLS is verified against the endpoint's name, so map that name to your machine for the session.

```sh
out() { aws cloudformation describe-stacks --stack-name Autopilot-$ENV-platform \
  --query "Stacks[0].Outputs[?OutputKey=='$1'].OutputValue" --output text; }
DB=$(out DatabaseEndpoint)
echo "127.0.0.1 $DB" | sudo tee -a /etc/hosts
aws ssm start-session --target $(out BastionInstanceId) \
  --document-name AWS-StartPortForwardingSessionToRemoteHost \
  --parameters host=$DB,portNumber=5432,localPortNumber=15432
```

In a second shell, with the same variables:

```sh
SECRET=$(aws cloudformation list-stack-resources --stack-name Autopilot-$ENV-platform --query \
  "StackResourceSummaries[?ResourceType=='AWS::SecretsManager::Secret' && contains(LogicalResourceId,'DatabasePostgres')].PhysicalResourceId" \
  --output text)
export DATABASE_URL=$(aws secretsmanager get-secret-value --secret-id "$SECRET" --query SecretString --output text |
  jq -r --arg h "$DB" '"postgres://\(.username):\(.password|@uri)@\($h):15432/autopilot"')
pnpm ops:db-bootstrap
unset DATABASE_URL
```

Then close the session and remove the line from `/etc/hosts`. What it creates: docs/runbooks/db-iam.md.

### What dev costs

Fixed monthly cost of dev with its services, running all month, at us-east-1 list prices as remembered on 2026-12-30. It is an estimate: check the AWS pricing pages before relying on it. Traffic, logs and storage growth come on top.

| Item                                                          | USD a month   |
| ------------------------------------------------------------- | ------------- |
| 9 interface VPC endpoints in 1 zone (T-981)                   | 65            |
| Fargate, 7 tasks (3.5 vCPU, 8 GB)                             | 105           |
| Private CA for Service Connect TLS (short-lived certificates) | 50            |
| RDS `t4g.medium`, one zone, 20 GB                             | 50            |
| NAT gateway and 2 load balancers                              | 70            |
| KMS keys, secrets, WAF, cache, public IPv4, bastion           | 40            |
| **Total**                                                     | **about 380** |

The dev budget is 550 USD a month. The model spend alarm has its own number (`llmMonthlyBudgetUsd`, 150 USD in dev), so raising the budget never loosens it.

### Staging and prod

Same steps in the new account, with `AWS_STAGING_*` or `AWS_PROD_*` variables and the matching environment rules. Two differences: before step 6, redeploy the previous environment's platform stack with the new account set (`CDK_STAGING_ACCOUNT` or `CDK_PROD_ACCOUNT`), which lets the new deploy role read its images (docs/runbooks/deploy.md, "Promotion to staging and prod"); and production has the two needs under "Before you start". Once staging or prod has an account, every `cdk` command needs all the configured account ids set.

## Support console database access (T-512)

`staff_*` and `support_*` functions trust the staff id the caller passes (`p_actor`, `app.staff_id`), so the trust boundary is which database logins may `SET ROLE autopilot_support`. In every environment:

- The admin app uses its own database login, and that login is the **only** member of `autopilot_support`.
- The API and worker logins, and every human login, are **not** members. (Otherwise a SQL injection in the API could call `staff_create` as an admin.)
- Add this query to the deploy smoke test and fail the deploy on any extra row:
  `SELECT m.rolname FROM pg_auth_members a JOIN pg_roles r ON r.oid = a.roleid JOIN pg_roles m ON m.oid = a.member WHERE r.rolname = 'autopilot_support' AND m.rolname <> 'autopilot_support_login';`
- The first admin has no seed or default account. Create the row and one enrolment code through break-glass database access, then enrol the first hardware key; every later staff member is created and enrolled by an admin in the console.

## Data export wiring (T-210)

When the API and worker entrypoints are composed:

- API: pass `exports: { keys: <UserKeyring>, store: createS3Store({...}) }` to `createPrivacyService`. Without it, the download route answers `internal`. The `clean` bucket is the documents bucket.
- Workers run as two ECS services from one image (ADR-0026). Each task must set `WORKER_ROLE`; there is no default.
  - `WORKER_ROLE=privacy` (task role `PrivacyWorkers`): register `registerDataExport(deps)`, `registerExportDownloadCleanup(deps)` and `registerAccountDeletion(deps)` with `store: createS3ExportStore({ client, bucket: <documents bucket> })`, and drain `handlersForRole('privacy', privacyExportHandlers({...}))`.
  - `WORKER_ROLE=general` (task role `Workers`): everything else, including `notifyHandlers(...)` (which serves `notify.export_ready`), drained through `handlersForRole('general', ...)`.
  - Both: `configureEngine({ ..., executorId: executorIdFor(role) })`, and register only workflows for which `workflowAllowed(role, name)` is true.
- IAM (ADR-0024, ADR-0026): only `PrivacyWorkers` may `kms:Decrypt` user DEKs, delete under `exports/` and `exports-tmp/`, and put deletion-ledger entries. The general `Workers` role holds no data-key statement. `PrivacyWorkersDekUnwrap` pages on unusual unwrap volume, `WorkersDekUnwrap` on any Decrypt by the general role, and `DataKeyDecryptDenied` on denied probes.

## Deploys

- `main` deploys **dev** automatically after `ci` passes (`.github/workflows/deploy.yml`, T-702), once the repository variable `AWS_DEV_ACCOUNT_ID` is set; until then the job is skipped. the `infra` job in ci.yml only checks. See docs/runbooks/deploy.md.
- **staging** and **prod** follow in order, once their repository account variables are set: each promotes the previous environment's images by digest (no rebuild), redeploys and smoke-tests; `prod` waits for the required reviewers on its GitHub environment. See "Promotion" in docs/runbooks/deploy.md. Until an account is set the job is skipped and deploys for it are manual by an admin.

## Teardown

Dev data stores are destroyed with the stack, except Postgres (final snapshot; deletion protection must be turned off first) and the two log buckets, whose objects stay under Object Lock until their retention ends. Prod retains every key, bucket and database; prod log objects are in compliance mode for 365 days and cannot be deleted by anyone, root included.

## Incident switch role (T-510 CO-8)

`autopilot_ops` is a NOLOGIN group role created by migration 0047, and `autopilot_ops_login` is its only member (30-second statement timeout, 60-second idle-in-transaction timeout). It reads `feature_flags` and may EXECUTE `app_set_global_flag`, the only writer of that table: it accepts the kill switches, the two revocation floors and `extension.min_version`, requires scope `ops_switch`, and writes the `ops.switch` / `agent.kill_switch` audit row itself. The API and worker roles only read `feature_flags`.

- Infra grants `rds_iam` to `autopilot_ops_login` (no password); only the on-call operator's IAM role may `rds-db:connect` as it. No API or worker login may be a member of `autopilot_ops`. Check: `SELECT m.rolname FROM pg_auth_members a JOIN pg_roles r ON r.oid = a.roleid JOIN pg_roles m ON m.oid = a.member WHERE r.rolname = 'autopilot_ops';` lists only that login.
- `pnpm ops:switch` and `pnpm ops:revoke` take `DATABASE_URL` for that login (see docs/runbooks/incident-response.md).

## Break-glass database role (T-512 part 2c)

`autopilot_breakglass` is a NOLOGIN, read-only group role created by migration 0031, and `autopilot_breakglass_login` is its only member and the login the broker hands out. Postgres applies role settings only to sessions that log in as that role, so the read-only default, the timeouts and the pgaudit setting live on the login, not the group. It can `SELECT` only the columns whose classification comment is S0, S1 or S2 with no E, K, H or N flag, on every classified table, across all users (a `FOR SELECT USING (true)` policy per row-secured table). It has no write privilege. The login has `default_transaction_read_only = on`, 60-second statement and idle-in-transaction timeouts, and `pgaudit.log = 'read,write,ddl,role'`.

- Infra grants `rds_iam` to `autopilot_breakglass_login` (no password) and the broker's IAM policy connects as that user. Nothing else may be a member of the group. Check: `SELECT m.rolname FROM pg_auth_members a JOIN pg_roles r ON r.oid = a.roleid JOIN pg_roles m ON m.oid = a.member WHERE r.rolname = 'autopilot_breakglass';` lists only that login.
- `pgaudit` must be in `shared_preload_libraries` and `CREATE EXTENSION pgaudit` run, or the log setting does nothing.
- A table created after the migration is invisible to the role until a later migration runs `SELECT app_breakglass_cover();` (idempotent). That call covers every table in the schema, also ones that were left out on purpose, such as `guest_starts` (T-863, `guest-role.int.test.ts` fails on it). In a new migration, grant the role the columns of your own table by name instead, and only when a break-glass session needs them.

### Break-glass access (T-512 2c-2b)

`infra/src/constructs/breakglass.ts` creates, per environment: the DynamoDB table `autopilot-<env>-breakglass-requests` (items expire after 7 days), the `Broker` Lambda (`infra/lambda/breakglass-broker`, plain ESM on the Lambda runtime's own AWS SDK), the access role `autopilot-breakglass-<env>`, a `ConsoleRole` for the admin console task, and the `BreakglassAssumeRole` alarm.

- The access role trusts only the broker's execution role. It allows `rds-db:connect` as `autopilot_breakglass_login` and nothing else, and carries an explicit deny on KMS use, so S3 and E-class columns stay ciphertext.
- A session lasts at most one hour. AWS caps a role session that one role assumes from another at an hour, and the broker is a Lambda role; the console and the broker both refuse a longer request, so a longer incident needs a second request.
- The admin console runs as `ConsoleRole` (attach it to the admin service's task definition when that service is deployed) and calls the broker with `lambda:InvokeFunction`. Nothing else may invoke it.
- The alarm fires on any AssumeRole of the access role. Match the page to a `breakglass.issue` row in the staff audit and an incident; with neither, treat it as a broker compromise (rotate by deleting the role's trust, then investigate).
- Environment label: the broker for `dev` serves `staging` requests and the broker for `prod` serves `prod`.

The review function (`Breakglass.reviewer`) is the same code as the broker with `BROKER_MODE=review`: it serves only `due_reviews` (issued sessions that have ended and have no review mark, with their window and an `overdue` flag past 24 h) and `mark_reviewed` (once). Its role has no STS and no table writes except the mark; the console cannot invoke it, so the console cannot hide a session, and the review job cannot issue access. `runBreakglassReviews` marks a session only after `reviewBreakglassSession` finished, so a failure retries on the next run and pages once the session is overdue.

Retention: a request nobody issued expires seven days after it was made. Issuing removes the expiry, and marking a session reviewed sets it to seven days later, so an unreviewed session is never erased. The review role may update only `id`, `status`, `reviewedAt` and `expiresAt` (IAM condition on `dynamodb:Attributes`). That condition has not been exercised on a real table: if the first `mark_reviewed` is refused with an access error, check which attribute names the request touches and widen the list in `infra/src/constructs/breakglass.ts` by exactly those.

Still to do at deploy time:

- Apply the organization SCP once from the management account (see "Organization SCP" below).
- Turn on break-glass (T-510 CO-15). The review side is built and wired: the review function, the hourly `privacy.breakglass_review` job in the privacy service (`createReviewWiring` with real Lambda and CloudWatch Logs clients), its task definition settings `BREAKGLASS_REVIEW_FUNCTION` and `BREAKGLASS_DB_LOG_GROUP`, the privacy task role's grants (invoke the review function; read the RDS pgaudit log group only), and two alarms. `BreakglassReviewPage` fires on a `breakglass.review.page` log line (a finished session that could not be reviewed within 24 hours, or findings that need incident response). `BreakglassReviewHeartbeat` fires when no `breakglass.review.run` line appears for three hours. After the SCP is attached and a deploy shows `breakglass.review.run` lines with no heartbeat alarm, set the context value `<env>BreakglassReview=live` and deploy again: only then may the admin task invoke the broker (`infra/test/breakglass-wiring.test.ts`).
- Writes are deliberately not available yet; a write request path needs its own design pass.

### Break-glass network path (T-512 CO-15)

`infra/src/constructs/bastion.ts` adds a `t4g.nano` instance (Amazon Linux 2023, ARM) in an `app` subnet: no inbound rule, egress only HTTPS to the VPC (the SSM, SSM Messages and EC2 Messages interface endpoints) and Postgres to the database security group, IMDSv2 only, encrypted root volume. Its role holds only the SSM agent's channel, so the instance itself can reach nothing and sign in as no one. The stack output `BastionInstanceId` names it.

The break-glass role may start only the `AWS-StartPortForwardingSessionToRemoteHost` document against that instance (no shell, no SSH document), and may terminate or resume only its own sessions. A session, after the broker has issued credentials:

```sh
# with the break-glass session credentials in the environment
aws ssm start-session --target <BastionInstanceId> \
  --document-name AWS-StartPortForwardingSessionToRemoteHost \
  --parameters host=<DatabaseEndpoint>,portNumber=5432,localPortNumber=15432
# in another shell, same credentials
PGPASSWORD="$(aws rds generate-db-auth-token --hostname <DatabaseEndpoint> --port 5432 --username autopilot_breakglass_login)" \
  psql "host=127.0.0.1 port=15432 dbname=autopilot user=autopilot_breakglass_login sslmode=verify-full sslrootcert=global-bundle.pem"
```

`sslmode=verify-full` fails on `127.0.0.1` against the RDS certificate; map the endpoint name to 127.0.0.1 in `/etc/hosts` for the session, or use `sslmode=require`. Port-forward traffic is not in Session Manager logs; pgaudit on the login is the record (the review job reads it).

### Organization SCP

The SCP is `infra/org/database-access.scp.json`, generated from `infra/src/org-guardrails.ts` (a test keeps them equal; edit the TypeScript, then regenerate and run prettier on it, with `npx tsx -e "import('./src/org-guardrails.ts').then(m => process.stdout.write(m.databaseAccessScpJson()))" > org/database-access.scp.json` from `infra/`). It denies `rds-db:connect` to every principal except `autopilot-*-task` (the Compute task roles, whose names are now fixed as `autopilot-<env>-<service>-task`) and `autopilot-breakglass-*`, denies creating, re-trusting or re-permissioning a role with one of those names to everyone but the deploy pipeline (`cdk-hnb659fds-cfn-exec-role-*` and `autopilot-*-github-deploy`; a custom CDK bootstrap qualifier must be added there), and denies the RDS Data API and Query Editor v2 (`rds-data:*`, `sqlworkbench:*`, `dbqms:*`) to everyone. A policy test fails if any role in the stacks can mint a database token without matching an exemption.

Apply it from the organization's management account, attached to the OU (or account) that holds the Autopilot accounts:

```sh
aws organizations create-policy --type SERVICE_CONTROL_POLICY --name autopilot-database-access \
  --description "T-512: database login only for app task roles and break-glass" \
  --content file://infra/org/database-access.scp.json
aws organizations attach-policy --policy-id <id> --target-id <ou-or-account-id>
```

SCPs do not apply to the management account itself, so do not run Autopilot there. Until the SCP is attached, an administrator in the account could still grant itself `rds-db:connect`; the CloudTrail key-use and break-glass alarms do not cover that path.

## Auto runner network: checks during the first dev soak (T-409 3b-2)

Before the runner is opened to anyone, with the runner VPC deployed in dev:

1. Run one real attempt-API call from a runner task in dev and confirm it succeeds end to end. The NLB security group admits only the runner VPC CIDR on 443; with `EnforceSecurityGroupInboundRulesOnPrivateLinkTraffic` on (the default) confirm the source address the group evaluates matches that rule. If it does not, adjust the NLB SG rule. Never turn enforcement off.
2. Confirm each runner route's firewall endpoint is in the same AZ as its subnet (the endpoint ids come from a `DescribeFirewall` custom resource per AZ).
3. From a runner task, confirm UDP, ICMP and TCP to a port other than 443 are dropped, and that a non-allowlisted host name does not resolve (DNS Firewall NODATA).
4. CO-17 per-vendor pin: from a task in a `runner-greenhouse` subnet, confirm `boards.greenhouse.io` connects and `jobs.lever.co`, `evilboards.greenhouse.io` and a TLS connection with no SNI are dropped (each drop shows in the alert log); repeat from `runner-lever` and `runner-ashby` with their own hosts.
5. Record the date and result here.

### Per-vendor egress pin and capacity (CO-17)

- Each Auto vendor has its own runner subnet group (`runner-greenhouse`, `runner-lever`, `runner-ashby`, one /24 in each zone that is built). The launcher starts an attempt only in its vendor's subnets, chosen by exact membership of the target host in that vendor's target list (`AUTO_VENDOR_EGRESS` in `packages/contracts/src/auto-egress.ts`); any other host is refused before a token or task exists, audited as `auto.launch_refused`, and the application is demoted to One-tap.
- The Network Firewall's `vendor-pin` rule group lets each vendor's subnets open TLS only to that vendor's exact hosts (SNI anchored at both ends, case-insensitive) and the shared asset domains (`gstatic.com`, `recaptcha.net` and their subdomains). Adding a host means adding it to `AUTO_VENDOR_EGRESS` in review; never widen a rule to silence the drop alarm.
- **Capacity cap: 25 concurrent attempts per vendor** (`AUTO_MAX_CONCURRENT_ATTEMPTS_PER_VENDOR`), which serves about 1,000 people (estimate). Past it, RunTask fails for lack of a free place and the attempt fails closed (no task; the hand-off file is deleted). The network holds up to 240 per vendor in one zone (a /24 has 251 task addresses; AWS keeps 5), so the cap can rise to 240 without touching the network; a test keeps the cap at or below that. The size, the zones and how to raise the cap are in [auto-runner-gate.md](auto-runner-gate.md#network-size-t-759).
- Interface endpoints (logs, ECR, KMS, the attempt API) are in the `endpoints` subnets, reached on the VPC-local route, never through the firewall.

## Images, database logins and the migrate task (T-702 part 3a)

- **Registry.** The platform stack creates `autopilot/{api,workers,web,admin,clamav}` in ECR: immutable tags, scan on push, KMS (objects key), untagged images expire after 7 days and the last 30 are kept. Tasks name an image by digest only. A deploy passes `-c images='{"api":"sha256:…","workers":"sha256:…","web":"sha256:…","admin":"sha256:…","clamav":"sha256:…"}'`; a tag, a short hash or a missing entry fails synth. Without the `images` context the platform stack still synthesizes, but has no migrate task definition.
- **One database login per task role.** `rds-db:connect` names exactly one `dbuser` per role: api `autopilot_app_login`, workers `autopilot_worker_login`, privacy workers `autopilot_privacy_login`, gmail workers `autopilot_gmail_login` (CO-18), crawl workers `autopilot_crawl_login` (T-950, migration 0113; the service and its runbook are docs/runbooks/crawl.md), admin `autopilot_support_login`, migrate `autopilot_migrator_login`. Web and the scanner hold no AWS permission. The roles are created by migrations 0057 and `co18_gmail_login`, and `pnpm ops:db-bootstrap` (docs/runbooks/db-iam.md). All task roles keep the `autopilot-<env>-<service>-task` names the SCP exempts.
- **Migrate task.** Family `autopilot-<env>-migrate` (0.25 vCPU, 0.5 GB, arm64, read-only root, user 65532, all capabilities dropped): the api image's `/app/migrate.js` as the migrator, no secrets. Run it with `aws ecs run-task` before every services deploy; a non-zero exit stops the deploy. Its security group reaches Postgres and HTTPS only. The stack outputs `MigrateSecurityGroupId` and `PrivateSubnetIds` for the run-task call.
- **Admin session secret.** `autopilot/<env>/admin-session-secret` is new: set it to 32+ random bytes, base64, before the admin service starts.

## Services (T-702 part 3b)

The services stack `Autopilot-<env>-services` runs api, web, workers, privacy-workers, gmail-workers (only where Gmail is configured, CO-18), admin and the ClamAV scanner. It exists only when `-c images=…`, `<env>Domain`, `<env>CertificateArn`, `<env>AdminCertificateArn`, `<env>WorkosClientId`, `<env>WorkosStaffOrgId` and `<env>StaffEmailDomain` are all given (optional: `<env>HardwareKeyAaguids`, `<env>InviteStaffEmail` (T-991: the one staff account that may make sign-up codes; without it nobody can), `<env>BreakglassReview=live`, `<env>ExtensionRedirectUris`, and for the phone app (T-902) `<env>MobileRedirectUris`, `<env>MobileIosTeamId`, `<env>MobileAndroidCertSha256`). In prod `<env>MobileRedirectUris` must be set, to the app's exact return links or to `none` to keep phone sign-in off: the API and web refuse to boot without it. It adds no IAM statement and no security group rule: roles, groups and listeners come from the platform stack, which keeps every permission and every network path reviewable in one place.

- **Hosts.** `api.<domain>` and `app.<domain>` are host rules on the public listener (rule 1 still blocks `/v1/internal/*`; the default action is 404; the apex redirects to `app.`). There is no port-80 listener. `admin.<domain>` is served by an internal ALB in the private subnets, reachable only through the bastion port forward. Point `api.`, `app.` and `admin.` DNS at the matching load balancer (there is no `files.` host: signed downloads name the clean bucket's own regional host, `<bucket>.s3.<region>.amazonaws.com`, which is also the web's `EXPORTS_DOWNLOAD_HOST`; docs/design/T-702.md section 15).
- **Secrets.** Each secret is a JSON object whose keys are the environment variable names (`api-auth-keys`: `AUTH_GRANT_KEY`, `AUTH_CSRF_KEY`, `AUTH_CONTEXT_KEY`, `AUTH_REFRESH_PEPPER`, `AUTH_COUNTER_KEY`, `WORKOS_COOKIE_PASSWORD`; `contact-keys`: `CONTACT_KEYS`). Single-value secrets (`workos-api-key`, `stripe-secret-key`, …) are JSON with the same key. ECS injects one field per variable, so a task sees only the fields it names. The five `AUTH_*` keys must all differ. Device tokens are signed with a KMS key the platform stack creates, so there is no signing secret to set in any environment (T-890). `kv-key-secret` (JSON `{KV_KEY_SECRET}`, at least 32 characters) is injected into the API only, which connects to the shared KV store as `KV_URL=rediss://<KvEndpoint>`, `KV_USER` and `KV_CACHE_NAME` over IAM (T-810); set it before the first deploy that carries this, or the API refuses to boot. `crawl-key-secret` (JSON `{CRAWL_KV_KEY_SECRET}`, at least 32 characters, never the same value as `kv-key-secret`) is injected into the general workers only, which connect to the same cache as `CRAWL_KV_URL=rediss://<KvEndpoint>`, `CRAWL_KV_USER` (the `autopilot-<env>-workers` user, `crawl:` keys only) and `CRAWL_KV_CACHE_NAME` over IAM (T-810). Board discovery stays off until it is set; set it before the first deploy that carries this, or the workers refuse to boot. `invite-code-key` (JSON `{INVITE_CODE_KEY}`, at least 32 characters, its own value) is injected into the API and the admin console, which make and check sign-up codes with it (T-991); set it before the first deploy that carries this, or both refuse to start. Codes made under one value stop working when it changes. The Gmail client secret (`google-oauth-client`, JSON `{GOOGLE_OAUTH_CLIENT_SECRET}`) is injected into the api and workers only when the environment configures Gmail (settings in docs/runbooks/deploy.md). `notify-hmac-key` is injected into the API as `NOTIFY_KEYS`; the workers get it with T-717 part 5.
- **Boot check.** `infra/test/services.test.ts` feeds each task's real environment, with placeholder secrets, to that process's own boot validation, so a renamed or missing variable fails a test, not a deploy.
- **Scanner.** The official ClamAV image is amd64 only (checked 2026-12-23), so the scanner is the one `X86_64` task; it starts as root under s6 and writes signatures, so its root is writable (s6 and freshclam create sockets and signature files under /run and /var/lib/clamav). Fargate cannot add capabilities, so it keeps the defaults minus NET_RAW, MKNOD, SYS_CHROOT, AUDIT_WRITE, SETFCAP, SETPCAP and NET_BIND_SERVICE, and its Service Connect port has no app protocol, so the proxy carries clamd's raw INSTREAM bytes as plain TCP. Mirror the image by digest into `autopilot/clamav`. Only the workers group may open 3310 (T-716 part 3): the API presigns uploads into quarantine and never scans or deletes there. clamd's size limits come from `CLAMD_CONF_StreamMaxLength`, `MaxFileSize` and `MaxScanSize` (60M, above the 50 MiB audio cap; a test pins them to `UPLOAD_POLICY`); the 25 MB default would fail large uploads, which are never treated as clean. The `CLAMD_CONF_*` override is the image's documented env mechanism but is unverified against the pinned digest: **Launch checklist: before first prod traffic, exec `clamconf` in a scanner task (or scan a 40 MiB test stream) and confirm StreamMaxLength, MaxFileSize and MaxScanSize read 60M; if not, the override does not apply to this digest and uploads over 25 MB will fail closed.** Quarantine lifecycle: `users/` expires after 2 days (backstop to the hourly sweep), `review/` (infected copies, workers write-only, break-glass read) after 90. The `scanner-signature-stale` alarm (signature database over 24 h old, read from clamd `VERSION` by each general worker once a minute) and `scan-failures` (3 failed scan attempts in 15 minutes) are in `docs/runbooks/slo.md`. Egress is HTTPS to anywhere, like the other services, because security groups cannot filter by domain; `freshclam` needs `database.clamav.net` and `cvd.clamav.net` on 443, and nothing else. Signatures load for several minutes after a cold start (5 minute health check start period). The `ScannerDown` alarm pages when fewer than one task runs for 5 minutes; the service is never scaled below one.
- **Scanner link TLS (V12.3.3, docs/design/V12.3.3.md).** The workers-to-clamd link uses ECS Service Connect TLS: the platform stack holds a short-lived-mode private root CA (`ServiceConnectTls/Authority`, $50 a month; https://aws.amazon.com/private-ca/pricing/), an infrastructure role ECS assumes, and a KMS key only that role may use; the services stack sets the `Tls` block on the scanner entry. ECS rotates the certificates (every 5 days, 7 at most) and keeps their private keys in `ecs-sc!*` secrets in Secrets Manager, which every task, execution and human role is denied. Alarm `ServiceConnectTlsRotationFailed` pages on a failed rotation: look at the CloudTrail `RotationFailed` event and the infrastructure role's session `ECSServiceConnectForTLS`; do not delete or replicate the secrets (AWS: that breaks rotation and the link). The root certificate lasts 10 years; reissuing it means replacing the CA and redeploying the services. Unproven until the first staging deploy (docs/runbooks/deploy.md checklist); fallback exception in `docs/security/exceptions/V12.3.3.md`.
- **Gmail workers (CO-18, TM-INB-01).** The same workers image with `WORKER_ROLE=gmail`, 0.25 vCPU and 0.5 GB, task role `GmailWorkers`: its database login, `kms:Decrypt` on the credentials key with the `gmail_connections` token context, and nothing else (no bucket, no other key, no user DEK). Secrets: the Anthropic key (mail classifier, through the gateway) and the Google client secret. It drains `gmail.sync`, `gmail.undo` and `gmail.disconnect` and runs `inbox.gmail_poll`; the general workers refuse those topics and hold no credentials-key statement, so a crawler, ATS or resume compromise does not reach refresh tokens. `CredentialsKeyOtherCaller` pages on a Decrypt by anyone but GmailWorkers and PrivacyWorkers (the deletion revoke). `GmailWorkersDown` pages when fewer than one task runs for 5 minutes. Without the Gmail settings none of it is built: no service, task or execution role, security group, log group, alarm or scheduler check (each would cost platform-stack resources and do nothing).
- **Rollout of the gmail workers (CO-18).** One deploy carries the code and the infra together, in the order the deploy already runs (tools/deploy/deploy.ts): (1) the platform stack adds the `GmailWorkers` role, security group and Postgres path, moves `GmailTokenOpen` off `Workers` and narrows `CredentialsKeyOtherCaller`; (2) the migrate task creates `autopilot_gmail_login`, which must exist before a gmail task connects; (3) the services stack starts `gmail-workers` and rolls `workers` to an image whose general role no longer claims `gmail.*`. From (1) until (3) the old general tasks can no longer open a token, so a `gmail.sync` they claim fails and is retried by the outbox (attempts, then dead) until the gmail service drains it; no mail is lost, only delayed. Watch `outbox.dead` for `gmail.*` after the deploy and requeue any from the admin console. To roll back, redeploy the previous digests and platform template together; never restore `GmailTokenOpen` on `Workers` alone.
- **Employer services (T-965 part 5).** Built only where `<env>EmployerWorkosClientId` is set (the employer's own WorkOS client, never `<env>WorkosClientId`; synth refuses the same value). `employer-web` runs the `autopilot/employer` image on 3100 behind the host rule `employers.<domain>`; `employer-api` runs the api image's `/app/employer.js` on 8090, reachable only from `employer-web` over Service Connect (`employer-api.autopilot.internal`), with no public route. The employer API's task role holds only `rds-db:connect` as `autopilot_employer_login` and `elasticache:Connect` as `autopilot-<env>-employer` (`emp:` keys only); it reads only `employer-auth-keys` and `employer-client-assertion-key`. The WAF rule `EmployerSignInPerIp` blocks an IP after 100 requests to `employers.<domain>/auth/*` in five minutes. Setup and cole's steps: docs/runbooks/employer.md.
- **Employer worker (T-968 part 4d).** Built with the employer services. `employer-worker` runs the workers image's `/app/employer.js`, one task, 0.25 vCPU and 0.5 GB, no port and no ingress. Its task role holds only `rds-db:connect` as `autopilot_listing_login` and `autopilot_verifier_login`; it has no secret, bucket, key or cache, because it fetches pages of the domains companies claim. It checks companies only: `EMPLOYER_LISTING` is not set, so published jobs wait until T-969 adds that setting together with the model settings and the embedding key. `EmployerWorkerDown` pages when no task runs for 5 minutes.
- **Scaling.** Prod api (2 to 8 tasks, 200 requests per target) and web (2 to 6, 100) scale on request count and 60% CPU, scale-in cooldown 5 minutes. The general workers run one to four tasks in prod, stepped on the oldest due outbox row (`outbox.oldest_pending_seconds`): +1 task when it has been over 120 s for 3 minutes (cooldown 2 minutes), -1 when it has been under 30 s for 15 minutes (cooldown 5 minutes); missing data never scales in. Each task takes an executor slot (`WORKER_MAX_SLOTS` 8, docs/design/T-702.md Q1). Privacy workers, gmail workers, admin and the scanner stay at one task.
- **Deploys.** Rolling, minimum healthy 100%, maximum 200%, circuit breaker with rollback. Tasks use immutable image digests; the deploy workflow (part 4) also pushes a git-sha tag so the ECR lifecycle rule cannot expire a live digest.
- **Stack size.** CloudFormation allows 500 resources per stack. The per-log-group metric filters (about 120) live in a nested stack under `Observability`, and the Auto lane (runner VPC and firewalls, attempt API, runner: about 120 resources) lives in the nested stack `AutoLane`, built only where `<env>AutoRunnerApiUrl` is set. With the lane, services and Gmail the dev platform stack is 336 resources (it was 456). `infra/test/services.test.ts` fails any stack over 450 in plain, services, runner and Gmail combinations, so the next split is planned, not forced by a failed deploy.
- **Moving a construct into a nested stack replaces it.** CloudFormation identifies a resource by its logical id and the stack it is in, so the first deploy of a template whose constructs moved into `AutoLane` deletes the old runner VPC, firewalls, attempt API and runner and creates new ones (names that must be unique, such as the endpoint service and the hand-off bucket, can collide; stateful resources keep their data only with retention). Nothing with the lane is deployed yet, so nothing is replaced today. If a lane is ever deployed from a template made before the split, deploy it as delete-then-create in a quiet window, not as an in-place update. The split changes no permission: `infra/test/auto-lane-split.test.ts` flattens the stack and its nested stacks, compares every IAM role and policy, key, security group, security group rule and firewall resource by content against `infra/test/fixtures/auto-lane-flat.json` (captured on main before the split), and fails on any difference apart from the two it names (the second default-security-group restrictor, and one duplicate ALB egress rule). To regenerate the fixture after an intended change, run it with `UPDATE_AUTO_LANE_FIXTURE=1` on the commit you trust.
- **S3 access log grants across stacks.** CDK drops the source ARN and source account conditions from a log delivery grant when the logging bucket is in another stack, which would let any bucket in the account write into it. `AutoRunner.allowLogDelivery` adds the scoped grant from the platform stack and sets the logging configuration directly; keep that if more buckets move into nested stacks.
- **Image retention.** The lifecycle rules keep the last 30 images per repository, so a rollback target older than that is gone; the deploy workflow (part 4) tags every image with its git sha so a live digest is never untagged.
- **Deploy role permissions (part 4a).** Besides assuming the CDK bootstrap roles, `autopilot-<env>-github-deploy` can push to the five `autopilot/*` repositories of its account, run only `autopilot-<env>-migrate` on `autopilot-<env>` (passing only the migrate execution and task roles to ECS), read how that task ended (`ecs:DescribeTasks`, its log group), read the platform stack's outputs, and read and write `/autopilot/<env>/deploy/*` in SSM (the last good digests; never a secret). The names are fixed in `infra/src/names.ts` so this stack needs no output from the platform stack. `infra/test/ci-pipeline.test.ts` pins each statement.

## Staging environment (T-702 part 4c)

- **Its own account.** `stagingAccount` (CDK_STAGING_ACCOUNT, GitHub variable `AWS_STAGING_ACCOUNT_ID`) enables the `Autopilot-staging-*` stacks; without it nothing changes. Dev, staging and prod must be three different accounts: synth fails if two share one, because role and repository names are per environment, not per account.
- **Shape.** Prod's data settings at a smaller size: multi-AZ `t4g.large` Postgres with deletion protection and retained data, two NAT gateways, two api and two web tasks and no autoscaling, log objects in governance mode for 30 days. `ENV` is `staging`, so the submit guard refuses submission (only `prod` may submit). VPC 10.15.0.0/16, runner range 10.32.0.0/19.
- **Setup.** The same one-time steps as dev (bootstrap, CI stack, OIDC subject template, environment `staging` limited to `main`), with the `AWS_STAGING_*` variables named in docs/runbooks/deploy.md. Staging uses a WorkOS staging tenant, test-mode Stripe and no real Gmail beyond test inboxes.
- **Promotion access.** When the next environment's account is configured, each registry's repository policy lets only that environment's deploy role pull (`PromotionPull`), and that role gets read-only access to the previous account's five repositories (`PromotionPullFromPrevious`). Once staging or prod has an account, dev, staging (if built) and prod must all have one: an unset account would deploy into whatever account the caller's credentials point at.

## Budgets and private endpoints (T-981)

- `monthlyBudgetUsd` in `infra/src/config.ts` must stay above the priced floor of the environment. `infra/test/cost-floor.test.ts` prices the synthesized stacks (NAT, interface endpoints per zone, load balancers, database, bastion, keys, secrets, WAF, cache, Fargate at minimum counts, list prices of us-east-1 in `infra/test/cost-floor.ts`) and requires the 80% warning to be at least 25% above that sum, which leaves room for what is priced by use (logs, traffic, metrics). When a stack change moves the floor past that, the test fails: raise the budget on purpose, or cut the cost. Add a price to `cost-floor.ts` when a new priced resource type appears.
- Interface endpoints sit in `endpointZones` zones: dev and staging use one zone for all nine, production uses all three zones for the six that services use (Secrets Manager, KMS, Logs, ECR api and dkr, STS) and one zone for the three that only the break-glass machine uses (SSM). Private DNS answers with the endpoint in the zone that has one, so a task in another zone reaches it across the VPC (a few cents of cross-zone traffic). If the one zone of dev or staging is down, tasks there lose their private path to AWS APIs until it is back.
