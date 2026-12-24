# ADR-0027 — Auth state and rate limits live in a shared Valkey store

- **Status:** Accepted
- **Date:** 2026-12-19
- **Deciders:** lane O3 (T-709), watchdog Opus review; D-23 taken on its recommendation under D-22 (cole can change it before T-709 merges)
- **Source:** Audit 1 finding F-09, decision D-23

## Context

`KvStore` holds extension pairing codes, the used-code and device deny lists, the active-pairing cache, step-up challenges, lockout counters and the public opt-out daily cap. Its only implementation was `MemoryKv`, and `@fastify/rate-limit` used its in-memory default. With two API tasks, a pairing code made on one task fails on the other, a revoked device keeps working on other tasks for up to 30 seconds, every counter and route limit is per task (N tasks give N times the limit), and a restart clears all of it.

## Options

1. **ElastiCache Serverless for Valkey** in the private subnets, TLS, IAM auth.
2. A Postgres table with a sweeper.
3. DynamoDB with TTL.

## Decision

Option 1.

- **Store.** `apps/api/src/auth/kv-valkey.ts` implements `KvStore` on the `ioredis` client (Valkey speaks the same protocol). `incr` and the rate-limit `hit` are single-key Lua scripts (`INCR` plus `EXPIRE`/`PEXPIRE` on the first hit), `take` is `GETDEL` and `setNx` is `SET NX EX`, so every operation is atomic and cluster-mode safe.
- **Keys.** `hashKeys` turns every logical key into `ap:` + HMAC-SHA256(key secret, key). No user id, pairing id, email, IP or token reaches the store. The key secret is its own 32-byte secret. Values may hold ids such as a user id (private subnet, TLS, IAM auth, short TTLs), but never a token, secret, code or any S2 or S3 field in clear.
- **Rate limits.** `kvRateLimitStore` is the `@fastify/rate-limit` store. It keeps one fixed window per route and caller in the same store, so a limit of N holds at N across tasks.
- **Fail closed.** No command is retried, and each command has a 500 ms deadline, including while the client reconnects. Every failure becomes `KvUnavailableError`, an `unavailable` AppError (503). Anything that needs auth state therefore ends in 503 and grants nothing: pairing, token exchange, extension bearer tokens, step-up and lockout. `auth`- and `llm`-class routes also get the store error from the rate limiter (`llm` because model spend is the cost-abuse surface, and N tasks each allowing a local share could exceed the budget the limit protects). Other routes fall back to a strict local limit, a quarter of their normal limit per task. Each failure is logged as `kv.unavailable`, so an outage is visible.
- **Infra (T-709 part 2).**
  - A `Cache` construct with a serverless Valkey cache in the private isolated subnets.
  - A security group open only to the API service on 6379.
  - An IAM-auth user with the API task role allowed `elasticache:Connect`.
  - Alarms on throttled commands, connection failures and the `kv.unavailable` log metric.

## Consequences

- Revocation is immediate on every task: the deny entry is in the shared store.
- A store outage takes sign-in-adjacent flows down (503). This is the intended trade: auth state is never guessed, and nothing is granted.
- Web sessions are unaffected, because their state is in the provider session and our database, not in the store.
- One more managed service. Its cost is small at our size, and it puts no load on Postgres.
- Tests run the same `KvStore` contract against `MemoryKv` and a real Valkey (a CI service container), so the two cannot drift.
- T-714 (the shared per-host crawl budget) uses the same store.

## Wiring (part 2)

- **Workers (T-714):** the workers connect as their own IAM cache user, `autopilot-<env>-workers` (output `KvWorkersUser`), whose ACL allows the same commands on `crawl:*` keys only; the API user stays on `ap:*`. Workers hash keys with `crawl-key-secret` and `keyPrefix: CRAWL_KEY_PREFIX`, never `kv-key-secret`. Port 6379 is open from the API and worker security groups only.
- **Moved (T-714):** the store, the IAM token provider and the `KvStore` contract now live in `packages/kv` (`@autopilot/kv`, contract tests at `@autopilot/kv/testing`), unchanged, so workers can use them. Paths above that name `apps/api/src/auth/kv*.ts` refer to `packages/kv/src/{kv,valkey,iam}.ts`.

- Infra: `infra/src/constructs/cache.ts` (`Cache`). Stack outputs `KvEndpoint`, `KvCacheName` and `KvUser`; the secret `kv-key-secret` (32 random bytes) goes to the API task only.
- The API connects with `createValkeyKvWithIam({ url: 'rediss://<KvEndpoint>:6379', keySecret, username: <KvUser>, refreshMs, token: iamTokenProvider({ cacheName, userId: <KvUser>, region }) })` (`apps/api/src/auth/kv-iam.ts`). Tokens last 15 minutes and are refreshed with `AUTH` every 10; connections live up to 12 hours and reconnect with a fresh token.
- The Valkey user may run only the commands in `KV_COMMANDS`, on keys `ap:*`; the `default` user is disabled.
- **Wired (T-810):** `apps/api/src/kv-wiring.ts` builds that client from `KV_URL`, `KV_KEY_SECRET`, `KV_USER` and `KV_CACHE_NAME` (infra sets them on the API task only), and main waits for the connection before it listens. Config refuses a non-TLS `KV_URL` outside dev and test.

## Unblocks

T-709 acceptance criteria 1 to 5; T-714.
