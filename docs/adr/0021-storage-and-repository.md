# ADR-0021 — Cloud-first build; local copies only on the D: drive; private GitHub repo

- **Status:** Accepted
- **Date:** 2026-12-19
- **Deciders:** cole
- **Source:** D-17, D-18

## Context

cole's laptop C: drive is nearly full. cole asked that anything needing cloud storage be in the cloud and anything else use the Crucial D9 drive, never the laptop's own storage. Parallel cloud runners need a shared repository.

## Options

1. All builds and tests in cloud sessions; any local clone in WSL on D:; code in a private GitHub repo.
2. Local development on the laptop.

## Decision

Option 1. D:\ is the Crucial D9. Any local copy lives in WSL on D:, nothing on C:. The code lives in the private repo `coleseph/autopilot`.

## Consequences

- T-004's setup script must make a fresh cloud session self-sufficient (Postgres with pgvector, Playwright, seed data) with no dependency on the laptop.
- Runtime data never lands on the laptop; it lives in AWS (ADR-0001).

## Unblocks

T-004 and all parallel build sessions.
