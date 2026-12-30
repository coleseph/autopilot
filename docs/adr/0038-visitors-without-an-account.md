# ADR-0038 — What a visitor without an account agrees to, and what they see

- **Status:** Accepted
- **Date:** 2026-12-30
- **Deciders:** cole
- **Source:** D-31, D-32

## Context

The website opens with a chat before there is an account (ADR-0036). A model may read what the visitor types, and the answer shows something of the job database.

## Options

1. For agreement (D-31): a line under the box that names the provider, where pressing the button is the agreement; or an Allow or Not now question before the first message; or no AI until there is an account.
2. For what is shown (D-32): a count and up to five sample jobs per search; or counts only; or every match, with paging.

## Decision

cole chose "Yes, one line" and "Yes, count and five jobs" on 2026-12-30.

- One line under the box names the AI provider. Pressing the button is the agreement, and the version shown is recorded with the guest. The full question of T-924 follows once at sign-up.
- A lawyer reads the wording before the page opens to the public.
- A visitor sees how many jobs fit and at most five of them, as facts only. There is no paging. The rest opens after sign-up.

## Consequences

- The page can be built now; it cannot open before the wording is read. That stays a launch condition.
- The phone app keeps its explicit question before the first message.
- This narrows the "no signed-out search" rule of T-964 to at most five sample jobs per search.

## Unblocks

T-863, T-865, T-866, T-868.
