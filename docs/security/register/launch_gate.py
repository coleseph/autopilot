"""Launch security and compliance gate register (T-510, docs/design/T-510.md).

The source of truth for whether Autopilot may open public sign-up. `tools/launch_gate.py` checks
every row against the repository and renders docs/security/launch-gate.md and launch-gate.json.
Edit this file, never the generated ones. Dates are ISO strings ("2027-01-31"). Reports, pen-test
details and signatures live outside git (the private Storage/Compliance bucket and the project
thread); this file holds only metadata.

AS_OF is the date time-based rules are evaluated against in the generated files. Bump it whenever
you record evidence, so the committed report is reproducible; the deploy step re-evaluates at the
real date (`launch_gate.py --decide`).
"""

AS_OF = "2026-12-19"

# Restore drill targets (G7). Chosen on the O3 decision card under cole's standing rule.
RTO_MINUTES = 240
RPO_MINUTES = 15

# --------------------------------------------------------------------------------------------
# G1: evidence per ASVS 5.0 L1/L2 requirement mapped in asvs_map.py. A requirement with no entry
# here is pending. Kinds (design 3.1):
#   {"kind": "test",     "path": "...", "name": "<it(...) title>"}
#   {"kind": "policy",   "path": "infra/test/....test.ts", "name": "<it(...) title>"}
#   {"kind": "ci",       "job": "<job key in .github/workflows/*.yml>"}
#   {"kind": "doc",      "path": "...", "heading": "<markdown heading text>"}
#   {"kind": "provider", "provider": "<PROVIDERS name>"}
#   {"kind": "manual",   "verifier": "...", "on": "YYYY-MM-DD", "method": "...", "result": "pass"}
#   {"kind": "exception","id": "<EXCEPTIONS id>"}
EVIDENCE = {
    "V11.1.1": [
        {"kind": "doc", "path": "docs/security/crypto.md", "heading": "3. Lifecycle"},
        {"kind": "doc", "path": "docs/security/crypto.md", "heading": "1. Key hierarchy"},
    ],
    "V11.1.2": [
        {"kind": "doc", "path": "docs/security/crypto.md", "heading": "5. Cryptographic inventory"},
    ],
    "V11.2.1": [
        {"kind": "doc", "path": "docs/security/crypto.md", "heading": "2. Formats and algorithms"},
        {"kind": "test", "path": "packages/crypto/src/crypto.test.ts", "name": "passes key id, AES_256 and the encryption context on every call"},
    ],
    "V11.2.2": [
        {"kind": "test", "path": "packages/crypto/src/crypto.test.ts", "name": "round-trips the header and rejects foreign bytes"},
        {"kind": "doc", "path": "docs/security/crypto.md", "heading": "2. Formats and algorithms"},
    ],
    "V11.2.3": [
        {"kind": "doc", "path": "docs/security/crypto.md", "heading": "2. Formats and algorithms"},
    ],
    "V11.3.1": [
        {"kind": "doc", "path": "docs/security/crypto.md", "heading": "2. Formats and algorithms"},
        {"kind": "test", "path": "packages/crypto/src/crypto.test.ts", "name": "detects tampering anywhere in the ciphertext"},
    ],
    "V11.3.2": [
        {"kind": "doc", "path": "docs/security/crypto.md", "heading": "2. Formats and algorithms"},
        {"kind": "test", "path": "packages/crypto/src/crypto.test.ts", "name": "detects tampering anywhere in the ciphertext"},
    ],
    "V11.3.3": [
        {"kind": "test", "path": "packages/crypto/src/crypto.test.ts", "name": "detects tampering anywhere in the ciphertext"},
        {"kind": "test", "path": "packages/crypto/src/crypto.test.ts", "name": "refuses fields of another user and other users"},
    ],
    "V11.4.1": [
        {"kind": "test", "path": "packages/crypto/src/crypto.test.ts", "name": "is deterministic, key-bound and label-bound"},
        {"kind": "doc", "path": "docs/security/crypto.md", "heading": "2. Formats and algorithms"},
    ],
    "V11.4.3": [
        {"kind": "doc", "path": "docs/security/crypto.md", "heading": "2. Formats and algorithms"},
    ],
    "V11.4.4": [
        {"kind": "doc", "path": "docs/security/crypto.md", "heading": "2. Formats and algorithms"},
    ],
    "V11.5.1": [
        {"kind": "test", "path": "packages/crypto/src/crypto.test.ts", "name": "uses a fresh IV every time"},
        {"kind": "ci", "job": "semgrep"},
    ],
    "V11.6.1": [
        {"kind": "doc", "path": "docs/security/crypto.md", "heading": "5. Cryptographic inventory"},
    ],
    "V14.2.4": [
        {"kind": "doc", "path": "docs/security/crypto.md", "heading": "3. Lifecycle"},
        {"kind": "test", "path": "packages/crypto/src/crypto.test.ts", "name": "crypto-shred makes the key and every ciphertext unreadable"},
    ],
    "V12.1.1": [
        {"kind": "policy", "path": "infra/test/policy.test.ts", "name": "every HTTPS listener negotiates only TLS 1.2 and 1.3 with the modern cipher policy"},
    ],
    "V12.1.2": [
        {"kind": "policy", "path": "infra/test/policy.test.ts", "name": "every HTTPS listener negotiates only TLS 1.2 and 1.3 with the modern cipher policy"},
    ],
    "V12.2.1": [
        {"kind": "policy", "path": "infra/test/policy.test.ts", "name": "has no plain-HTTP listener and a WAF on the load balancer"},
    ],
    "V12.3.1": [
        {"kind": "policy", "path": "infra/test/policy.test.ts", "name": "Postgres 16 is private, encrypted, TLS-only, backed up and protected"},
        {"kind": "policy", "path": "infra/test/policy.test.ts", "name": "every bucket blocks public access, is versioned, encrypted and TLS-only"},
    ],
    "V12.3.3": [
        {"kind": "policy", "path": "infra/test/policy.test.ts", "name": "Postgres 16 is private, encrypted, TLS-only, backed up and protected"},
    ],
    "V4.2.1": [
        {"kind": "policy", "path": "infra/test/policy.test.ts", "name": "the load balancer rejects ambiguous requests and invalid headers (ASVS V4.2.1)"},
    ],
    "V2.2.1": [
        {"kind": "test", "path": "apps/api/test/behaviour.test.ts", "name": "unknown request key returns 400 without echoing input"},
        {"kind": "test", "path": "apps/api/test/defineRoute.test.ts", "name": "rejects non-strict body schema"},
    ],
    "V2.2.2": [
        {"kind": "test", "path": "apps/api/test/behaviour.test.ts", "name": "unknown request key returns 400 without echoing input"},
        {"kind": "test", "path": "apps/api/test/behaviour.test.ts", "name": "malformed path id returns 400 before ownership runs"},
    ],
    "V3.2.1": [
        {"kind": "test", "path": "apps/api/test/behaviour.test.ts", "name": "every response has the security headers, errors included"},
    ],
    "V3.4.1": [
        {"kind": "test", "path": "apps/api/test/behaviour.test.ts", "name": "HSTS only in prod"},
    ],
    "V3.4.2": [
        {"kind": "test", "path": "apps/api/test/behaviour.test.ts", "name": "only allowlisted origins; credentials for web origin only"},
    ],
    "V3.4.4": [
        {"kind": "test", "path": "apps/api/test/behaviour.test.ts", "name": "every response has the security headers, errors included"},
    ],
    "V3.4.5": [
        {"kind": "test", "path": "apps/api/test/behaviour.test.ts", "name": "every response has the security headers, errors included"},
    ],
    "V4.1.3": [
        {"kind": "test", "path": "apps/api/test/behaviour.test.ts", "name": "with 1 hop, a spoofed first X-Forwarded-For hop is ignored"},
    ],
    "V8.2.1": [
        {"kind": "test", "path": "apps/api/test/defineRoute.test.ts", "name": "rejects a route with no auth declaration"},
        {"kind": "test", "path": "apps/api/test/authz-matrix.test.ts", "name": "every route x {owner, other, anonymous, extension} (real route table)"},
    ],
    "V8.2.2": [
        {"kind": "test", "path": "apps/api/test/authz-matrix.test.ts", "name": "every route x {owner, other, anonymous, extension} (real route table)"},
        {"kind": "test", "path": "apps/api/test/defineRoute.test.ts", "name": "rejects owner route without ownership fn"},
    ],
    "V13.4.4": [
        {"kind": "test", "path": "apps/api/test/behaviour.test.ts", "name": "TRACE returns 405"},
    ],
    "V13.4.5": [
        {"kind": "test", "path": "apps/api/test/meta.test.ts", "name": "is served outside prod and is a 404 in prod"},
    ],
    "V16.5.1": [
        {"kind": "test", "path": "apps/api/test/behaviour.test.ts", "name": "thrown Error returns 500 with generic message and traceId, no stack"},
    ],
    "V16.5.3": [
        {"kind": "test", "path": "apps/api/test/behaviour.test.ts", "name": "ownership function that throws returns 500 and never reaches the handler"},
    ],
    "V7.3.1": [
        {"kind": "test", "path": "apps/api/test/auth/sessions.test.ts", "name": "rejects an idle session after 12 h even though the provider still accepts it"},
    ],
    "V7.3.2": [
        {"kind": "test", "path": "apps/api/test/auth/sessions.test.ts", "name": "rejects a session after 30 days absolute, however active"},
    ],
    "V7.4.1": [
        {"kind": "test", "path": "apps/api/test/auth/sessions.test.ts", "name": "sign-out revokes at the provider, not just the cookie"},
        {"kind": "test", "path": "apps/api/test/auth/sessions.test.ts", "name": "revoking a session ends it at the provider and clears the cookies"},
    ],
    "V9.1.1": [
        {"kind": "test", "path": "apps/api/test/auth/extension.test.ts", "name": "rejects wrong audience, alg none, HS256, unknown kid, wrong key and tampering"},
    ],
    "V9.1.2": [
        {"kind": "test", "path": "apps/api/test/auth/extension.test.ts", "name": "rejects wrong audience, alg none, HS256, unknown kid, wrong key and tampering"},
    ],
    "V9.1.3": [
        {"kind": "test", "path": "apps/api/test/auth/extension.test.ts", "name": "rejects wrong audience, alg none, HS256, unknown kid, wrong key and tampering"},
    ],
    "V10.3.1": [
        {"kind": "test", "path": "apps/api/test/auth/extension.test.ts", "name": "rejects wrong audience, alg none, HS256, unknown kid, wrong key and tampering"},
    ],
    "V10.3.4": [
        {"kind": "test", "path": "apps/api/test/auth/step-up.test.ts", "name": "a plain sign-in does not pass a stepUp route: 403 step_up_required"},
        {"kind": "test", "path": "apps/api/test/auth/step-up.test.ts", "name": "magic-link re-auth plus a correct TOTP code passes; a wrong code does not"},
    ],
    "V13.2.1": [
        {"kind": "policy", "path": "infra/test/policy.test.ts", "name": "identity policies list exact actions"},
        {"kind": "policy", "path": "infra/test/policy.test.ts", "name": "Postgres only accepts connections from the app security groups"},
    ],
      # V3.7.1 (supported client technologies) and V1.1.1 (single decode) have no test yet. Owners: T-110
    # for V3.7.1 (a browserslist/engines check in apps/web), T-108 for V1.1.1 (a double-encoding case in
    # apps/api/test/behaviour.test.ts).
    "V3.5.5": [
        {"kind": "test", "path": "apps/extension/src/bundle.test.ts", "name": "no bundle contains %j"},
        {"kind": "test", "path": "apps/extension/src/manifest.test.ts", "name": "has no externally_connectable, web_accessible_resources or custom CSP"},
    ],
    "V3.4.3": [
        {"kind": "test", "path": "apps/web/src/lib/lib.test.ts", "name": "production allows scripts and styles only by nonce, with no unsafe-* sources (AC 2)"},
        {"kind": "test", "path": "apps/web/e2e/shell.test.ts", "name": "uses a nonce CSP with no unsafe-inline or unsafe-eval, and the security headers"},
    ],
    "V3.4.6": [
        {"kind": "test", "path": "apps/web/e2e/shell.test.ts", "name": "uses a nonce CSP with no unsafe-inline or unsafe-eval, and the security headers"},
    ],
    "V14.2.3": [
        {"kind": "test", "path": "apps/web/src/lib/lib.test.ts", "name": "allows no third-party origins (no scripts or trackers, T-005 S1)"},
    ],
    "V14.3.1": [
        {"kind": "test", "path": "apps/web/src/lib/lib.test.ts", "name": "logout clears local, session, IndexedDB and Cache storage"},
    ],
    "V14.3.2": [
        {"kind": "test", "path": "apps/web/e2e/shell.test.ts", "name": "T-510: test for ASVS V14.3.2 authenticated pages are served no-store"},
    ],
    "V14.3.3": [
        {"kind": "test", "path": "apps/web/src/lib/lib.test.ts", "name": "no source file outside client-cache.ts and the sign-out button reads or writes browser storage"},
    ],
    "V3.2.2": [
        {"kind": "test", "path": "apps/web/src/lib/asvs-web.test.ts", "name": "T-510: test for ASVS V3.2.2 and V1.2.1 text reaches the page through React, never a raw HTML sink"},
    ],
    "V1.2.1": [
        {"kind": "test", "path": "apps/web/src/lib/asvs-web.test.ts", "name": "T-510: test for ASVS V3.2.2 and V1.2.1 text reaches the page through React, never a raw HTML sink"},
    ],
    "V1.2.2": [
        {"kind": "test", "path": "apps/web/src/lib/asvs-web.test.ts", "name": "T-510: test for ASVS V1.2.2 an untrusted link must be https before the page renders it"},
    ],
    "V1.2.4": [
        {"kind": "ci", "job": "semgrep"},
    ],
    "V1.2.5": [
        {"kind": "ci", "job": "semgrep"},
    ],
    "V1.3.6": [
        {"kind": "test", "path": "packages/sources/src/core/__tests__/ssrf.test.ts", "name": "never opens a connection to a host resolving to a private address"},
        {"kind": "test", "path": "packages/sources/src/core/__tests__/ssrf.test.ts", "name": "refuses a requested host that is not allowed, before any connection"},
    ],
    "V13.2.5": [
        {"kind": "test", "path": "packages/sources/src/core/__tests__/ssrf.test.ts", "name": "refuses a requested host that is not allowed, before any connection"},
    ],
    "V15.3.2": [
        {"kind": "test", "path": "packages/sources/src/core/__tests__/ssrf.test.ts", "name": "follows at most 3 redirects"},
        {"kind": "test", "path": "packages/sources/src/core/__tests__/ssrf.test.ts", "name": "refuses a redirect hop that leaves the allowed hosts, and connects to nothing there"},
    ],
    "V1.5.1": [
        {"kind": "test", "path": "apps/workers/src/resume/sandbox/sandbox.test.ts", "name": "rejects XXE before parsing and never touches the target (S1)"},
    ],
    "V15.2.2": [
        {"kind": "test", "path": "apps/workers/src/resume/sandbox/sandbox.test.ts", "name": "rejects inputs over 4 MiB and empty inputs"},
        {"kind": "test", "path": "apps/workers/src/resume/sandbox/sandbox.test.ts", "name": "kills a run past the wall-clock limit"},
    ],
    "V15.1.1": [
        {"kind": "test", "path": "tools/ci/osv-sla.test.ts", "name": "fails a critical 8 days old"},
        {"kind": "test", "path": "tools/ci/osv-sla.test.ts", "name": "fails a high 31 days old"},
    ],
    "V15.1.2": [
        {"kind": "ci", "job": "deps"},
    ],
    "V15.2.1": [
        {"kind": "test", "path": "tools/ci/osv-sla.test.ts", "name": "fails a critical 8 days old"},
        {"kind": "ci", "job": "deps"},
    ],
    "V14.1.1": [
        {"kind": "doc", "path": "docs/security/data-classification.md", "heading": "1. Classes and handling rules"},
    ],
    "V14.1.2": [
        {"kind": "doc", "path": "docs/security/data-classification.md", "heading": "1. Classes and handling rules"},
    ],
    "V2.3.1": [
        {"kind": "test", "path": "packages/core/src/state-machine/transition.test.ts", "name": "%s + %s: allowed exactly when the table lists it"},
    ],
    "V2.3.3": [
        {"kind": "test", "path": "packages/observability/src/audit.int.test.ts", "name": "rolls back with the action"},
    ],
    "V1.3.4": [
        {"kind": "test", "path": "packages/files/src/content.test.ts", "name": "rejects SVG or HTML bytes hidden behind a text extension"},
    ],
    "V5.1.1": [
        {"kind": "doc", "path": "docs/runbooks/file-uploads.md", "heading": "Policy per purpose (ASVS V5.1.1; source: `apps/api/src/files/policy.ts`)"},
    ],
    "V5.2.1": [
        {"kind": "test", "path": "apps/api/test/files.test.ts", "name": "declared type must match extension and be allowed for the purpose"},
    ],
    "V5.2.2": [
        {"kind": "test", "path": "packages/files/src/content.test.ts", "name": "rejects a file whose bytes do not match its extension (AC 2)"},
        {"kind": "test", "path": "apps/workers/src/files/scan.int.test.ts", "name": "discards a file whose content does not match its type, and audits it"},
        {"kind": "test", "path": "packages/files/src/content.test.ts", "name": "rejects SVG or HTML bytes hidden behind a text extension"},
    ],
    "V5.2.3": [
        {"kind": "test", "path": "packages/files/src/content.test.ts", "name": "DOCX: a valid one passes; zip bomb, too many entries, macros and a missing body fail"},
    ],
    "V5.3.1": [
        {"kind": "test", "path": "apps/api/test/files.test.ts", "name": "a clean row is reported as is, and download works once the worker marked it clean"},
        {"kind": "test", "path": "apps/api/test/files.test.ts", "name": "downloadUrl refuses server-encrypted objects (served through getServerObject)"},
    ],
    "V5.3.2": [
        {"kind": "test", "path": "apps/api/test/files.test.ts", "name": "object keys never contain the user-supplied file name"},
    ],
    "V5.4.1": [
        {"kind": "test", "path": "apps/api/test/files-disposition.test.ts", "name": "T-510: test for ASVS V5.4.1 a user-submitted name is reduced to a safe base name before it is stored"},
    ],
    "V5.4.2": [
        {"kind": "test", "path": "apps/api/test/files-disposition.test.ts", "name": "T-510: test for ASVS V5.4.2 the name in Content-Disposition is RFC 6266 and 8187 encoded"},
    ],
    "V5.4.3": [
        {"kind": "test", "path": "apps/workers/src/files/scan.int.test.ts", "name": "moves an infected file to review, marks it quarantined, audits it, never promotes it"},
        {"kind": "test", "path": "apps/workers/src/files/scan.int.test.ts", "name": "leaves the file pending and promotes nothing when the scanner is down (AC 3)"},
    ],
    # V16.3.2-4: denials are log-only by design. The `authz-denial-spike` alarm reads the `authz.denied`
    # log line, so a scan cannot flood audit_events; the catalog action of that name is not emitted.
    "V16.3.2": [
        {"kind": "test", "path": "apps/api/test/behaviour.test.ts", "name": "T-510: test for ASVS V16.3.2 an ownership failure is logged as ownership_denied while the 404 stays identical"},
        {"kind": "test", "path": "apps/api/test/behaviour.test.ts", "name": "T-510: test for ASVS V16.3.2 a failed authorization is logged with route, actor and trace id"},
    ],
    "V16.3.3": [
        {"kind": "test", "path": "apps/api/test/behaviour.test.ts", "name": "T-510: test for ASVS V16.3.3 input validation bypass attempts are logged without their content"},
    ],
    "V16.3.4": [
        {"kind": "test", "path": "apps/api/test/behaviour.test.ts", "name": "T-510: test for ASVS V16.3.4 an unexpected error is logged server-side with its trace id"},
    ],
    "V8.4.1": [
        {"kind": "test", "path": "packages/db/src/tx.int.test.ts", "name": "a user-subject scope must name the user, and then sees only that user"},
        {"kind": "test", "path": "packages/db/src/tx.int.test.ts", "name": "fails on a user table added without a policy, and on a permissive policy"},
        {"kind": "test", "path": "packages/db/src/tx.int.test.ts", "name": "the migrated schema has no drift"},
    ],
    "V16.1.1": [
        {"kind": "doc", "path": "packages/observability/README.md", "heading": "Log inventory (ASVS V16.1.1)"},
    ],
    "V16.2.1": [
        {"kind": "test", "path": "packages/observability/src/logger.test.ts", "name": "adds metadata to every line (V16.2.1)"},
    ],
    "V16.2.2": [
        {"kind": "test", "path": "packages/observability/src/logger.test.ts", "name": "adds metadata to every line (V16.2.1)"},
        {"kind": "doc", "path": "packages/observability/README.md", "heading": "Log inventory (ASVS V16.1.1)"},
    ],
    "V16.2.3": [
        {"kind": "doc", "path": "packages/observability/README.md", "heading": "Log inventory (ASVS V16.1.1)"},
    ],
    "V16.2.4": [
        {"kind": "test", "path": "packages/observability/src/audit.int.test.ts", "name": "one trace links the API span, worker step and audit row (AC 1)"},
    ],
    "V16.2.5": [
        {"kind": "test", "path": "packages/observability/src/redact.test.ts", "name": "never emits a real-looking S3 value through any path (AC 2)"},
        {"kind": "test", "path": "packages/observability/src/redact.test.ts", "name": "covers the whole register"},
    ],
    "V16.4.1": [
        {"kind": "test", "path": "packages/observability/src/logger.test.ts", "name": "keeps hostile input inside one JSON line (V16.4.1)"},
    ],
  "V3.3.1": [
        {"kind": "test", "path": "apps/api/test/auth/asvs-cookies.test.ts", "name": "T-510: test for ASVS V3.3.1 every cookie is Secure and V3.3.3 carries the __Host- prefix"},
    ],
    "V3.3.3": [
        {"kind": "test", "path": "apps/api/test/auth/asvs-cookies.test.ts", "name": "T-510: test for ASVS V3.3.1 every cookie is Secure and V3.3.3 carries the __Host- prefix"},
    ],
    "V3.3.2": [
        {"kind": "test", "path": "apps/api/test/auth/asvs-cookies.test.ts", "name": "T-510: test for ASVS V3.3.2 every cookie sets SameSite"},
    ],
    "V3.3.4": [
        {"kind": "test", "path": "apps/api/test/auth/asvs-cookies.test.ts", "name": "T-510: test for ASVS V3.3.4 only the CSRF cookie is readable by scripts"},
    ],
    "V7.2.4": [
        {"kind": "test", "path": "apps/api/test/auth/asvs-cookies.test.ts", "name": "T-510: test for ASVS V7.2.4 a new session token is issued on every authentication"},
    ],
    "V3.5.1": [
        {"kind": "test", "path": "apps/api/test/behaviour.test.ts", "name": "web POST without matching csrf token is 403; extension is exempt"},
        {"kind": "test", "path": "apps/api/test/auth/sessions.test.ts", "name": "a state-changing web route without the matching token is 403; with it, ok"},
    ],
    "V3.5.2": [
        {"kind": "test", "path": "apps/api/test/behaviour.test.ts", "name": "only allowlisted origins; credentials for web origin only"},
    ],
    "V6.3.1": [
        {"kind": "test", "path": "apps/api/test/auth/lockout.test.ts", "name": "locks after the limit, reports once, and unlocks after the duration"},
        {"kind": "test", "path": "apps/api/test/auth/lockout.test.ts", "name": "doubles from 15 minutes and caps at 4 hours"},
    ],
    "V7.4.3": [
        {"kind": "test", "path": "apps/api/test/auth/sessions.test.ts", "name": "revoke-others keeps the current session (needs step-up)"},
    ],
    "V7.5.2": [
        {"kind": "test", "path": "apps/api/test/auth/sessions.test.ts", "name": "lists only the caller's sessions and marks the current one"},
        {"kind": "test", "path": "apps/api/test/auth/sessions.test.ts", "name": "revoking a session ends it at the provider and clears the cookies"},
    ],
    "V7.5.1": [
        {"kind": "test", "path": "apps/api/test/auth/step-up.test.ts", "name": "a plain sign-in does not pass a stepUp route: 403 step_up_required"},
    ],
    "V16.3.1": [
        {"kind": "test", "path": "apps/api/test/auth/audit-and-boundary.test.ts", "name": "a sign-in, step-up and sign-out each record one event with a trace id and no secrets"},
    ],
    "V8.3.1": [
        {"kind": "test", "path": "apps/api/test/authz-matrix.test.ts", "name": "every route x {owner, other, anonymous, extension} (real route table)"},
    ],
    "V15.3.3": [
        {"kind": "test", "path": "apps/api/test/behaviour.test.ts", "name": "unknown request key returns 400 without echoing input"},
        {"kind": "test", "path": "apps/api/test/defineRoute.test.ts", "name": "rejects non-strict body schema"},
    ],
    "V15.3.7": [
        {"kind": "test", "path": "apps/api/test/behaviour.test.ts", "name": "duplicate scalar query param returns 400"},
    ],
    "V15.3.1": [
        {"kind": "test", "path": "apps/api/test/behaviour.test.ts", "name": "undeclared response field is stripped"},
    ],
    "V14.2.1": [
        {"kind": "test", "path": "apps/api/test/defineRoute.test.ts", "name": "rejects sensitive field in query or params (snake and camel case)"},
    ],
    "V15.3.4": [
        {"kind": "test", "path": "apps/api/test/behaviour.test.ts", "name": "with 1 hop, a spoofed first X-Forwarded-For hop is ignored"},
    ],
    "V2.4.1": [
        {"kind": "test", "path": "apps/api/test/behaviour.test.ts", "name": "rate limit keys by user, so one user cannot exhaust another"},
    ],
    "V9.2.3": [
        {"kind": "test", "path": "apps/api/test/auth/extension.test.ts", "name": "rejects wrong audience, alg none, HS256, unknown kid, wrong key and tampering"},
    ],
}

