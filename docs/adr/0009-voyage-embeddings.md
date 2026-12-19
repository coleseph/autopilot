# ADR-0009 — Voyage 4-lite embeddings in pgvector

- **Status:** Accepted
- **Date:** 2026-12-19
- **Deciders:** cole
- **Source:** D-09

## Context

Matching needs semantic recall over jobs and experience facts.

## Options

1. Voyage 4-lite ($0.02 per M tokens, 200M free) via the gateway, vectors in pgvector.
2. A self-hosted open embedding model in a worker.

## Decision

Option 1. Embedding calls go through `packages/llm-gateway` like every other model call; vectors live in Postgres with pgvector.

## Consequences

- Voyage joins the subprocessor list; only job text and S1 experience facts are embedded, never S2/S3 fields.
- The embedding model and dimension are stored with each vector so a re-embed migration is possible.

## Unblocks

T-308.
