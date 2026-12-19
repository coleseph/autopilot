# ADR-0001 — AWS for everything, defined as code

- **Status:** Accepted
- **Date:** 2026-12-19
- **Deciders:** cole
- **Source:** D-01

## Context

Autopilot stores resumes, work-authorization answers, OAuth tokens and special-category self-ID answers. Keys, IAM and private networking for browser workers have to sit inside one trust boundary we can reason about and audit.

## Options

1. AWS for everything in TypeScript IaC (SST v3 or CDK): web via OpenNext on Lambda/CloudFront, API and workers on ECS Fargate, RDS Postgres 16 + pgvector, S3 with SSE-KMS, KMS envelope encryption, Secrets Manager, GitHub OIDC deploys.
2. Vercel (web) + Supabase (Postgres, auth, storage) + Fly.io (workers and browsers).
3. Google Cloud (Cloud Run, Cloud SQL, GCS, Cloud KMS).

## Decision

Option 1. All runtime infrastructure lives in AWS, US regions only (ADR-0016), defined in code under `infra/`. Deploys use GitHub OIDC; no long-lived cloud keys anywhere.

## Consequences

- One trust boundary and one IAM model; per-user envelope encryption uses KMS directly (doc 05 §3).
- AWS-native services are preferred when a vendor is otherwise equal, because they add no new subprocessor (this drove ADR-0019).
- Slower start than option 2; T-006 carries the IaC skeleton and policy scans (Checkov/cdk-nag).
- Laptop storage is not used for any runtime data (ADR-0021).

## Unblocks

T-006, T-104, T-109, T-409.
