# ADR-0036 — The website opens with a chat, and matching comes before the account

- **Status:** Accepted
- **Date:** 2026-12-30
- **Deciders:** cole
- **Source:** D-30

## Context

A signed-out visitor sees only a sign-in page (doc 19, F-84), and a new account goes through nine steps before it sees a job (F-80). On 2026-12-30 cole asked for "0 barriers to start using": a chat that asks what jobs the person wants, fills in the facts needed to match, says how many jobs match and what two more answers would add, and then offers the profile and automatic applying, with a paywall at some later point.

## Options

1. A chat on the landing page that matches before there is an account.
2. A marketing page that leads to sign-up, then a shorter onboarding (T-857 with T-853).
3. The chat, but only after sign-up.

## Decision

Option 1. The design is docs/plan/21_START_CHAT_DESIGN.md. Engineering choices taken with it under D-22:

- The model only turns words into facts. Code picks the questions, counts the jobs and writes every reply.
- A visitor's facts live in a separate, sealed, short-lived store, not in the users table.
- Veteran status and the other self-identification answers are asked after sign-up, on a card that no model reads, and never affect matching.
- The place for a paywall is built now and stays off.

## Consequences

- People without an account can cause model calls, so there is a separate guest budget, with limits per visitor and per address.
- ADR-0013 stands: self-identification still needs an explicit answer for each question before the first application.
- T-857 no longer owns the front page; it keeps the other public pages. T-853 stays for people who sign up another way.
- The page opens to the public only when the job database is full enough for the counts to mean something.

## Unblocks

T-863, T-864, T-865, T-866, T-867, T-868, T-869, T-870, T-871, T-872, T-873, T-874.
