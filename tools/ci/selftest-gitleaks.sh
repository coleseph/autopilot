#!/usr/bin/env bash
# Proves gitleaks still catches seeded secrets (T-003 AC 1) and stays quiet on a clean tree.
set -euo pipefail
repo="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
# shellcheck source=/dev/null
. "$repo/tools/ci/fixtures/gitleaks/fake-keys.env"
tmp="$(mktemp -d)"
trap 'rm -rf "$tmp"' EXIT
cd "$tmp"
git init -q .
git config user.email selftest@example.invalid
git config user.name selftest
cp "$repo/.gitleaks.toml" .
# The config allowlists tools/ci/fixtures; seeded files live elsewhere in the temp repo.
echo "export const ok = 1;" > clean.ts
git add . && git commit -q -m clean

run() { gitleaks detect --source . --config .gitleaks.toml --no-banner --redact --report-format json --report-path "$tmp/r.json" "$@"; }

run >/dev/null || { echo "gitleaks failed on a clean tree" >&2; exit 1; }

printf 'aws_access_key_id = %s%s\naws_secret_access_key = %s\n' "$AWS_PREFIX" "$AWS_SUFFIX" "wJalrXUtnFEMI/K7MDENG/bPxRfiCYzR8vQ2sT5u" > aws.txt
git add aws.txt && git commit -q -m aws
if run >/dev/null 2>&1; then echo "gitleaks did NOT flag the fake AWS key" >&2; exit 1; fi
grep -q '"aws-access-token"' "$tmp/r.json" || { echo "expected rule aws-access-token" >&2; exit 1; }

printf 'ANTHROPIC_API_KEY=%s%s\n' "$ANTHROPIC_PREFIX" "$ANTHROPIC_SUFFIX" > model.env
git add model.env && git commit -q -m anthropic
if run --log-opts "-1" >/dev/null 2>&1; then echo "gitleaks did NOT flag the fake Anthropic key" >&2; exit 1; fi
grep -q '"anthropic-api-key"' "$tmp/r.json" || { echo "expected rule anthropic-api-key" >&2; exit 1; }
echo "gitleaks selftest ok"
