# ADR-0018 — Set prices after real cost data

- **Status:** Accepted
- **Date:** 2026-12-19
- **Deciders:** cole
- **Source:** D-20

## Context

Runtime cost per application is estimated under $0.10 (doc 02 R-9), but the Sonnet-only volume routes (ADR-0008) and voice practice (ADR-0017) move that number.

## Options

1. Set prices now from estimates.
2. Defer the price until T-508 measures real cost; plan a free tier with a small monthly cap and one paid plan.

## Decision

Option 2. All plan limits are enforced server-side from day one so pricing becomes configuration.

## Consequences

- The gateway ledger, Transcribe minutes and Auto-runner minutes are attributed per user so cost per plan can be computed.

## Unblocks

Billing work after T-508.
