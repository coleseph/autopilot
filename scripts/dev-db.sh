#!/usr/bin/env bash
# Local Postgres 16 + pgvector without Docker. Usage: scripts/dev-db.sh start|stop|status|reset|url
# Data lives in $AUTOPILOT_PGDATA (default .local/pgdata, gitignored). Dev credentials only; never reuse in staging/prod.
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
PGDATA="${AUTOPILOT_PGDATA:-$ROOT/.local/pgdata}"
PGPORT="${AUTOPILOT_PGPORT:-54329}"
PGDB="${AUTOPILOT_PGDB:-autopilot_dev}"
PGBIN="$(ls -d /usr/lib/postgresql/16/bin 2>/dev/null || true)"
[ -n "$PGBIN" ] || { echo "Postgres 16 not installed; run scripts/setup-cloud.sh" >&2; exit 1; }

# Postgres refuses to run as root: drop to an unprivileged user when needed.
RUN=()
if [ "$(id -u)" = 0 ]; then
  id -u autopilot-pg >/dev/null 2>&1 || useradd --system --home-dir "$ROOT/.local" --shell /bin/bash autopilot-pg
  mkdir -p "$PGDATA"; chown -R autopilot-pg "$(dirname "$PGDATA")"
  RUN=(runuser -u autopilot-pg --)
fi

url() { echo "postgres://autopilot@127.0.0.1:$PGPORT/$PGDB"; }
running() { "${RUN[@]}" "$PGBIN/pg_ctl" -D "$PGDATA" status >/dev/null 2>&1; }

start() {
  if [ ! -f "$PGDATA/PG_VERSION" ]; then
    mkdir -p "$PGDATA"; [ ${#RUN[@]} -eq 0 ] || chown autopilot-pg "$PGDATA"
    "${RUN[@]}" "$PGBIN/initdb" -D "$PGDATA" -U autopilot --auth=trust -E UTF8 >/dev/null
  fi
  running || "${RUN[@]}" "$PGBIN/pg_ctl" -D "$PGDATA" -w -l "$PGDATA/server.log" \
    -o "-p $PGPORT -k /tmp -c listen_addresses=127.0.0.1" start >/dev/null
  PSQL=("${RUN[@]}" "$PGBIN/psql" -h 127.0.0.1 -p "$PGPORT" -U autopilot -v ON_ERROR_STOP=1 -q)
  "${PSQL[@]}" -d postgres -tAc "SELECT 1 FROM pg_database WHERE datname='$PGDB'" | grep -q 1 \
    || "${PSQL[@]}" -d postgres -c "CREATE DATABASE $PGDB"
  "${PSQL[@]}" -d "$PGDB" -f "$ROOT/scripts/seed/seed.sql"
  echo "$(url)"
}

case "${1:-}" in
  start) start ;;
  stop) running && "${RUN[@]}" "$PGBIN/pg_ctl" -D "$PGDATA" -m fast stop >/dev/null || true ;;
  status) running && echo "running $(url)" || { echo stopped; exit 1; } ;;
  reset) "$0" stop; rm -rf "$PGDATA"; start ;;
  url) url ;;
  *) echo "usage: $0 start|stop|status|reset|url" >&2; exit 2 ;;
esac
