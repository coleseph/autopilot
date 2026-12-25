#!/usr/bin/env bash
# T-939 D1/D6: refuses a release unless the given environment is protected. GitHub creates a
# missing environment on first use with no protection, so the sign jobs must not be the first to
# find out. The environment must exist, need at least one reviewer, not let admins bypass, and
# allow deployments only from tags named mobile-v*.
#   REPO=owner/repo mobile-env-check.sh <environment>
set -uo pipefail
env_name="${1:?usage: mobile-env-check.sh <environment>}"
fail() {
  echo "mobile-env-check: $env_name: $*" >&2
  exit 1
}
[ -n "${REPO:-}" ] || fail "REPO is not set"
env_json=$(gh api "repos/$REPO/environments/$env_name") || fail "the environment does not exist or cannot be read"
policies=$(gh api "repos/$REPO/environments/$env_name/deployment-branch-policies?per_page=100") ||
  fail "its deployment policies cannot be read"
printf '%s' "$env_json" | jq -e '
  ([.protection_rules[]? | select(.type == "required_reviewers") | .reviewers[]?] | length) >= 1
' >/dev/null 2>&1 || fail "it has no required reviewer"
printf '%s' "$env_json" | jq -e '.can_admins_bypass == false' >/dev/null 2>&1 ||
  fail "admins can bypass its protection"
printf '%s' "$env_json" | jq -e '.deployment_branch_policy.custom_branch_policies == true' >/dev/null 2>&1 ||
  fail "it does not limit which refs may deploy"
printf '%s' "$policies" | jq -e '
  (.branch_policies | length) >= 1
  and all(.branch_policies[]; .type == "tag" and .name == "mobile-v*")
' >/dev/null 2>&1 || fail "it must allow only tags named mobile-v*"
echo "mobile-env-check: $env_name is protected"
