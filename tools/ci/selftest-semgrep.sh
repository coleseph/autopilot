#!/usr/bin/env bash
# Runs Semgrep's rule tests for .semgrep/ (ruleid/ok annotations) plus allowed-path checks.
# semgrep --test skips dot-directories, so the rules and tests are copied to a temp dir first.
set -euo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")/../.."
tmp="$(mktemp -d)"
trap '[ -n "${KEEP:-}" ] || rm -rf "$tmp"' EXIT
cp .semgrep/*.yml .semgrep/*.ts "$tmp/"
mkdir "$tmp/fixtures" && cp -R tools/ci/fixtures/semgrep/allowed tools/ci/fixtures/semgrep/violations "$tmp/fixtures/"
semgrep --test --metrics=off --disable-version-check "$tmp"

# Allowed-path cases: the same violation inside the allowed package must NOT be reported.
# Fixtures are copied outside the repo (so .semgrepignore does not hide them) and scanned from inside each tree so rule `paths:` globs see packages/... as the root.
rules="$PWD/.semgrep"
out="$(cd "$tmp/fixtures/allowed" && semgrep scan --metrics=off --disable-version-check --config "$rules" --json --quiet --no-git-ignore . | python3 -c 'import json,sys; print(len(json.load(sys.stdin)["results"]))')"
if [ "$out" != "0" ]; then
  echo "allowed-path fixtures produced $out findings (expected 0)" >&2
  exit 1
fi
# Seeded violations must each be reported with the expected rule (path scoping end to end).
(cd "$tmp/fixtures/violations" && semgrep scan --metrics=off --disable-version-check --config "$rules" --json --quiet --no-git-ignore . > "$tmp/violations.json") || true
python3 - "$tmp/violations.json" <<'PY'
import json, sys
want = {
    "apps/api/model-sdk.ts": "autopilot.model-sdk-outside-gateway",
    "apps/api/state-write.ts": "autopilot.applications-state-write",
    "apps/workers/ats-submit.ts": "autopilot.ats-submit-fetch",
    "packages/crypto/random.ts": "autopilot.insecure-random-in-security-paths",
    "packages/core/raw.ts": "autopilot.sql-raw-outside-db",
    "apps/api/exec.ts": "autopilot.child-process-exec",
    "apps/workers/stripe-sdk.ts": "autopilot.stripe-sdk-boundary",
    "apps/workers/stt-sdk.ts": "autopilot.stt-sdk-boundary",
    "apps/extension/submit.ts": "autopilot.extension-no-submit",
    "apps/runner/token.ts": "autopilot.challenge-token",
    "packages/ats-core/src/step/presses-next.ts": "autopilot.step-fill-no-navigation",
}
# Two rules on one file (T-957): a panel script that presses, and one that asks for the press.
panel = "apps/extension/src/panel/press.ts"
also = {(panel, "autopilot.extension-one-clicker"), (panel, "autopilot.extension-send-click-message")}
got = {(r["path"].lstrip("./"), "autopilot." + r["check_id"].rsplit(".", 1)[-1]) for r in json.load(open(sys.argv[1]))["results"]}
missing = [f"{p}: {c}" for p, c in [*want.items(), *sorted(also)] if (p, c) not in got]
if missing:
    sys.exit("seeded violations not detected:\n  " + "\n  ".join(missing))
PY
echo "semgrep selftest ok"
