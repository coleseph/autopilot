# Runbook: AWS accounts, bootstrap and deploys

Use one AWS account per environment (dev, prod), in an AWS Organization, region `us-east-1`.

## One-time setup per account (an admin, from a workstation with SSO)

1. **Bootstrap CDK with a scoped execution policy.** The default bootstrap gives CloudFormation `AdministratorAccess`; do not use it. Create a customer-managed policy `autopilot-cfn-exec` that allows the services in `infra/` (ec2, rds, s3, kms, secretsmanager, ecs, elasticloadbalancing, wafv2, logs, iam scoped to `role/Autopilot-*` and `role/autopilot-*`, sns, budgets, lambda, serverlessrepo, cloudformation) and deny `iam:CreateUser` and `iam:CreateAccessKey`. Then:

   ```sh
   cd infra
   pnpm exec cdk bootstrap aws://<ACCOUNT>/us-east-1 \
     --cloudformation-execution-policies arn:aws:iam::<ACCOUNT>:policy/autopilot-cfn-exec
   ```

2. **Deploy the CI stack once by hand** (it creates the role CI uses, so CI cannot create it):

   ```sh
   CDK_DEV_ACCOUNT=<ACCOUNT> pnpm exec cdk deploy Autopilot-dev-ci
   ```

   If the account already has a GitHub OIDC provider, pass `-c devOidcProviderArn=<arn>`.

3. **GitHub settings** (repo → Settings → Environments → `dev`): add variables `AWS_DEV_ACCOUNT_ID` and optionally `AWS_DEV_CERTIFICATE_ARN` and `AWS_DEV_ALERT_EMAIL`. No secrets are needed. For `prod`, add required reviewers to the environment.

4. **Set secret values** (created as random placeholders by the platform stack):

   ```sh
   aws secretsmanager put-secret-value --secret-id autopilot/dev/anthropic-api-key --secret-string '<value>'
   ```

   Same for `voyage-api-key`, `workos-api-key`, `google-oauth-client`. Rotate vendor keys at the vendor at least every 90 days and on any suspected leak, then put the new value. The database master secret rotates automatically every 30 days.

## Deploys

- `main` deploys **dev** automatically after the scan job passes (`.github/workflows/infra.yml`), once `AWS_DEV_ACCOUNT_ID` is set. Until then the deploy job is skipped.
- **prod** deploys are added with the release pipeline; until then they are manual by an admin.

## Teardown

Dev data stores are destroyed with the stack, except Postgres (final snapshot; deletion protection must be turned off first). Prod retains every key, bucket and database.
