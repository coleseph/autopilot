# Dev environment (cloud sessions and CI)

No laptop dependency: everything runs in a Claude Code cloud session or a GitHub Actions runner.

## One-time setup

```bash
bash scripts/setup-cloud.sh     # or: pnpm setup:cloud (once pnpm exists)
pnpm verify                     # typecheck, lint, format, unit tests, boundaries
```

The script is idempotent. It checks Node >= 22, enables pnpm via corepack, installs Postgres 16 and pgvector with apt
(falling back to the PGDG repo), runs `pnpm install --frozen-lockfile` (also for `fixtures/ats`, a standalone package),
installs Playwright Chromium only if the session has none, then starts the dev database.

## Database (no Docker)

| Command                   | Effect                                                              |
| ------------------------- | ------------------------------------------------------------------- |
| `pnpm dev:db`             | Init (first run), start, create `autopilot_dev`, apply seed         |
| `pnpm dev:db:stop`        | Stop the server                                                     |
| `scripts/dev-db.sh reset` | Wipe `.local/pgdata` and recreate                                   |
| `scripts/dev-db.sh url`   | Print the URL: `postgres://autopilot@127.0.0.1:54329/autopilot_dev` |

Integration tests read the URL from `scripts/dev-db.sh url` (override port/db/data with `AUTOPILOT_PGPORT`,
`AUTOPILOT_PGDB`, `AUTOPILOT_PGDATA`). The server listens on 127.0.0.1 only with trust auth: dev data only, never real user data.
When run as root (cloud sessions) the server runs as the `autopilot-pg` system user because Postgres refuses root.

## Seed

`scripts/seed/seed.sql` is idempotent and currently enables `vector` and `pgcrypto`. T-101 adds schema and migrations.

## CI

`.github/workflows/setup-cloud.yml` runs the setup script from scratch and then `pnpm verify` (10 minute budget).
