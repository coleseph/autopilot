#!/usr/bin/env bash
# pnpm demo: the web app with made-up jobs, a scripted AI and a fake inbox. No accounts needed.
# Pass --new for an empty account, --check to boot, seed and stop. See docs/runbooks/dev-environment.md.
set -euo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")/.."
DATABASE_URL="${DEMO_DATABASE_URL:-$(scripts/dev-db.sh start | tail -n 1)}"
export DATABASE_URL
exec node_modules/.bin/tsx tools/system-test/demo.ts "$@"
