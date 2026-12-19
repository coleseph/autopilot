# ADR-0010 — Discovery sources at launch

- **Status:** Accepted
- **Date:** 2026-12-19
- **Deciders:** cole
- **Source:** D-10

## Context

The product should hunt across as many channels as it legally and reliably can.

## Options

1. Public ATS boards, a JSON-LD career-page crawler, HN "Who is hiring", The Muse; licensed sources after review; no paid scrapers.
2. Add paid LinkedIn/Indeed scrapers for coverage.

## Decision

Option 1. Launch with Greenhouse, Lever, Ashby, SmartRecruiters, Recruitee and Workable public boards, a JobPosting JSON-LD crawler, HN "Who is hiring" and The Muse. USAJOBS and Adzuna only after a licence check. Workday read-only discovery only after a ToS review, and Workday jobs always go to Manual. No Remotive, no paid scrapers.

## Consequences

- Crawlers honour robots.txt, ETags and per-host rate limits.
- Each source has a licence/ToS note in `packages/sources` before it ships.

## Unblocks

T-305.
