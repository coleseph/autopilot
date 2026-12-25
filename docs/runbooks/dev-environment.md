# Dev environment (cloud sessions and CI)

No laptop dependency: everything runs in a Claude Code cloud session or a GitHub Actions runner.

## One-time setup

```bash
bash scripts/setup-cloud.sh     # or: pnpm setup:cloud (once pnpm exists)
pnpm verify                     # typecheck, lint, format, unit tests, boundaries
```

The script is idempotent. It checks Node >= 22, enables pnpm via corepack, installs Postgres 16 and pgvector with apt
(falling back to the PGDG repo), runs `pnpm install --frozen-lockfile`,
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

## Whole stack (`pnpm dev:stack`, T-701)

`pnpm dev:stack` starts the dev database, applies migrations, then runs the API (port 8080), the
general worker (health 8091), the privacy worker (health 8092) and the web app (port 3000) from
source, with environment variables only and no cloud account. Open
<http://localhost:3000/auth/login>: the dev sign-in signs you in as `dev@autopilot.test` with no
password page. Ctrl-C stops every process.

- The API uses the fake auth provider with `AUTH_DEV_EMAIL`, so the real callback, session and
  cookie code runs. The general worker answers model calls from LLM replay fixtures.
- All processes share `LOCAL_KMS_SEED`, so the workers can unwrap the per-user keys the API wrapped.
- Dev secrets are created once in `.local/dev-stack.env` (gitignored, mode 0600) and reused.
  Delete the file and run `scripts/dev-db.sh reset` together, since the old keys wrap existing rows.
- `pnpm dev:stack --check` boots everything, signs in, checks that Today renders and stops. CI
  runs it after the integration tests, with `DEV_STACK_DATABASE_URL` pointing at its Postgres.
- `LOCAL_KMS_SEED` and `AUTH_DEV_EMAIL` are refused outside dev and test.

## Try the product with made-up jobs (`pnpm demo`)

`pnpm demo` runs the system test's stack for a person to click through: six jobs at made-up
companies, a scripted AI and a made-up inbox. It needs no account and no key. Every process has the
egress guard, so it cannot reach an employer, Google or a model. The first start takes a few minutes.

- Open <http://localhost:3000/auth/login>. The account has a sample resume, matches, one draft to
  review and a triaged inbox. A page that asks for a 6-digit code takes `123456`.
- `pnpm demo --new` starts with an empty account, to walk through onboarding. Skip the Gmail step:
  its button opens the real Google page, which refuses the made-up client.
- Every run starts from a new database and removes it on Ctrl-C, so nothing you type is kept.
- `pnpm demo --check` boots, seeds, loads Today and stops. It uses the same ports as
  `pnpm dev:stack`, so run one at a time. `DEMO_DATABASE_URL` replaces the local dev database.
- On Windows, run it in WSL and open the address in the Windows browser.

## Seed

`scripts/seed/seed.sql` is idempotent and currently enables `vector` and `pgcrypto`. T-101 adds schema and migrations.

## CI

`.github/workflows/setup-cloud.yml` runs the setup script from scratch, once a day and when the scripts, `package.json` or the lockfile change on main. It then checks that the tree works: the toolchain resolves, `@autopilot/contracts` typechecks, Playwright's Chromium launches and the dev database loads pgvector. It does not run `pnpm verify`, because `ci` already runs every check in it.
