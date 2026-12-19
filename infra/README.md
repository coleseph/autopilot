# infra

AWS infrastructure as code (AWS CDK v2, TypeScript), per ADR-0001 and T-006.

| Stack                      | What it holds                                                                                                                                                                                                                                                             |
| -------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `Autopilot-<env>-platform` | KMS keys (data, objects, secrets, telemetry), VPC (public / app / isolated data tiers, flow logs, VPC endpoints), RDS Postgres 16, S3 buckets, app secrets, ECS cluster with per-service task roles and security groups, ALB (HTTPS only) with WAF, monthly budget alarms |
| `Autopilot-<env>-ci`       | GitHub OIDC provider and the deploy role CI assumes (no long-lived keys)                                                                                                                                                                                                  |

Environments are `dev` and `prod` (`src/config.ts`), US regions only (ADR-0016). Account ids, certificate ARNs and alert emails are never committed: pass them as context (`-c devAccount=...`) or environment (`CDK_DEV_ACCOUNT`, `CDK_DEV_CERTIFICATE_ARN`, `CDK_DEV_ALERT_EMAIL`).

## Commands

```sh
pnpm --filter @autopilot/infra test        # snapshots, policy tests, cdk-nag gate
pnpm --filter @autopilot/infra test -u     # accept an intended template change
cd infra && pnpm exec cdk synth --quiet    # cdk-nag runs at synth and fails on any unacknowledged finding
checkov -d cdk.out --config-file .checkov.yaml
```

## Security gates

- **cdk-nag (AwsSolutions)** runs on every synth. Accepted findings live in `src/nag.ts`, one by one with a reason; IAM wildcards are acknowledged per resource, never per rule.
- **test/policy.test.ts** enforces the T-006 acceptance criteria directly: no security group open to `0.0.0.0/0` or `::/0` except the ALB on 443; no wildcard actions in any identity policy; `kms:*` only for the account root; buckets private, versioned, encrypted and TLS-only; Postgres private, encrypted, TLS-forced, backed up; OIDC trust pinned to this repo and environment; no IAM users or access keys.
- **Checkov** scans the synthesized templates in CI (`.github/workflows/infra.yml`); skips are listed with reasons in `.checkov.yaml`.
- **Snapshots** make every template change visible in review.

First-time account setup and deploys: [docs/runbooks/infra.md](../docs/runbooks/infra.md).