# --------------------------------------------------------------------------------------------
# Exceptions (design 3.4). Signed only by cole, risk low or medium, at most 180 days.
# {"id", "scope": "V6.2.1" | "PT-3" | "G9", "reason", "compensatingControl", "risk",
#  "signedBy": "cole", "signedOn", "expiresOn", "trackingItem", "approvalLink"}
EXCEPTIONS = []

# --------------------------------------------------------------------------------------------
# G2: provider assurance reports. Filed in the compliance bucket by cole; metadata only here.
# {"report": "SOC 2 Type II", "periodEnd": "YYYY-MM-DD", "filedOn": "YYYY-MM-DD", "objectKey": "..."}
PROVIDERS = {
    "AWS": None,
    "WorkOS": None,
    "Anthropic": None,
    "Voyage": None,
    "Stripe": None,
    "Sentry": None,
}

# --------------------------------------------------------------------------------------------
# G3: external penetration test (design 5). Titles only; details stay in the compliance bucket.
PENTEST = {"vendor": None, "reportFiledOn": None}
# {"id": "PT-1", "severity": "critical|high|medium|low|info", "title", "status": "open|fixed|accepted",
#  "fixPr": 123, "retestedOn": "YYYY-MM-DD"}
FINDINGS = []

# --------------------------------------------------------------------------------------------
# G6: incident response tabletop (design 7).
TABLETOP_ON = None

