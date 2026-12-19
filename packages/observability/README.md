# @autopilot/observability

OpenTelemetry setup, the only logger in the repo (classification-driven redaction) and the audit writer (T-105). Design: `docs/design/T-105.md`.

- `createLogger()`: pino JSON. Fields are either safe keys (`SAFE_KEYS`) or register columns wrapped in `col('table.column', value)`. S3 and E/K/H columns are dropped, S2 is `[REDACTED:S2]`, free text is `[S1-text]`, unknown keys are dropped and counted. Messages must be string literals (enforced by type). Every string also passes `scrubString`.
- `classification.generated.ts` is generated from `docs/security/register` by `node tools/observability/gen-classification.mjs`; a test fails when it is stale.
- `initTracing()` (apps only) starts OTel with http, fastify and pg instrumentation; spans pass an attribute allow-list before export. `currentTraceId()` returns the trace id as a UUID-shaped string; `injectCarrier()` / `withExtractedContext()` carry it through workflows and outbox rows.
- `writeAudit(tx, event)` writes `audit_events` in the caller's transaction; `trace_id` comes from the active span. `writeAuditDetached()` is for failures that never commit. Actions, targets and reasons are closed enums in `@autopilot/contracts`.

T-112: `createTraceExporter` (OTLP/HTTP, attribute allow-list), `sentryOptions`/`scrubSentryEvent` (no default PII, no user, cookies, bodies or query strings), and `alert-rules.ts` (shared with `infra/src/constructs/observability.ts`, which builds the log metric filters, alarms and dashboard). Apps emit `llm.call` (route, costUsd), `queue.depth` (queue, queueDepth, ageSeconds), `application.transition` (toState) and `llm.cap_ceiling` log lines for the dashboards and alarms; per-user LLM cost comes from `llm_calls`. The route-table audit assertion lands with T-108's implementation.

## Log inventory (ASVS V16.1.1)

| Layer               | What is logged                                                                                                         | Format                                       | Destination                                         | Retention             |
| ------------------- | ---------------------------------------------------------------------------------------------------------------------- | -------------------------------------------- | --------------------------------------------------- | --------------------- |
| API (Fastify)       | request start/end (route id, status, duration), authz denials and validation rejects (warn, `security_denied`), errors | pino JSON via this package                   | CloudWatch Logs (KMS), then the T-112 backend       | 90 days               |
| Workers / DBOS      | workflow and step start/end, retries, needs_you, errors                                                                | pino JSON                                    | CloudWatch Logs (KMS)                               | 90 days               |
| LLM gateway         | per call: route, model, tokens, cost, cache hit, outcome (no prompt text)                                              | `llm_calls` row and log line                 | Postgres and CloudWatch                             | 18 months / 90 days   |
| Audit               | catalog actions in `@autopilot/contracts`                                                                              | `audit_events` row and log line              | Postgres (append-only), Object Lock archive (T-112) | 3 years               |
| Application history | state transitions                                                                                                      | `application_events` row                     | Postgres (append-only)                              | life of account       |
| Web / extension     | client errors only                                                                                                     | Sentry (T-112), scrubbed with `redactFields` | Sentry (US)                                         | 30 days               |
| Infrastructure      | VPC flow, WAF, ALB, S3 access, CloudTrail, RDS                                                                         | AWS native                                   | CloudWatch (KMS) / Object Lock buckets (T-006)      | 90 days / 30-365 days |

No other sink is allowed. Timestamps come from the process clock; hosts sync through Amazon Time Sync.
