# ADR-0017 — Interview coach with voice practice from the start

- **Status:** Accepted (differs from the recommendation)
- **Date:** 2026-12-19
- **Deciders:** cole
- **Source:** D-19

## Context

cole's lesson from many interviews: practise likely questions and STAR answers (Situation, Task, Action, Result) rather than over-researching. Speaking answers aloud is closer to the real thing than typing. The plan recommended text first and voice later.

## Options

1. Text practice first, voice later.
2. Voice practice from the start (spoken answers, transcription, STAR feedback), with text as a fallback.

## Decision

Option 2. The coach captures audio in the browser, transcribes it through the provider in ADR-0019, and gives rubric feedback (STAR completeness, specificity, measurable result, length and pace, filler words, relevance).

## Consequences

- Audio is S2: uploaded or streamed over short-lived signed credentials, transcribed, then deleted within 24 hours; transcripts are kept until the user deletes them.
- Mic permission is requested only on the practice screen, with explicit consent.
- T-602 is an L-sized Opus design → Sonnet impl item; the speech-to-text choice became D-21.

Downstream amendments already applied: T-602 delivers and acceptance criteria.

## Unblocks

T-602 scope (with ADR-0019).
