# ADR-0007 — DBOS Transact for durable workflows, behind our own state machine

- **Status:** Accepted
- **Date:** 2026-12-19
- **Deciders:** cole
- **Source:** D-06

## Context

Discovery, tailoring, applying and inbox sync are long-running, retryable and must survive crashes without double-submitting.

## Options

1. DBOS Transact (durable workflows stored in our Postgres, TypeScript).
2. Temporal Cloud (about $100/mo minimum, separate cluster).
3. Inngest.
4. pg-boss plus our own state machine.

## Decision

Option 1. Application state is owned by our typed transition table in `packages/core/state-machine`; DBOS only orchestrates steps. pg-boss is the documented fallback.

## Consequences

- No extra infrastructure; workflow state is covered by the same backups and RLS posture as the rest of the data.
- `applications.state` may be written only through the state machine (Semgrep rule, doc 05 §5).
- Submit steps are idempotent with a submission key so a replayed workflow cannot submit twice.

## Unblocks

T-107.
