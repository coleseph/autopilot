# ADR-0015 — Agents draft; every send needs per-message approval

- **Status:** Accepted, amended by ADR-0039
- **Date:** 2026-12-19
- **Deciders:** cole
- **Source:** D-15

## Context

Agents for follow-ups, outreach, posts and portfolios can damage a user's reputation or break anti-spam law if they act on their own.

## Options

1. Draft only; every external action needs the user's approval per message; weekly caps; a kill switch per agent.
2. Autonomous sending within caps.

## Decision

Option 1. Sending starts as mailto/copy. Gmail `gmail.send` comes later as a separate consent (sensitive scope, OAuth verification, no CASA). Outreach has hard weekly caps. Each agent type has a kill switch.

## Consequences

- Every external effect is an `agent_action` in `pending_approval`; approval requires step-up (ADR-0006).
- Drafts are CAN-SPAM aware and pass the provenance validator.

## Unblocks

T-607 and all of W6.
