# CASA assessment evidence (T-513)

Google assigns the assurance level, AL1 or AL2, when it asks for the assessment. At AL2 the lab tests every CASA requirement across the application, its deployment infrastructure and any user data store. All levels have the same requirements; only the method changes. CASA requirements derive from OWASP ASVS, and our baseline already maps all 253 ASVS 5.0 Level 1 and 2 requirements ([../asvs-map.md](../asvs-map.md)). We prepare for AL2 so that a lower level needs no extra work.

## 1. Scope for the lab

| In scope                                                                               | Where                                                                   |
| -------------------------------------------------------------------------------------- | ----------------------------------------------------------------------- |
| Web app and API (consent, inbox settings, activity, undo, disconnect, Pub/Sub webhook) | `apps/web`, `apps/api` (routes `inbox.gmail_*`)                         |
| Inbox worker (sync, classification, label changes, revoke and purge)                   | `apps/workers/src/gmail`, `packages/inbox`                              |
| LLM gateway (the only path to the AI provider)                                         | `packages/llm-gateway`                                                  |
| Data stores and keys                                                                   | RDS Postgres (RLS), KMS keys, Secrets Manager: `infra/src/constructs/*` |
| Deployment                                                                             | AWS ECS Fargate behind an ALB on 443 only; CDK in `infra/`              |

Out of scope: the browser extension's ATS form filling. It never touches Gmail data.

## 2. Scans

Store each run's output in `scans/<YYYY-MM-DD>-<tool>.<ext>` and link it from the table. The lab may run its own tools; keep ours to show continuous practice.

| Scan           | Tool                                                                                               | When                                                                 | Status                                                                                       |
| -------------- | -------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------- | -------------------------------------------------------------------------------------------- |
| SAST           | CodeQL (javascript-typescript) and Semgrep OSS with the repo rules in `.semgrep/`                  | Every PR and push to main (`.github/workflows/codeql.yml`, `ci.yml`) | Running in CI; export the latest SARIF from the Security tab into `scans/` before submission |
| Secrets        | gitleaks                                                                                           | Every PR (`ci.yml`)                                                  | Running                                                                                      |
| Dependencies   | osv-scanner against `pnpm-lock.yaml`, with the remediation SLA (critical 7 days, high 30 days)     | Daily (`scheduled-security.yml`)                                     | Running                                                                                      |
| DAST           | OWASP ZAP (`zap-baseline.py`, then an authenticated full scan with a test account) against staging | Before submission and after each remediation                         | **Needs staging.** The AWS stacks are not deployed yet (docs/runbooks/infra.md).             |
| Infrastructure | cdk-nag (AwsSolutions) on every synth                                                              | Every PR (`infra/test/nag.test.ts`)                                  | Running                                                                                      |

The DAST commands, to run from a machine allowed to reach staging:

```bash
docker run --rm -v "$PWD/docs/security/casa/scans:/zap/wrk" ghcr.io/zaproxy/zaproxy:stable \
  zap-baseline.py -t https://staging.<domain> -r "$(date +%F)-zap-baseline.html"
docker run --rm -v "$PWD/docs/security/casa/scans:/zap/wrk" ghcr.io/zaproxy/zaproxy:stable \
  zap-api-scan.py -t https://staging-api.<domain>/openapi.json -f openapi -r "$(date +%F)-zap-api.html"
```

Never point a scan at production or at a third party's site.

## 3. Policies the lab will ask for

| Policy                                                               | Where it is written down                                                                                                                                                 |
| -------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Data classification and handling                                     | [../data-classification.md](../data-classification.md), `docs/security/register/classification.py`                                                                       |
| Threat model                                                         | [../threat-model.md](../threat-model.md) (Gmail: TM-INB-01..06)                                                                                                          |
| Cryptography and key management                                      | [../crypto.md](../crypto.md), `infra/src/constructs/keys.ts`                                                                                                             |
| Access control (RLS, system scopes, support access with user grants) | `docs/plan/05_SECURITY_MODEL.md`, `packages/db/src/scopes.ts`, docs/design/T-512.md                                                                                      |
| Logging, audit and redaction                                         | `packages/observability/README.md`                                                                                                                                       |
| Data retention and deletion                                          | `packages/core/src/privacy/` (retention rules), T-210 deletion engine                                                                                                    |
| Vulnerability management                                             | `scheduled-security.yml` (SLA), branch protection runbook                                                                                                                |
| Incident response                                                    | **To write** before submission: who is paged, how a token compromise is handled (revoke every grant, rotate the credentials key, notify users and Google). Owner: T-510. |
| Secure development                                                   | `CLAUDE.md`, `docs/plan/06_ENGINEERING_STANDARDS.md`, required CI checks                                                                                                 |
| Workstations and portable media                                      | **To write**: production data is never copied to laptops or removable media; admin access needs MFA. Owner: cole.                                                        |

## 4. Known gaps to close before the lab starts

1. **Deploy staging** with the Gmail OAuth client in Testing mode and a test Google account, so that DAST and the demo video can run. (infra runbook; cole)
2. **Wire production dependencies.** Nothing builds the production `AppDeps.gmail` or the worker handlers from config yet. Each needs the credentials key id, the Google client id and secret from Secrets Manager, the push audience, the service account and the topic. This is part of the deployment work.
3. **Incident response and workstation policies** (section 3).
4. **Pub/Sub setup.** Grant `gmail-api-push@system.gserviceaccount.com` publish rights on the topic. Configure the push subscription with OIDC auth using our push service account and the webhook URL as audience.
