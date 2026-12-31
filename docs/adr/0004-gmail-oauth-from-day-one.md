# ADR-0004 — Gmail: OAuth gmail.modify and CASA from day one

- **Status:** Accepted (differs from the recommendation), amended by ADR-0043
- **Date:** 2026-12-19
- **Deciders:** cole
- **Source:** D-04

## Context

Job-search email needs triage (rejections archived, interviews surfaced). `gmail.modify` is a restricted scope: production use needs Google OAuth verification and a CASA assessment, which current lab list prices put at about $0.5k–$5.4k per year. Unverified apps are capped at 100 users.

## Options

1. Phased: plus-address + generated filter XML, then a user-owned Apps Script, then OAuth `gmail.modify` with CASA.
2. OAuth `gmail.modify` with CASA now.
3. Filter XML only for v1.

The plan recommended option 1 with phase 3 pulled forward.

## Decision

Option 2. The primary inbox path is server-side OAuth `gmail.modify` with incremental consent, Gmail push (Pub/Sub watch + history sync) and a polling fallback. Google verification and CASA (T-513) gate public launch. The filter-file generator (T-501) is kept only as a fallback for users who decline Gmail access. The Apps Script path (T-503) is deferred and built only if Google approval stalls.

## Consequences

- T-504 is CRITICAL and lands with the inbox wave; T-513 is a new CRITICAL launch gate.
- OAuth tokens are S2 and encrypted with a separate KMS key; no email body is persisted anywhere, including logs and traces (test in T-504).
- Label and archive only, with undo and dry run; verification codes and interview/assessment mail are never moved.
- Until verification, Gmail access is capped at 100 users and the cap is enforced in code.
- CASA scope stays narrow: only the inbox worker touches Gmail data.

Downstream amendments already applied in the roadmap: T-501 (fallback), T-503 (deferred, LOW), T-504 (CRITICAL, day one), T-513 (new). Doc 04 §11 and doc 05 §6 updated.

## Unblocks

T-504, T-513, T-501 (as fallback).
