# ADR-0016 — US region only, with fixed retention rules

- **Status:** Accepted
- **Date:** 2026-12-19
- **Deciders:** cole
- **Source:** D-16

## Context

We hold resumes, contact data, tokens and special-category answers; retention and region must be decided before the schema and buckets exist.

## Options

1. US region only; no email bodies stored; browser traces and screenshots 30 days; submitted-application snapshots until the user deletes them; full deletion within 30 days with crypto-shredding.
2. Longer retention for analytics.

## Decision

Option 1. Interview-practice audio follows ADR-0017: deleted within 24 hours of transcription.

## Consequences

- S3 lifecycle rules enforce 30-day traces and 1-day practice audio; tests use clock control.
- Account deletion destroys the wrapped DEK so backups become unreadable.
- Every vendor we add must process in the US (checked for WorkOS in ADR-0006 and Amazon Transcribe in ADR-0019).

## Unblocks

T-104, T-210, T-502.
