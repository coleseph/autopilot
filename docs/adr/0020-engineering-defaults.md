# ADR-0020 — Engineering defaults E-1 to E-8

- **Status:** Accepted
- **Date:** 2026-12-19
- **Deciders:** cole
- **Source:** E-1 to E-8 (doc 03 §C)

## Context

Parallel build sessions need one stack and one set of conventions so their work composes and stays testable, traceable and secure.

## Options

1. Adopt the defaults below.
2. Decide per package.

## Decision

Option 1:

| #   | Default                                                                           |
| --- | --------------------------------------------------------------------------------- |
| E-1 | TypeScript end to end, strict mode, pnpm + Turborepo monorepo                     |
| E-2 | Drizzle ORM (SQL-first)                                                           |
| E-3 | Fastify + Zod + generated OpenAPI; typed client package                           |
| E-4 | Next.js App Router for web; WXT for the MV3 extension                             |
| E-5 | Vitest (unit), real Postgres for integration, Playwright for fixtures and e2e     |
| E-6 | OpenTelemetry tracing, structured JSON logs with PII redaction, Sentry for errors |
| E-7 | Every model call through `packages/llm-gateway`; prompts are versioned files      |
| E-8 | Postgres row-level security on every user-owned table                             |

## Consequences

- dependency-cruiser and Semgrep enforce E-7 and the package boundaries (T-002, T-003).
- An RLS drift test fails CI if a user table lacks a policy (T-102).
- Sentry joins the subprocessor list; its payloads pass the same redaction layer.

## Unblocks

T-002, T-003, T-101, T-102, T-106 and every code item.
