# ADR-0002 — Extension-first applying; cloud Auto runner off by default

- **Status:** Accepted, amended by ADR-0033, ADR-0034 and ADR-0042
- **Date:** 2026-12-19
- **Deciders:** cole
- **Source:** D-02

## Context

Greenhouse forms carry invisible reCAPTCHA by default and Greenhouse flags bot-like and mass applications (doc 02 R-4). A cloud headless browser applying for a user can be scored as a bot and silently spam-flagged, which hurts the user. Our hard rules forbid CAPTCHA solving and bot-challenge evasion.

## Options

1. Extension-first: a browser extension fills the form in the user's own browser and the user clicks submit; a cloud runner auto-submits only in a narrow Auto lane that is off by default.
2. Cloud-first: cloud browsers fill and submit everything they can; anything challenged goes to "needs you".
3. Extension only: no cloud submission ever.

## Decision

Option 1. The MV3 extension is the primary fill surface. The cloud Auto runner (T-409) exists but is disabled for every user until it passes its launch gate; when enabled it runs only for jobs the lane policy (ADR-0003) places in Auto.

## Consequences

- Any detected challenge aborts the run and moves the job to One-tap or Manual; there is no solving, stealth plugin or UA spoofing (doc 05 §2).
- The real-employer guard (T-008) and `SubmitGate` are mandatory before any submit path exists.
- The extension is a security-critical component: minimal host permissions, no remote code, audience-bound tokens (ADR-0006).

## Unblocks

T-405, T-408, T-409, T-310.
