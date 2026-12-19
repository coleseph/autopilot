# ADR-0022 — Runner PRs auto-merge when checks pass

- **Status:** Accepted
- **Date:** 2026-12-19
- **Deciders:** cole
- **Source:** D-22

## Context

Nine parallel runners (doc 11) work through the roadmap. Waiting for cole to merge each PR would stall them; cole asked that everything merge automatically.

## Options

1. Runners squash-merge their own PRs once required checks pass; Opus-review items also need the watchdog's approval.
2. cole merges every PR.

## Decision

Option 1. PRs for items marked "Opus review" in doc 08, and any PR touching an invariant carrier (doc 09 §3), need the Opus watchdog's approving review before merge. Until CI exists (T-003), "checks pass" means the runner ran `pnpm verify` and the item's tests and pasted the result in the PR. cole reviews after the fact; reverts go through a `T-xxx: revert` PR.

## Consequences

- Branch protection (T-003 runbook) must allow the runners to merge while still requiring checks and, where needed, the watchdog review.
- CI gates (T-003) carry more weight because no human sees most PRs before merge.

## Unblocks

T-003 (branch-protection runbook) and every runner PR.
