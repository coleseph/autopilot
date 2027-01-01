# ADR-0003 — Three job lanes with a deterministic policy

- **Status:** Accepted, amended by ADR-0033 and ADR-0040
- **Date:** 2026-12-19
- **Deciders:** cole
- **Source:** D-03

## Context

cole wants a "digital recruiter" that auto-applies where possible, asks for one click where needed, and hands off the rest. The placement must be explainable and testable, never an LLM judgement.

## Options

1. Three lanes (Auto, One-tap, Manual) chosen by a deterministic policy, as written in doc 03 D-03.
2. Two lanes (assisted vs manual) with no Auto.
3. Per-job LLM decision.

## Decision

Option 1, as proposed:

- **Auto (L2):** user opted in for that profile (with step-up MFA); ATS on the allowlist; every field mapped with confidence ≥ 0.95; no risky question without a stored, user-confirmed answer; no bot challenge on that board in 30 days; fit ≥ the profile threshold; within the daily Auto cap (default 5).
- **One-tap (L1, default):** everything prefilled and tailored; the user reviews and submits.
- **Manual:** account creation, Workday/iCIMS/Taleo, assessments, unknown required fields, or risky questions we cannot answer; we provide a prep checklist and materials.

Auto launches disabled for everyone until T-409 passes its gate.

## Consequences

- The lane policy lives in `packages/core/policy` as a pure function with a truth-table test; it is an invariant carrier (Opus review).
- Every placement stores its reasons so the UI can explain it.

## Unblocks

T-310, T-311, T-409.
