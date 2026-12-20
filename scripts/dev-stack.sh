#!/usr/bin/env bash
# pnpm dev:stack (T-701): local Postgres, API, both worker roles and web, no cloud account.
# Pass --check to sign in, load Today and stop. See docs/runbooks/dev-environment.md.
set -euo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")/.."
exec pnpm exec tsx tools/dev/dev-stack.ts "$@"