# --------------------------------------------------------------------------------------------
# G7: restore drills (design 4). ledgerSource must be "object_lock": the run re-applied
# deletions from the out-of-database Object Lock ledger (#114), not only deletion_requests.
# {"on", "env": "staging", "rtoMinutes", "rpoMinutes", "redeletedSecondRun": 0,
#  "ledgerSource": "object_lock", "runner", "notes"}
DRILLS = []

# --------------------------------------------------------------------------------------------
# G8: threat model and abuse case re-review. Every TM-* and AB-* id needs a row.
# {"TM-WEB-01": {"reviewedOn", "reviewer", "residual": "Low|Medium|High", "owner"?, "dueOn"?}}
THREAT_REVIEW = {
    # Batch 1 (T-510 G8): web, extension, API, database, keys and auth. Drafted by O2; merging the PR
    # after the watchdog's approval is the co-sign.
    "TM-WEB-01": {"reviewedOn": "2026-12-23", "reviewer": "O2 (Opus 5.5), watchdog co-review on the PR", "residual": "Low",
             "notes": "React escapes every render; no raw-HTML sink in web, UI or extension sources (apps/web/src/lib/asvs-encoding.test.ts, a test, not a lint rule as the control text says); nonce CSP with no unsafe-* (lib.test.ts); no Markdown rendering at all."},
    "TM-WEB-02": {"reviewedOn": "2026-12-23", "reviewer": "O2 (Opus 5.5), watchdog co-review on the PR", "residual": "Low",
             "notes": "CSRF token bound to the session plus SameSite=Lax; non-GET for state changes (asvs-auth.test.ts V3.5.3); step-up on the sensitive routes (step-up.test.ts)."},
    "TM-WEB-03": {"reviewedOn": "2026-12-23", "reviewer": "O2 (Opus 5.5), watchdog co-review on the PR", "residual": "Low",
             "notes": "frame-ancestors 'none' in the web CSP (apps/web/src/lib/csp.ts) and on every API response."},
    "TM-WEB-04": {"reviewedOn": "2026-12-23", "reviewer": "O2 (Opus 5.5), watchdog co-review on the PR", "residual": "Low",
             "notes": "Logout clears local, session, IndexedDB and Cache storage, and only client-cache.ts and the sign-out button touch browser storage (lib.test.ts); API responses are no-store."},
    "TM-WEB-05": {"reviewedOn": "2026-12-23", "reviewer": "O2 (Opus 5.5), watchdog co-review on the PR", "residual": "Low",
             "notes": "No third-party scripts, trackers or web fonts in apps/web (no next/font or font CDN); Sentry is not integrated, so the scrubbing clause does not apply yet; CSP allowlist."},
    "TM-EXT-01": {"reviewedOn": "2026-12-23", "reviewer": "O2 (Opus 5.5), watchdog co-review on the PR", "residual": "Medium",
             "notes": "acceptMessage guard (sender id, own content scripts, host allowlist) and Zod-validated messages; no externally_connectable or web_accessible_resources (manifest.test.ts). Residual stays Medium: a compromised ATS page still shares the tab."},
    "TM-EXT-02": {"reviewedOn": "2026-12-23", "reviewer": "O2 (Opus 5.5), watchdog co-review on the PR", "residual": "Medium",
             "notes": "Fills only FillPlan fields; hidden honeypots and duplicates are skipped (ATS e2e tests); S3 needs mapping confidence >= 0.95 with confirmations (ats-core plan/context.ts); answers.s3_fill_read audited per decrypt; plan sent no-store."},
    "TM-EXT-03": {"reviewedOn": "2026-12-23", "reviewer": "O2 (Opus 5.5), watchdog co-review on the PR", "residual": "Low",
             "notes": "15-minute audience-pinned ES256 tokens, refresh rotation with family revoke on reuse, web-only routes refuse extension tokens, device list and revoke, bulk revoke floor (extension.test.ts, revoke-floors.test.ts)."},
    "TM-EXT-04": {"reviewedOn": "2026-12-23", "reviewer": "O2 (Opus 5.5), watchdog co-review on the PR", "residual": "Medium",
             "notes": "MV3 with no remote code; CODEOWNERS on apps/extension; release builds in CI, attests provenance, and uploads only from the protected extension-release environment with a staged publish a person presses (extension release workflow). Store 2FA is cole's step (docs/runbooks/extension-release.md)."},
    "TM-EXT-05": {"reviewedOn": "2026-12-23", "reviewer": "O2 (Opus 5.5), watchdog co-review on the PR", "residual": "Low",
             "notes": "Adapters map fields to intents and keep no values (greenhouse api.test.ts, lever e2e 'DOM carries no values')."},
    "TM-EXT-06": {"reviewedOn": "2026-12-23", "reviewer": "O2 (Opus 5.5), watchdog co-review on the PR", "residual": "Low",
             "notes": "The extension never clicks submit (depcruise extension-never-submits, semgrep extension-no-submit); an observed submit is recorded with actor user and is undoable (CO-1, PR 152)."},
    "TM-API-01": {"reviewedOn": "2026-12-23", "reviewer": "O2 (Opus 5.5), watchdog co-review on the PR", "residual": "Low",
             "notes": "Route-declared ownership with default deny, generated authorization matrix (authz-matrix CI job), RLS as the second wall (rls-drift CI job)."},
    "TM-API-02": {"reviewedOn": "2026-12-23", "reviewer": "O2 (Opus 5.5), watchdog co-review on the PR", "residual": "Low",
             "notes": "Strict Zod request schemas refuse unknown keys (behaviour.test.ts 'unknown request key returns 400'); server-owned fields are not in any input schema; applications.state changes only through the state machine."},
    "TM-API-03": {"reviewedOn": "2026-12-23", "reviewer": "O2 (Opus 5.5), watchdog co-review on the PR", "residual": "Medium",
             "notes": "WAF on the load balancer, 64 KiB body limit, shared per-user and per-IP limits that fail closed (kv.test.ts, kv-valkey.int.test.ts), budget alarms. Residual stays Medium until the T-726 capacity numbers are measured on staging."},
    "TM-API-04": {"reviewedOn": "2026-12-23", "reviewer": "O2 (Opus 5.5), watchdog co-review on the PR", "residual": "Low",
             "notes": "Typed error model; a thrown error returns a generic 500 with the trace id and no stack (behaviour.test.ts); production logs omit stacks."},
    "TM-API-05": {"reviewedOn": "2026-12-23", "reviewer": "O2 (Opus 5.5), watchdog co-review on the PR", "residual": "Low",
             "notes": "Stripe signatures verified with rotation and fail-closed on no secret (packages/billing webhook.test.ts); Pub/Sub push JWT checked for issuer, audience, service account, expiry and subscription (inbox gmail.test.ts). No auth-provider webhook is consumed, so that clause does not apply."},
    "TM-API-06": {"reviewedOn": "2026-12-23", "reviewer": "O2 (Opus 5.5), watchdog co-review on the PR", "residual": "Low",
             "notes": "S2/S3 field names are refused in paths and queries at registration (defineRoute.test.ts) and by semgrep; Referrer-Policy strict-origin-when-cross-origin on every response."},
    "TM-DB-01": {"reviewedOn": "2026-12-23", "reviewer": "O2 (Opus 5.5), watchdog co-review on the PR", "residual": "Low",
             "notes": "RLS forced on every user-owned table with the drift test in CI (rls-drift job); app role has no BYPASSRLS; cross-user integration tests across the db package."},
    "TM-DB-02": {"reviewedOn": "2026-12-23", "reviewer": "O2 (Opus 5.5), watchdog co-review on the PR", "residual": "Low",
             "notes": "Triggers refuse direct applications.state writes (only via the state-machine transition marker) and UPDATE/DELETE on application_events and audit_events."},
    "TM-DB-03": {"reviewedOn": "2026-12-23", "reviewer": "O2 (Opus 5.5), watchdog co-review on the PR", "residual": "Low",
             "notes": "S3 fields are AES-GCM ciphertext under per-user DEKs; RDS storage encrypted; deletion destroys the wrapped DEK."},
    "TM-DB-04": {"reviewedOn": "2026-12-23", "reviewer": "O2 (Opus 5.5), watchdog co-review on the PR", "residual": "Medium",
             "notes": "withUserTx for user data; system scopes are enumerated, need a reason and are audited (tx.int.test.ts); lint and semgrep forbid raw pools and sql.raw outside packages/db. Residual stays Medium: the number of definer gates keeps growing, each a reviewed widening."},
    "TM-DB-05": {"reviewedOn": "2026-12-23", "reviewer": "O2 (Opus 5.5), watchdog co-review on the PR", "residual": "Low",
             "notes": "Drizzle parameterised queries; semgrep sql-raw-outside-db with seeded fixtures in CI."},
    "TM-DB-06": {"reviewedOn": "2026-12-23", "reviewer": "O2 (Opus 5.5), watchdog co-review on the PR", "residual": "Low",
             "notes": "Workflow input schemas refuse anything beyond ids and enums (engine.int.test.ts) and a full run leaves no S2/S3 values in DBOS tables (workflows.int.test.ts)."},
    "TM-KEY-01": {"reviewedOn": "2026-12-23", "reviewer": "O2 (Opus 5.5), watchdog co-review on the PR", "residual": "Low",
             "notes": "Row id and column name bound as AES-GCM associated data; swapped ciphertext fails (packages/crypto crypto.test.ts 'refuses fields of another user')."},
    "TM-KEY-02": {"reviewedOn": "2026-12-23", "reviewer": "O2 (Opus 5.5), watchdog co-review on the PR", "residual": "Medium",
             "notes": "Per-role KMS statements with the user_id encryption context; only privacy workers unwrap DEKs (G11 pass); CloudTrail metric filters page on unexpected unwraps and denied Decrypts (policy.test.ts T-510 7a). Residual stays Medium: the API and general workers still hold several narrower keys (credentials, notify, import)."},
    "TM-KEY-03": {"reviewedOn": "2026-12-23", "reviewer": "O2 (Opus 5.5), watchdog co-review on the PR", "residual": "Low",
             "notes": "Crypto-shred on deletion; backups hold ciphertext only; the deletion ledger re-applies deletions after a restore (G7 drill still to run)."},
    "TM-AUT-01": {"reviewedOn": "2026-12-23", "reviewer": "O2 (Opus 5.5), watchdog co-review on the PR", "residual": "Medium",
             "notes": "Passkeys first, no passwords or SMS, environment MFA, per-flow lockout, step-up for sensitive actions (T-103 tests). GAP: the control text names a new-device notice, and no such notification exists in the code; residual stays Medium until it is built or the claim is dropped."},
    "TM-AUT-02": {"reviewedOn": "2026-12-23", "reviewer": "O2 (Opus 5.5), watchdog co-review on the PR", "residual": "Low",
             "notes": "Link only on provider-verified email with an explicit confirmation behind step-up; a pending link blocks every non-auth route (linking.test.ts); the provider user id, never the email, is the identity key."},
    "TM-AUT-03": {"reviewedOn": "2026-12-23", "reviewer": "O2 (Opus 5.5), watchdog co-review on the PR", "residual": "Low",
             "notes": "Step-up for enabling Auto and approving agent sends, each audited with trace and session (audit-and-boundary.test.ts, agents actions.int.test.ts)."},
    # Batch 2 (T-510 G8): workers, discovery, LLM, tailoring, runner, inbox, files and billing.
    "TM-WRK-01": {"reviewedOn": "2026-12-23", "reviewer": "O2 (Opus 5.5), watchdog co-review on the PR", "residual": "Low",
             "notes": "Outbox written in the business transaction with idempotency keys; dispatcher fenced on lease_id so a stale claim never settles; a handler that outlives its lease is extended, not re-leased, and delivered once (dispatcher-concurrency.int.test.ts)."},
    "TM-WRK-02": {"reviewedOn": "2026-12-23", "reviewer": "O2 (Opus 5.5), watchdog co-review on the PR", "residual": "Low",
             "notes": "Workflow and outbox payloads are Zod-validated and limited to ids and enums (engine.int.test.ts); the outbox is written only inside our transactions and LISTEN/NOTIFY carries an empty payload; there is no external queue to forge."},
    "TM-WRK-03": {"reviewedOn": "2026-12-23", "reviewer": "O2 (Opus 5.5), watchdog co-review on the PR", "residual": "Low",
             "notes": "Per-step timeouts, retries that end in dead rows with an admin requeue (outbox-requeue.int.test.ts), per-host concurrency in discovery, and scheduler-stale alarms (T-703); the outbox-lag alarm lands with T-718 (PR 398)."},
    "TM-DSC-01": {"reviewedOn": "2026-12-23", "reviewer": "O2 (Opus 5.5), watchdog co-review on the PR", "residual": "Low",
             "notes": "SSRF-safe fetcher: https only, private, loopback and link-local ranges refused after DNS, every redirect re-validated and capped at 3 (ssrf.test.ts); the runner network firewall allows only the shared domain list. Fargate tasks have no EC2 instance metadata service, and the bastion is IMDSv2-only."},
    "TM-DSC-02": {"reviewedOn": "2026-12-23", "reviewer": "O2 (Opus 5.5), watchdog co-review on the PR", "residual": "Medium",
             "notes": "Postings only from ATS boards and gated aggregators; apply URLs must resolve to a known ATS host (resolver.test.ts); ghost-risk scoring. GAP: the control names a user report button, and none exists; residual stays Medium."},
    "TM-DSC-03": {"reviewedOn": "2026-12-23", "reviewer": "O2 (Opus 5.5), watchdog co-review on the PR", "residual": "Low",
             "notes": "Wire and decoded-size caps stop declared, undeclared and compressed bombs (packages/sources limits.test.ts)."},
    "TM-DSC-04": {"reviewedOn": "2026-12-23", "reviewer": "O2 (Opus 5.5), watchdog co-review on the PR", "residual": "Low",
             "notes": "robots.txt honoured with no regex from remote text, per-host rate and concurrency limits shared across workers, honest User-Agent with a contact page, terms flags per source, no LinkedIn, Indeed or Glassdoor (manifest and source tests). Terms decisions themselves are G9 (cole)."},
    "TM-LLM-01": {"reviewedOn": "2026-12-23", "reviewer": "O2 (Opus 5.5), watchdog co-review on the PR", "residual": "Medium",
             "notes": "Untrusted fields delimited in the rendered prompt (gateway.test.ts), schema-only output, provenance and number validators, no LLM route triggers a side effect, and at least five injection cases per route in the evals. Residual stays Medium: injection resistance is statistical."},
    "TM-LLM-02": {"reviewedOn": "2026-12-23", "reviewer": "O2 (Opus 5.5), watchdog co-review on the PR", "residual": "Low",
             "notes": "never_llm guard: every route refuses every S3 and never_llm column at registration (llm-gateway guard.test.ts)."},
    "TM-LLM-03": {"reviewedOn": "2026-12-23", "reviewer": "O2 (Opus 5.5), watchdog co-review on the PR", "residual": "Low",
             "notes": "Commercial API terms with no training (subprocessor list, G5 pass); Transcribe in our account with the AI-services opt-out checked by the privacy workers (policy.test.ts T-602). The provider reports are G2."},
    "TM-LLM-04": {"reviewedOn": "2026-12-23", "reviewer": "O2 (Opus 5.5), watchdog co-review on the PR", "residual": "Low",
             "notes": "Per-user and per-route budgets fail closed (T-712 atomic DB budgets), max tokens per route, overload breaker (resilience.test.ts)."},
    "TM-LLM-05": {"reviewedOn": "2026-12-23", "reviewer": "O2 (Opus 5.5), watchdog co-review on the PR", "residual": "Low",
             "notes": "Only all-S0 responses are shared across users, keyed by route, prompt and input hash (gateway.test.ts 'response cache (S2, TM-LLM-05)')."},
    "TM-LLM-06": {"reviewedOn": "2026-12-23", "reviewer": "O2 (Opus 5.5), watchdog co-review on the PR", "residual": "Medium",
             "notes": "Exemplars are versioned and promoted through the intent catalog (catalog.int.test.ts); per-user data stays out of global indexes. Residual stays Medium: the k-distinct-users rule is not yet pinned by a test."},
    "TM-TLR-01": {"reviewedOn": "2026-12-23", "reviewer": "O2 (Opus 5.5), watchdog co-review on the PR", "residual": "Low",
             "notes": "Provenance validator rejects a planted fabricated bullet and invented numbers (provenance.test.ts); review in One-tap; golden-set evals."},
    "TM-TLR-02": {"reviewedOn": "2026-12-23", "reviewer": "O2 (Opus 5.5), watchdog co-review on the PR", "residual": "Low",
             "notes": "Risky intents resolve only to stored, user-confirmed answers, else needs-you (needs-you.int.test.ts); Auto is impossible without them (SubmitGate truth table)."},
    "TM-TLR-03": {"reviewedOn": "2026-12-23", "reviewer": "O2 (Opus 5.5), watchdog co-review on the PR", "residual": "Medium",
             "notes": "Signature cache with confidence; >= 0.95 with confirmations for Auto (ats-core plan/context.ts); S3 only from exact intents (ATS e2e eeoc tests); review shows every field. Residual stays Medium: mapping errors on new forms remain possible."},
    "TM-RUN-01": {"reviewedOn": "2026-12-23", "reviewer": "O2 (Opus 5.5), watchdog co-review on the PR", "residual": "Low",
             "notes": "SubmitGate truth table refuses outside ENV=prod (submit-gate.test.ts); staging never runs ENV=prod (staging.test.ts); non-prod egress guard and fixture-only networks (T-728)."},
    "TM-RUN-02": {"reviewedOn": "2026-12-23", "reviewer": "O2 (Opus 5.5), watchdog co-review on the PR", "residual": "Medium",
             "notes": "One locked-down container per attempt: read-only root, non-root, no capabilities, scratch only at /tmp, no token in the definition, prod refused unless egress-isolated (auto-runner.test.ts); SNI allowlist firewall. Residual stays Medium: browser zero-days."},
    "TM-RUN-03": {"reviewedOn": "2026-12-23", "reviewer": "O2 (Opus 5.5), watchdog co-review on the PR", "residual": "Low",
             "notes": "Challenge detectors abort to needs-you; semgrep bans solver and stealth packages; real User-Agent."},
    "TM-RUN-04": {"reviewedOn": "2026-12-23", "reviewer": "O2 (Opus 5.5), watchdog co-review on the PR", "residual": "Low",
             "notes": "S3 answers masked in screenshots (ATS e2e eeoc tests); traces bucket expires after 30 days (policy.test.ts)."},
    "TM-INB-01": {"reviewedOn": "2026-12-23", "reviewer": "O2 (Opus 5.5), watchdog co-review on the PR", "residual": "Medium",
             "notes": "Refresh tokens sealed under a dedicated credentials key: the API can seal, only the workers open, privacy workers only for revoke (policy.test.ts TM-INB-01); revoke on disconnect. Residual stays Medium: a mailbox token is a high-value credential."},
    "TM-INB-02": {"reviewedOn": "2026-12-23", "reviewer": "O2 (Opus 5.5), watchdog co-review on the PR", "residual": "Low",
             "notes": "Classification holds no subject or body text (classifier.eval.test.ts); web views carry none either; Sentry is not integrated, so that clause does not apply yet."},
    "TM-INB-03": {"reviewedOn": "2026-12-23", "reviewer": "O2 (Opus 5.5), watchdog co-review on the PR", "residual": "Medium",
             "notes": "Dry run first, interviews and codes stay put, undo within 30 days (gmail.int.test.ts); precision 1.0 gate on rule decisions (classifier.eval.test.ts). Residual stays Medium: a missed interview email is costly."},
    "TM-INB-04": {"reviewedOn": "2026-12-23", "reviewer": "O2 (Opus 5.5), watchdog co-review on the PR", "residual": "Low",
             "notes": "The classifier has no tools and enum output; email-derived data starts no agent action without the user's approval."},
    "TM-INB-05": {"reviewedOn": "2026-12-23", "reviewer": "O2 (Opus 5.5), watchdog co-review on the PR", "residual": "Low",
             "notes": "Verification codes are never actioned and never reach a model (classifier.eval.test.ts, gmail.test.ts)."},
    "TM-INB-06": {"reviewedOn": "2026-12-23", "reviewer": "O2 (Opus 5.5), watchdog co-review on the PR", "residual": "Low",
             "notes": "Pub/Sub push JWT checked for issuer, audience, service account, expiry and subscription (gmail.test.ts)."},
    "TM-FIL-01": {"reviewedOn": "2026-12-23", "reviewer": "O2 (Opus 5.5), watchdog co-review on the PR", "residual": "Medium",
             "notes": "Magic-byte sniffing and DOCX zip-bomb, entry-count and macro checks (packages/files content.test.ts); clamd scan before use (T-716); parsing in the no-network resume sandbox (resume-sandbox.test.ts). Residual stays Medium: parser exploits."},
    "TM-FIL-02": {"reviewedOn": "2026-12-23", "reviewer": "O2 (Opus 5.5), watchdog co-review on the PR", "residual": "Low",
             "notes": "Private buckets, user-prefixed keys, signed URLs after an ownership check with TTL clamped to 30-300 s, separate files host."},
    "TM-FIL-03": {"reviewedOn": "2026-12-23", "reviewer": "O2 (Opus 5.5), watchdog co-review on the PR", "residual": "Low",
             "notes": "SVG or HTML bytes are refused even behind a text extension (content.test.ts); downloads are attachments with nosniff from the files origin."},
    "TM-BIL-01": {"reviewedOn": "2026-12-23", "reviewer": "O2 (Opus 5.5), watchdog co-review on the PR", "residual": "Low",
             "notes": "Signatures verified; a replayed event is stored and queued once (billing.int.test.ts); entitlements recomputed from Stripe state."},
    "TM-BIL-02": {"reviewedOn": "2026-12-23", "reviewer": "O2 (Opus 5.5), watchdog co-review on the PR", "residual": "Low",
             "notes": "Entitlements and caps enforced server-side; the app role cannot write entitlements or subscriptions (billing.int.test.ts TM-BIL-02)."},
    # Batch 3 (T-510 G8): agents, coach, support console, observability, supply chain, sites and abuse cases.
    "TM-AGT-01": {"reviewedOn": "2026-12-23", "reviewer": "O2 (Opus 5.5), watchdog co-review on the PR", "residual": "Low",
             "notes": "Agents only draft: every effect is a pending agent_action approved one at a time with step-up; the kill switch halts runs in flight and blocks approval and execution; weekly cap per agent type (agents.int.test.ts, actions.int.test.ts). The user sends through mailto or copy."},
    "TM-AGT-02": {"reviewedOn": "2026-12-23", "reviewer": "O2 (Opus 5.5), watchdog co-review on the PR", "residual": "Low",
             "notes": "Contacts are per-user with RLS (contacts.int.test.ts); no bulk export beyond the user's own data export; suppression read through definer functions across users; emails masked until a draft is approved."},
    "TM-COA-01": {"reviewedOn": "2026-12-23", "reviewer": "O2 (Opus 5.5), watchdog co-review on the PR", "residual": "Low",
             "notes": "Practice audio and Transcribe output expire within a day on both buckets (policy.test.ts T-602) and the audio sweeper is live before voice_practice can turn on (CO-14); AI-services opt-out checked by the privacy workers."},
    "TM-COA-02": {"reviewedOn": "2026-12-23", "reviewer": "O2 (Opus 5.5), watchdog co-review on the PR", "residual": "Low",
             "notes": "Prep packs cite https sources only, fetched through the SSRF-safe fetcher (prep.int.test.ts)."},
    "TM-ADM-01": {"reviewedOn": "2026-12-23", "reviewer": "O2 (Opus 5.5), watchdog co-review on the PR", "residual": "Medium",
             "notes": "No standing access; user-granted, time-boxed scoped views, audited into the user's own log (app.int.test.ts); S3 never viewable; staff sign in with hardware keys by AAGUID; break-glass needs a second approver (breakglass-broker.test.ts). Residual stays Medium: insider risk."},
    "TM-OBS-01": {"reviewedOn": "2026-12-23", "reviewer": "O2 (Opus 5.5), watchdog co-review on the PR", "residual": "Low",
             "notes": "Classification-driven redaction in the logger; semgrep s3-field-logged bans logging S3 fields; DBOS tables and model inputs hold no S2/S3 values (workflows.int.test.ts, resume workflow tests). Sentry is not integrated."},
    "TM-OBS-02": {"reviewedOn": "2026-12-23", "reviewer": "O2 (Opus 5.5), watchdog co-review on the PR", "residual": "Medium",
             "notes": "audit_events is append-only with no-truncate triggers (audit.int.test.ts, migration 0002) and the CloudTrail trail writes to an Object Lock bucket. GAP: the control names shipping audit_events to a separate log store with object lock; nothing ships audit_events off the database today, so residual stays Medium."},
    "TM-OBS-03": {"reviewedOn": "2026-12-23", "reviewer": "O2 (Opus 5.5), watchdog co-review on the PR", "residual": "Low",
             "notes": "Structured JSON logger keeps hostile input inside one JSON line (logger.test.ts V16.4.1)."},
    "TM-SUP-01": {"reviewedOn": "2026-12-23", "reviewer": "O2 (Opus 5.5), watchdog co-review on the PR", "residual": "Low",
             "notes": "Deploys use GitHub OIDC with no long-lived keys and the deploy workflow has no secrets context (tools/deploy/workflow.test.ts, policy.test.ts AC1); gitleaks job in CI; no stack creates IAM users or access keys."},
    "TM-SUP-02": {"reviewedOn": "2026-12-23", "reviewer": "O2 (Opus 5.5), watchdog co-review on the PR", "residual": "Medium",
             "notes": "Frozen lockfile, osv-scanner (deps job), actions pinned by SHA (check-pinned-actions.test.ts), SBOM, base images pinned by digest, extension provenance attestation. Branch protection is CO-4 (cole). Residual stays Medium."},
    "TM-SUP-03": {"reviewedOn": "2026-12-23", "reviewer": "O2 (Opus 5.5), watchdog co-review on the PR", "residual": "Low",
             "notes": "Deploy role trusts only this repo and environment (policy.test.ts); deploy fails closed unless the sha is a full ancestor of origin/main with ci-ok green (workflow.test.ts); CODEOWNERS on sensitive paths. Required reviews are CO-4 (cole)."},
    "TM-SIT-01": {"reviewedOn": "2026-12-23", "reviewer": "O2 (Opus 5.5), watchdog co-review on the PR", "residual": "Low",
             "notes": "Fixed themes from structured fields only, hostile text escaped, no script, handlers or javascript: links, CSP forbids scripts, blocked links dropped (site.test.ts). The publisher (T-605b) is not built, so no site is served yet; when it is, the separate registrable domain must be verified then."},
    "TM-SIT-02": {"reviewedOn": "2026-12-23", "reviewer": "O2 (Opus 5.5), watchdog co-review on the PR", "residual": "Low",
             "notes": "Only public facts are selected, and a role with no public fact is omitted (site.test.ts); unpublish is a deletion hook that fails closed (T-701 1e)."},
    "AB-01": {"reviewedOn": "2026-12-23", "reviewer": "O2 (Opus 5.5), watchdog co-review on the PR", "residual": "Low",
             "notes": "Hard ceilings server-side across profiles (25 a day, 100 a week), fit-threshold floor, company cooldown, and concurrency tested (profiles.int.test.ts, queue.test.ts 'stops at the weekly cap'); Auto off by default and killable (auto.kill)."},
    "AB-02": {"reviewedOn": "2026-12-23", "reviewer": "O2 (Opus 5.5), watchdog co-review on the PR", "residual": "Low",
             "notes": "Draft-only agents with per-message approval, weekly caps and the kill switch (agents.int.test.ts); unsubscribe redeemable without a session (notify-unsubscribe.test.ts); global suppression."},
    "AB-03": {"reviewedOn": "2026-12-23", "reviewer": "O2 (Opus 5.5), watchdog co-review on the PR", "residual": "Low",
             "notes": "The feed returns only the caller's matches, paginated and rate limited per user; no public API keys; data export covers only the user's own records; WAF on the load balancer."},
    "AB-04": {"reviewedOn": "2026-12-23", "reviewer": "O2 (Opus 5.5), watchdog co-review on the PR", "residual": "Low",
             "notes": "SSRF-safe fetcher with redirect re-validation; per-host limits shared across all users and workers (host-budget.test.ts); robots.txt respected."},
    "AB-05": {"reviewedOn": "2026-12-23", "reviewer": "O2 (Opus 5.5), watchdog co-review on the PR", "residual": "Low",
             "notes": "Generated claims must cite facts and pass the provenance validator; profile text is delimited data, not instructions; the user attests at review."},
    "AB-06": {"reviewedOn": "2026-12-23", "reviewer": "O2 (Opus 5.5), watchdog co-review on the PR", "residual": "Medium",
             "notes": "Verified email or Google identity; one active subscription per card fingerprint across users (billing.int.test.ts S1). GAP: plus-address and contact-email reuse detection across accounts is named in the control but no code or test was found; residual stays Medium."},
    "AB-07": {"reviewedOn": "2026-12-23", "reviewer": "O2 (Opus 5.5), watchdog co-review on the PR", "residual": "Low",
             "notes": "Legal name and contact come from the account; a resume whose name differs is flagged (text.test.ts 'resume name check (AB-07)'); ToS forbids it."},
    "AB-08": {"reviewedOn": "2026-12-23", "reviewer": "O2 (Opus 5.5), watchdog co-review on the PR", "residual": "Low",
             "notes": "No solver or stealth code exists, semgrep banned-packages bans known ones, detectors abort to needs-you."},
    "AB-09": {"reviewedOn": "2026-12-23", "reviewer": "O2 (Opus 5.5), watchdog co-review on the PR", "residual": "Low",
             "notes": "Host permissions equal the adapter hosts plus our origins, with no LinkedIn, Indeed or Glassdoor host anywhere (manifest.test.ts)."},
    "AB-10": {"reviewedOn": "2026-12-23", "reviewer": "O2 (Opus 5.5), watchdog co-review on the PR", "residual": "Low",
             "notes": "Schema-only outputs with limits, per-user budgets that fail closed, rate limits on LLM-backed routes."},
    "AB-11": {"reviewedOn": "2026-12-23", "reviewer": "O2 (Opus 5.5), watchdog co-review on the PR", "residual": "Low",
             "notes": "Fixed themes, no raw HTML or JS, blocked links dropped and reported (site.test.ts); report-abuse link on every page. Separate domain to verify when the publisher ships (see TM-SIT-01)."},
    "AB-12": {"reviewedOn": "2026-12-23", "reviewer": "O2 (Opus 5.5), watchdog co-review on the PR", "residual": "Low",
             "notes": "Interviews and assessments never archived; ATS sender trust needs DMARC pass from the trusted authserv (classifier.test.ts); no email-triggered actions."},
    "AB-13": {"reviewedOn": "2026-12-23", "reviewer": "O2 (Opus 5.5), watchdog co-review on the PR", "residual": "Low",
             "notes": "Scoped, audited support views; S3 never visible; prod DB only through break-glass, which refuses self-approval and support-staff approval (breakglass-broker.test.ts, admin breakglass.int.test.ts) and stays off until the review job runs (CO-15)."},
    "AB-14": {"reviewedOn": "2026-12-23", "reviewer": "O2 (Opus 5.5), watchdog co-review on the PR", "residual": "Low",
             "notes": "Weekly cap on discovered contacts (contacts.int.test.ts); emails masked until a draft is approved (actions.int.test.ts test 11); no contact export beyond the user's own data."},
    "AB-15": {"reviewedOn": "2026-12-23", "reviewer": "O2 (Opus 5.5), watchdog co-review on the PR", "residual": "Medium",
             "notes": "Passkeys; step-up for export, S3 answers and enabling Auto. Two control clauses differ from the build: the export-ready notice carries no download link at all (stronger than the 10-minute link the control names), and the new-device notification does not exist (same gap as TM-AUT-01). Residual stays Medium until that notice is built."},
    "AB-16": {"reviewedOn": "2026-12-23", "reviewer": "O2 (Opus 5.5), watchdog co-review on the PR", "residual": "Medium",
             "notes": "Per-user answers never change global mappings directly and risky intents are never auto-promoted. The k >= 5 distinct-accounts rule is not pinned by a test (same as TM-LLM-06); residual stays Medium."},
}

