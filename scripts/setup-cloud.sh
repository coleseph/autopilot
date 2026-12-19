#!/usr/bin/env bash
# Idempotent setup for Claude Code cloud sessions and CI. No dependency on the laptop.
# Installs/checks: Node >= 22, pnpm (via corepack), Postgres 16 + pgvector, JS deps, Playwright Chromium; starts the dev DB.
set -euo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT"
SUDO=""; [ "$(id -u)" = 0 ] || SUDO="sudo"

log() { echo "==> $*"; }

log "Node"
node -e 'process.exit(+process.versions.node.split(".")[0] >= 22 ? 0 : 1)' \
  || { echo "Node >= 22 required (see package.json engines)" >&2; exit 1; }

log "pnpm"
command -v corepack >/dev/null && corepack enable >/dev/null 2>&1 || true
command -v pnpm >/dev/null || npm install -g "pnpm@$(node -p 'require("./package.json").packageManager.split("@")[1]')"

log "Postgres 16 + pgvector"
if [ ! -x /usr/lib/postgresql/16/bin/pg_ctl ] || [ ! -f /usr/share/postgresql/16/extension/vector.control ]; then
  $SUDO apt-get update -qq
  $SUDO env DEBIAN_FRONTEND=noninteractive apt-get install -y -qq postgresql-16 postgresql-16-pgvector \
    || { # Not in the distro index: use the PGDG repo.
      $SUDO env DEBIAN_FRONTEND=noninteractive apt-get install -y -qq postgresql-common
      $SUDO /usr/share/postgresql-common/pgdg/apt.postgresql.org.sh -y
      $SUDO env DEBIAN_FRONTEND=noninteractive apt-get install -y -qq postgresql-16 postgresql-16-pgvector; }
  # The packaged system cluster is not used; we run our own under .local.
  $SUDO systemctl stop postgresql 2>/dev/null || $SUDO service postgresql stop 2>/dev/null || true
fi

log "JS dependencies"
pnpm install --frozen-lockfile

log "Fixture sites (fixtures/ats is a standalone package with its own lockfile)"
(cd fixtures/ats && pnpm install --frozen-lockfile --ignore-workspace)

log "Playwright Chromium"
# Cloud sessions ship Chromium under /opt/pw-browsers; only download when none is available.
if ! ls /opt/pw-browsers/chromium* >/dev/null 2>&1 && [ -z "${PLAYWRIGHT_BROWSERS_PATH:-}" ]; then
  (cd fixtures/ats && pnpm exec playwright install --with-deps chromium)
fi

log "Dev database"
scripts/dev-db.sh start
log "Done. Run: pnpm verify    (DB url: $(scripts/dev-db.sh url))"
