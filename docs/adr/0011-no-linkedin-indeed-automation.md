# ADR-0011 — No LinkedIn, Indeed or Glassdoor automation

- **Status:** Accepted
- **Date:** 2026-12-19
- **Deciders:** cole
- **Source:** D-11

## Context

Much job search starts on LinkedIn and Indeed, but their terms forbid automation and the brief rules it out.

## Options

1. No automation; resolve user-saved links to the company's ATS posting; parse the user's own job-alert emails once Gmail is connected.
2. Automate browsing or applying on these sites.

## Decision

Option 1. The extension's "save job" button captures only the URL and title of a page the user explicitly saves and never reads or acts on those sites otherwise. The resolver finds the same job on the company ATS. Job-alert emails are parsed by the inbox worker (ADR-0004). LinkedIn posting by the content agent uses LinkedIn's official member-share API only if T-606 confirms it is available; otherwise it produces copy-paste drafts.

## Consequences

- Extension host permissions exclude LinkedIn, Indeed and Glassdoor; save-job uses `activeTab` on user click.

## Unblocks

T-408 (save-job button), T-606.
