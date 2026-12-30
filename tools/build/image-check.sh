#!/usr/bin/env bash
# Structure and boot checks for one built image (T-702 section 11, AC 5).
#   tools/build/image-check.sh <image> <api|workers|admin|web|employer|runner>
# Checks: runs as 65532, has no shell, cannot write outside its tmpfs volumes under --read-only,
# and its entry starts under the production hardening flags (read-only root, all capabilities
# dropped, non-root): api, workers and admin refuse an empty environment with exit 78, web answers /healthz, and employer
# (T-965 part 5) answers /healthz, and answers 500 when deployed without its assertion key.
# runner (CO-17): refuses an empty environment with exit 2, and the pinned headless Chromium starts and
# renders a page under the same flags (without its own sandbox: the container is the boundary).
set -euo pipefail
image="${1:?image}"
app="${2:?app}"
harden=(--read-only --user 65532:65532 --cap-drop ALL --security-opt no-new-privileges --tmpfs /tmp)
fail() { echo "image-check ($app): $*" >&2; exit 1; }
node=/nodejs/bin/node
[ "$app" = runner ] && node=/usr/local/bin/node

user="$(docker inspect --format '{{.Config.User}}' "$image")"
[ "$user" = "65532:65532" ] || fail "runs as '$user', want 65532:65532"

for sh in /bin/sh /bin/bash /usr/bin/sh /usr/bin/bash /bin/dash; do
  if docker run --rm --entrypoint "$sh" "$image" -c true >/dev/null 2>&1; then
    fail "the image has a shell ($sh)"
  fi
done

# Other interpreters a dependency could bring back (checked by path, so no shell is needed).
found="$(docker run --rm --entrypoint "$node" "$image" -e "
  const fs = require('node:fs');
  const bins = ['awk', 'mawk', 'gawk', 'python3', 'python', 'perl', 'ruby', 'busybox'];
  const hits = [];
  for (const d of ['/bin', '/usr/bin', '/usr/local/bin', '/sbin', '/usr/sbin'])
    for (const b of bins) if (fs.existsSync(d + '/' + b)) hits.push(d + '/' + b);
  console.log(hits.join(' '));")"
[ -z "$found" ] || fail "the image has an interpreter ($found)"

if docker run --rm "${harden[@]}" --entrypoint "$node" "$image" \
  -e "require('node:fs').writeFileSync('/app/probe','x')" >/dev/null 2>&1; then
  fail "wrote to /app on a read-only root"
fi
docker run --rm "${harden[@]}" --entrypoint "$node" "$image" \
  -e "require('node:fs').writeFileSync('/tmp/probe','x')" || fail "cannot write to the /tmp volume"

case "$app" in
  api | workers | admin)
    set +e
    docker run --rm "${harden[@]}" "$image" >/dev/null 2>&1
    code=$?
    set -e
    [ "$code" -eq 78 ] || fail "empty environment exited $code, want 78"
    if [ "$app" = api ]; then
      # T-965 D6: the employer API process ships in this image and refuses an empty environment too.
      set +e
      docker run --rm "${harden[@]}" "$image" /app/employer.js >/dev/null 2>&1
      code=$?
      set -e
      [ "$code" -eq 78 ] || fail "employer.js with an empty environment exited $code, want 78"
    fi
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
  employer)
    cid="$(docker run -d "${harden[@]}" --tmpfs /app/apps/employer/.next/cache -p 127.0.0.1::3100 \
      -e EMPLOYER_API_INTERNAL_ORIGIN=http://127.0.0.1:1 "$image")"
    trap 'docker rm -f "$cid" >/dev/null 2>&1 || true' EXIT
    port="$(docker port "$cid" 3100/tcp | head -1 | sed 's/.*://')"
    ok=0
    for _ in $(seq 1 40); do
      if [ "$(curl -s -o /dev/null -w '%{http_code}' "http://127.0.0.1:${port}/healthz" || true)" = 200 ]; then ok=1; break; fi
      sleep 1
    done
    [ "$ok" -eq 1 ] || { docker logs "$cid" >&2; fail "/healthz did not answer 200"; }
    # Deployed without its assertion key, the boot check fails and Next answers every request 500
    # (it keeps the process up), so the container health check fails and the deploy rolls back.
    bad="$(docker run -d "${harden[@]}" --tmpfs /app/apps/employer/.next/cache -p 127.0.0.1::3100 \
      -e EMPLOYER_DEPLOYED=1 "$image")"
    trap 'docker rm -f "$cid" "$bad" >/dev/null 2>&1 || true' EXIT
    bport="$(docker port "$bad" 3100/tcp | head -1 | sed 's/.*://')"
    got=000
    for _ in $(seq 1 40); do
      got="$(curl -s -o /dev/null -w '%{http_code}' "http://127.0.0.1:${bport}/healthz" || true)"
      [ "$got" != 000 ] && break
      sleep 1
    done
    [ "$got" = 500 ] || fail "deployed without EMPLOYER_CLIENT_ASSERTION_KEYS, /healthz answered $got, want 500"
    ;;
  runner)
    set +e
    docker run --rm "${harden[@]}" "$image" >/dev/null 2>&1
    code=$?
    set -e
    [ "$code" -eq 2 ] || fail "empty environment exited $code, want 2"
    out="$(docker run --rm "${harden[@]}" --network none --workdir /app --entrypoint "$node" "$image" \
      --input-type=module -e "
        import { chromium } from 'playwright';
        const b = await chromium.launch({ headless: true, chromiumSandbox: false });
        const p = await b.newPage();
        await p.setContent('<p id=x>rendered</p>');
        console.log(await p.evaluate(() => document.getElementById('x').textContent));
        await b.close();")" || fail "headless Chromium did not start under the hardening flags"
    [ "$out" = rendered ] || fail "headless Chromium rendered '$out'"
    # The setuid/setgid strip, checked on the built image rather than the Dockerfile text.
    suid="$(docker run --rm --network none --entrypoint "$node" "$image" -e "
      const fs = require('node:fs');
      const hits = [];
      const walk = (d) => {
        let es;
        try { es = fs.readdirSync(d, { withFileTypes: true }); } catch { return; }
        for (const e of es) {
          const p = d === '/' ? '/' + e.name : d + '/' + e.name;
          if (e.isDirectory()) { if (!['/proc', '/sys', '/dev'].includes(p)) walk(p); }
          else if (e.isFile() && (fs.lstatSync(p).mode & 0o6000) !== 0) hits.push(p);
        }
      };
      walk('/');
      console.log(hits.join(' '));")"
    [ -z "$suid" ] || fail "setuid/setgid files remain ($suid)"
    ;;
  *) fail "unknown app" ;;
esac
echo "image-check ($app): ok"