# --------------------------------------------------------------------------------------------
# G9: terms review for every discovery source and apply adapter in the code (design 2, ADR-0010).
# {"board:greenhouse": {"decision": "allowed|allowed_with_conditions|not_allowed",
#                       "reviewedOn", "reviewer", "conditions"?, "keptOffBy"?}}
# A not_allowed source may stay in the code only while a flag keeps it off: name it in keptOffBy
# (for example "source_adzuna", default off in packages/sources/src/aggregators/registry.ts).
TERMS = {}

# --------------------------------------------------------------------------------------------
# G12: review follow-ups deferred to launch (watchdog review of #147). Open ones keep the gate red.
# status: open | done | superseded (superseded needs "by": a gate id or carry-over id).
CARRYOVERS = [
    {"id": "CO-1", "sourcePr": 113, "status": "done", "fixPr": 152,
     "summary": "T-408: undo for an extension-observed submit, as TM-EXT-06 claims."},
    {"id": "CO-2", "sourcePr": 139, "status": "done", "fixPr": 150,
     "summary": "T-508: billing sync idempotency key covers only the pending window."},
    {"id": "CO-3", "sourcePr": None, "status": "open", "fixPr": None,
     "summary": "WorkOS tested on a real staging tenant (docs/runbooks/auth-staging.md)."},
    {"id": "CO-4", "sourcePr": None, "status": "open", "fixPr": None,
     "summary": "Branch protection applied per docs/runbooks/branch-protection.md (ci-ok and CodeQL required)."},
    {"id": "CO-5", "sourcePr": None, "status": "open", "fixPr": None,
     "summary": "T-308: 500k-job recall benchmark run on a larger box."},
    {"id": "CO-6", "sourcePr": None, "status": "open", "fixPr": None,
     "summary": "ATS fixture selectors verified read-only against real public pages."},
    {"id": "CO-7", "sourcePr": None, "status": "superseded", "fixPr": None, "by": "G4",
     "summary": "Privacy policy lawyer review (tracked by G4, not duplicated here)."},
    {"id": "CO-8", "sourcePr": None, "status": "open", "fixPr": None,
     "summary": "Global kill switches the incident runbook marks as gaps: minimum extension version, "
                "bulk session and pairing revoke, global Auto off, agents and outreach pause. "
                "Agents pause and the auto.kill switch exist (ops:switch, PR 218); bulk session "
                "and pairing revoke floors exist (ops:revoke, PR 230); SubmitGate reads auto.kill "
                "(PRs 229, 246); left: minimum extension version (PR 223)."},
    {"id": "CO-9", "sourcePr": 161, "status": "done", "fixPr": 181,
     "summary": "Enforce workflowAllowed at registration when the worker entry point is composed: "
                "registering a disallowed workflow name throws, with a test in that PR (ADR-0026)."},
    {"id": "CO-10", "sourcePr": 161, "status": "done", "fixPr": None,
     "summary": "When the ECS services exist, the G11 check also asserts the privacy service uses "
                "PrivacyWorkersTaskRole with WORKER_ROLE=privacy and the general service sets "
                "WORKER_ROLE=general (T-702 part 3b: infra/test/services.test.ts)."},
    {"id": "CO-11", "sourcePr": 161, "status": "done", "fixPr": 161,
     "summary": "Workers-role data-key Decrypt tripwire at threshold 1 (WorkersDekUnwrap alarm)."},
    {"id": "CO-12", "sourcePr": 152, "status": "done", "fixPr": 208,
     "summary": "T-411: after an undo and re-submit the voided first snapshot is kept; void it on undo and record the new one."},
    {"id": "CO-13", "sourcePr": 181, "status": "done", "fixPr": 213,
     "summary": "Deploy composition: scheduled privacy jobs (deletion engine, retention purge) run only "
                "in the privacy worker role, with a boot assertion like handlersForRole for job names."},
    {"id": "CO-14", "sourcePr": 190, "status": "done", "fixPr": 226,
     "summary": "T-602 voice: the audio sweeper (practice.audio_sweep) and its retention policy are live "
                "before the voice_practice flag can evaluate on."},
    {"id": "CO-15", "sourcePr": 192, "status": "open", "fixPr": None,
     "summary": "T-512: prod break-glass stays disabled (no broker deployed, no ConsoleRole attached to the "
                "admin service) until the review job runs. Built: the review function, the reviewedAt mark, the "
                "hourly privacy.breakglass_review job, its IAM, the AWS ports, the page and heartbeat alarms, the "
                "bastion port forward and the SCP document (infra/org). Left: attaching the SCP in the "
                "organization, and the privacy worker task definition and build that wire the review (the same "
                "worker services/task definitions gap as CO-10)."},
]
