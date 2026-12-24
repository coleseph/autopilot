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
- **Checkov** scans the synthesized templates in CI (the `infra` job in `.github/workflows/ci.yml`); skips are listed with reasons in `.checkov.yaml`.
- **Snapshots** make every template change visible in review.

## T-005 security acceptance

| #              | Requirement                                                                                            | Status                                                                                                                                                                                                                                                                                                                                                                            |
| -------------- | ------------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| S1 [TM-SIT-01] | App, API, downloads and portfolio sites on separate hostnames; portfolio on its own registrable domain | **Deferred** to the web deploy item and T-605 (no hostnames exist yet; the ALB serves only the API).                                                                                                                                                                                                                                                                              |
| S2 [TM-KEY-02] | KMS scoped by role and encryption context; Decrypt only where S3 plaintext is needed; Decrypt audited  | Task roles use the objects key only via `kms:ViaService` = S3 and only for their own buckets (`kms:EncryptionContext:aws:s3:arn`). Workers have no data-key access. The API may use the data key only with a `user_id` encryption context; T-104 must pass it on every envelope call. The trail records all management events, which include every KMS Decrypt / GenerateDataKey. |
| S3 [TM-DSC-01] | Per-service egress allowlists; crawler egress via proxy; IMDSv2 hop limit 1                            | **Partly deferred** to T-409 (Auto runner): security groups allow HTTPS out only, and domain allowlists plus the crawler proxy need AWS Network Firewall or a proxy service. Compute is Fargate-only, which exposes no EC2 instance metadata service; if EC2 capacity is ever added it must require IMDSv2 with hop limit 1.                                                      |
| S4 [TM-OBS-02] | Logs in a locked bucket; app roles cannot delete logs                                                  | Multi-region CloudTrail with log-file validation into an Object Lock bucket (SSE-KMS); ALB logs in a second Object Lock bucket (governance 30 days in dev, compliance 365 days in prod). Flow, WAF, ECS exec and RDS logs are KMS-encrypted CloudWatch groups. API and Workers roles carry an explicit `DenyLogTampering` statement on log buckets, log groups and the trail.     |
| S5 [TM-SUP-03] | Deploy role trusts only main + protected environment                                                   | OIDC trust requires `sub` = `repo:coleseph/autopilot:environment:<env>:ref:refs/heads/main`, which needs the repo's OIDC subject template and environment branch policies from the runbook.                                                                                                                                                                                       |

First-time account setup and deploys: [docs/runbooks/infra.md](../docs/runbooks/infra.md).
