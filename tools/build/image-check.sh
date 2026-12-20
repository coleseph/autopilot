#!/usr/bin/env bash
# Structure and boot checks for one built image (T-702 section 11, AC 5).
#   tools/build/image-check.sh <image> <api|workers|admin|web>
# Checks: runs as 65532, has no shell, cannot write outside its tmpfs volumes under --read-only,
# and its entry starts under the production hardening flags (read-only root, all capabilities
# dropped, non-root): api and workers refuse an empty environment with exit 78, admin refuses it
# with exit 1, and web answers /healthz.
set -euo pipefail
image="${1:?image}"
app="${2:?app}"
harden=(--read-only --user 65532:65532 --cap-drop ALL --security-opt no-new-privileges --tmpfs /tmp)
fail() { echo "image-check ($app): $*" >&2; exit 1; }

user="$(docker inspect --format '{{.Config.User}}' "$image")"
[ "$user" = "65532:65532" ] || fail "runs as '$user', want 65532:65532"

if docker run --rm --entrypoint /bin/sh "$image" -c true >/dev/null 2>&1; then
  fail "the image has a shell"
fi

if docker run --rm "${harden[@]}" --entrypoint /nodejs/bin/node "$image" \
  -e "require('node:fs').writeFileSync('/app/probe','x')" >/dev/null 2>&1; then
  fail "wrote to /app on a read-only root"
fi
docker run --rm "${harden[@]}" --entrypoint /nodejs/bin/node "$image" \
  -e "require('node:fs').writeFileSync('/tmp/probe','x')" || fail "cannot write to the /tmp volume"

case "$app" in
  api | workers)
    set +e
    docker run --rm "${harden[@]}" "$image" >/dev/null 2>&1
    code=$?
    set -e
    [ "$code" -eq 78 ] || fail "empty environment exited $code, want 78"
    ;;
  admin)
    set +e
    docker run --rm "${harden[@]}" "$image" >/dev/null 2>&1
    code=$?
    set -e
    [ "$code" -eq 1 ] || fail "empty environment exited $code, want 1"
    ;;
  web)
    cid="$(docker run -d "${harden[@]}" --tmpfs /app/apps/web/.next/cache -p 127.0.0.1::3000 \
      -e API_INTERNAL_ORIGIN=http://127.0.0.1:1 "$image")"
    trap 'docker rm -f "$cid" >/dev/null 2>&1 || true' EXIT
    port="$(docker port "$cid" 3000/tcp | head -1 | sed 's/.*://')"
    ok=0
    for _ in $(seq 1 40); do
      if [ "$(curl -s -o /dev/null -w '%{http_code}' "http://127.0.0.1:${port}/healthz" || true)" = 200 ]; then ok=1; break; fi
      sleep 1
    done
    [ "$ok" -eq 1 ] || { docker logs "$cid" >&2; fail "/healthz did not answer 200"; }
    [ "$(curl -s -o /dev/null -w '%{http_code}' "http://127.0.0.1:${port}/readyz")" = 503 ] \
      || fail "/readyz should be 503 while the API is unreachable"
    ;;
  *) fail "unknown app" ;;
esac
echo "image-check ($app): ok"
