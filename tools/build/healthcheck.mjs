/* global fetch, AbortSignal */
// Container health check (T-702 section 5.2): the runtime image has no shell or curl, so ECS runs
//   ["CMD", "/nodejs/bin/node", "/app/healthcheck.mjs", "<url>"]
// Exits 0 when the URL answers 200 within two seconds, else 1. Only loopback URLs are probed.
const url = process.argv[2];
let ok = false;
try {
  const u = new URL(url ?? '');
  if (u.protocol === 'http:' && (u.hostname === '127.0.0.1' || u.hostname === 'localhost')) {
    const res = await fetch(u, { signal: AbortSignal.timeout(2000) });
    ok = res.status === 200;
  }
} catch {
  ok = false;
}
process.exit(ok ? 0 : 1);
