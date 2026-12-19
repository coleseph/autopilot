# @autopilot/config

Typed, Zod-validated environment config (loaded once at startup) and feature flags with per-user overrides (T-111).

- `loadConfig(env)` validates and freezes config; throws `ConfigError` listing every bad variable. It never echoes values.
- When `ENV=prod`, debug/test/fixture switches are rejected (ASVS V13.4.2, V15.2.3).
- `createFlagEvaluator(store)` evaluates flags per user: override first, then deterministic percentage rollout, then default. The `FlagStore` interface is backed by the `feature_flags` and `feature_flag_overrides` tables; the pure evaluator has no I/O.
