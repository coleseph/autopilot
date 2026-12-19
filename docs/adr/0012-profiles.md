# ADR-0012 — Profiles share one experience bank and override targeting

- **Status:** Accepted
- **Date:** 2026-12-19
- **Deciders:** cole
- **Source:** D-12

## Context

Users target several kinds of role at once (cole's example: multiple roles with different resumes and titles) without re-entering their history.

## Options

1. One experience bank and one universal answer bank per user; profiles override targeting and profile-sensitive answers.
2. Fully separate profiles, each with its own facts and answers.

## Decision

Option 1. A profile owns target titles, seniority, resume variants, preferences (comp, location, remote/hybrid, industries, exclusions), autonomy and caps, and overrides for profile-sensitive answers (salary expectation, relocation, "why this field", cover-letter template). Everything else is inherited. A job matching several profiles uses the best-fitting one, and the same company is never applied to from two profiles in the same week.

## Consequences

- Answer resolution order: profile override → user answer → title-family pack → composed from facts with provenance → needs-you (doc 04 §7).
- The same-company weekly rule is enforced in the lane policy, not the UI.

## Unblocks

T-202 and the profile-dependent items after it.
