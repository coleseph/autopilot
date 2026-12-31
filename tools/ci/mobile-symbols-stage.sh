#!/usr/bin/env bash
# T-936 D7 / T-939: checks the downloaded symbols bundles of one build and unpacks them for the
# upload. Run after `gh attestation verify` has matched each tarball to the build attestation.
# Accepts only symbols-<platform>-<buildId>/ folders for android and ios, each with a tarball whose
# sha256 matches symbols.sha256, holding only plain files and directories under <platform>/, and
# a main Hermes map at <platform>/js/0.map. Exits 0 with both platforms under <out dir>, 1 otherwise,
# and extracts nothing unless every bundle passes.
#   mobile-symbols-stage.sh <download dir> <build id> <out dir>
set -uo pipefail
fail() {
  echo "mobile-symbols-stage: $*" >&2
  exit 1
}
[ $# -eq 3 ] || fail "usage: mobile-symbols-stage.sh <download dir> <build id> <out dir>"
in="$1" id="$2" out="$3"
[[ "$id" =~ ^[0-9a-f]{12}$ ]] || fail "build id must be 12 lowercase hex, got '$id'"
[ ! -e "$out" ] || fail "$out already exists"
platforms=(android ios)

for p in "${platforms[@]}"; do
  dir="$in/symbols-$p-$id"
  tarball="$dir/symbols-$p-$id.tar.gz"
  [ -f "$tarball" ] && [ -f "$dir/symbols.sha256" ] || fail "no $p bundle for build $id"
  want=$(awk 'NF == 2 { print $1 }' "$dir/symbols.sha256")
  [[ "$want" =~ ^[0-9a-f]{64}$ ]] || fail "$p: symbols.sha256 is not one sha256 line"
  got=$(sha256sum "$tarball" | awk '{ print $1 }')
  [ "$got" = "$want" ] || fail "$p: the tarball's hash does not match symbols.sha256"
  # Only regular files and directories: a link could point a put at any file on the runner.
  types=$(tar -tvzf "$tarball" | cut -c1 | sort -u | tr -d '\n') || fail "$p: not a gzip tarball"
  [[ "$types" =~ ^[-d]+$ ]] || fail "$p: holds something other than files and directories ($types)"
  # The list is read once into a variable: `tar | grep -q` under pipefail dies on the closed pipe
  # (status 141) once the list is longer than a pipe buffer and the map comes early.
  list=$(tar -tzf "$tarball") || fail "$p: not a gzip tarball"
  while IFS= read -r entry; do
    [[ "$entry" =~ ^$p(/[A-Za-z0-9._+@-]+)*/?$ ]] || fail "$p: entry outside $p/: $entry"
    [[ "/$entry/" != */../* && "/$entry/" != */./* ]] || fail "$p: dot path: $entry"
  done <<<"$list"
  grep -qxF "$p/js/0.map" <<<"$list" || fail "$p: no main Hermes map ($p/js/0.map)"
done

mkdir -p "$out"
for p in "${platforms[@]}"; do
  tar -xzf "$in/symbols-$p-$id/symbols-$p-$id.tar.gz" -C "$out" --no-same-owner --no-same-permissions ||
    fail "$p: could not extract"
done
echo "mobile-symbols-stage: staged ${platforms[*]} for build $id"
