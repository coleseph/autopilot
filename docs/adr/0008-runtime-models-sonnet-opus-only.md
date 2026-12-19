# ADR-0008 — Runtime models: Sonnet 5.5 and Opus 5.5 only

- **Status:** Accepted (differs from the recommendation)
- **Date:** 2026-12-19
- **Deciders:** cole
- **Source:** D-08

## Context

The product calls models for extraction, classification, field mapping, tailoring, answers, coaching and strategy. The plan recommended Haiku 5.5 for high-volume routes to save cost.

## Options

1. Haiku 5.5 for high-volume routes, Sonnet 5.5 for writing and coaching, Opus 5.5 rarely.
2. Sonnet 5.5 and Opus 5.5 only.

## Decision

Option 2. High-volume routes (`extractRequirements`, `extractKnockouts`, `mapField`, `classifyIntent`, `classifyEmail`, `rerankMatches`) run on Sonnet 5.5 at low effort, each behind deterministic rules first and per-job or per-signature caching. Writing and coaching routes run on Sonnet 5.5 at medium/high effort. Opus 5.5 serves `weeklyStrategyNarrative` only.

## Consequences

- Higher unit cost on volume routes, offset by rules-first, caching shared across users, the Batch API for non-urgent enrichment, and prompt caching on stable prefixes.
- The routing table in `packages/llm-gateway` rejects any model id outside the two allowed; a test asserts it.
- Cost per application is tracked by T-508 and feeds pricing (ADR-0018).

Downstream amendments already applied: T-106 routing table and doc 04 §8.

Amendment (2026-12-19, T-113): Opus 5.5 also serves `gradeRubric`, the offline judge of the LLM evaluation harness. It only grades synthetic eval cases in the nightly and record jobs and is never called by an app, so product runtime still uses Opus for `weeklyStrategyNarrative` only. The model set stays Sonnet 5.5 and Opus 5.5.

## Unblocks

T-106.
