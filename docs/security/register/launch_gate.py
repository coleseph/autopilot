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

AS_OF = "2026-12-30"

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
        {"kind": "policy", "path": "infra/test/service-connect-tls.test.ts", "name": "puts the exact tls block on the scanner entry and on no other service"},
        {"kind": "doc", "path": "docs/design/V12.3.3.md", "heading": "What is not proven"},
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
        {"kind": "test", "path": "apps/api/test/authz-matrix.test.ts", "name": "every route x {owner, other, anonymous, extension, mobile, mobile_other} (real route table)"},
    ],
    "V8.2.2": [
        {"kind": "test", "path": "apps/api/test/authz-matrix.test.ts", "name": "every route x {owner, other, anonymous, extension, mobile, mobile_other} (real route table)"},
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
        {"kind": "test", "path": "apps/web/e2e/pages.test.ts", "name": "uses a nonce CSP with no unsafe-inline or unsafe-eval, and the security headers"},
    ],
    "V3.4.6": [
        {"kind": "test", "path": "apps/web/e2e/pages.test.ts", "name": "uses a nonce CSP with no unsafe-inline or unsafe-eval, and the security headers"},
    ],
    "V14.2.3": [
        {"kind": "test", "path": "apps/web/src/lib/lib.test.ts", "name": "allows no third-party origins (no scripts or trackers, T-005 S1)"},
    ],
    "V14.3.1": [
        {"kind": "test", "path": "apps/web/src/lib/lib.test.ts", "name": "logout clears local, session, IndexedDB and Cache storage"},
    ],
    "V14.3.2": [
        {"kind": "test", "path": "apps/web/e2e/pages.test.ts", "name": "T-510: test for ASVS V14.3.2 authenticated pages are served no-store"},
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
        {"kind": "test", "path": "apps/api/test/authz-matrix.test.ts", "name": "every route x {owner, other, anonymous, extension, mobile, mobile_other} (real route table)"},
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
    # T-510 G1 batch 1 (T-103): authentication, sessions, tokens.
    "V3.5.3": [
        {"kind": "test", "path": "apps/api/test/auth/asvs-auth.test.ts", "name": "T-510: test for ASVS V3.5.3 no GET or HEAD route is named for a state change"},
        {"kind": "test", "path": "apps/api/test/auth/sessions.test.ts", "name": "a state-changing web route without the matching token is 403; with it, ok"},
    ],
    "V6.1.1": [
        {"kind": "doc", "path": "docs/design/T-103.md", "heading": "7. Abuse controls (TM-AUT-01)"},
        {"kind": "test", "path": "apps/api/test/auth/lockout.test.ts", "name": "locks after the limit, reports once, and unlocks after the duration"},
    ],
    "V6.1.3": [
        {"kind": "doc", "path": "docs/design/T-103.md", "heading": "3. Identity, providers and the users row"},
        {"kind": "test", "path": "apps/api/test/auth/audit-and-boundary.test.ts", "name": "only src/auth/workos.ts imports the WorkOS SDK"},
    ],
    "V6.3.3": [
        {"kind": "test", "path": "apps/api/test/auth/step-up.test.ts", "name": "maxAge=0 re-auth via magic link without a TOTP verify does not pass a stepUp route"},
        {"kind": "test", "path": "apps/api/test/auth/audit-and-boundary.test.ts", "name": "accepts the policy"},
        {"kind": "provider", "provider": "WorkOS"},
    ],
    "V6.3.4": [
        {"kind": "doc", "path": "docs/design/T-103.md", "heading": "3. Identity, providers and the users row"},
        {"kind": "test", "path": "apps/api/test/auth/audit-and-boundary.test.ts", "name": "only src/auth/workos.ts imports the WorkOS SDK"},
        {"kind": "test", "path": "apps/api/test/auth/extension.test.ts", "name": "a cookie and a bearer together are 401, never one picked"},
    ],
    "V6.4.1": [
        {"kind": "test", "path": "apps/api/test/auth/extension.test.ts", "name": "the code expires after 60 seconds"},
        {"kind": "test", "path": "apps/api/test/auth/extension.test.ts", "name": "the one-time code works once, with the right verifier"},
        {"kind": "provider", "provider": "WorkOS"},
    ],
    "V6.4.2": [
        {"kind": "doc", "path": "docs/design/T-103.md", "heading": "3. Identity, providers and the users row"},
    ],
    "V6.4.3": [
        {"kind": "doc", "path": "docs/design/T-103.md", "heading": "1. Decision on step-up (AC 1)"},
        {"kind": "provider", "provider": "WorkOS"},
    ],
    "V6.5.1": [
        {"kind": "test", "path": "apps/api/test/auth/extension.test.ts", "name": "the one-time code works once, with the right verifier"},
        {"kind": "test", "path": "apps/api/test/auth/extension.test.ts", "name": "replaying a used code revokes the pairing it created and audits code_reuse"},
        {"kind": "provider", "provider": "WorkOS"},
    ],
    "V6.5.2": [
        {"kind": "test", "path": "apps/api/test/auth/extension.test.ts", "name": "stores only a keyed hash, never the token"},
        {"kind": "provider", "provider": "WorkOS"},
    ],
    "V6.5.3": [
        {"kind": "test", "path": "apps/api/test/auth/asvs-auth.test.ts", "name": "T-510: test for ASVS V7.2.3 and V6.5.3"},
        {"kind": "ci", "job": "semgrep"},
        {"kind": "provider", "provider": "WorkOS"},
    ],
    "V6.5.4": [
        {"kind": "test", "path": "apps/api/test/auth/asvs-auth.test.ts", "name": "T-510: test for ASVS V7.2.3 and V6.5.3"},
        {"kind": "provider", "provider": "WorkOS"},
    ],
    "V6.5.5": [
        {"kind": "test", "path": "apps/api/test/auth/extension.test.ts", "name": "the code expires after 60 seconds"},
        {"kind": "test", "path": "apps/api/test/auth/step-up.test.ts", "name": "the grant expires after five minutes"},
        {"kind": "provider", "provider": "WorkOS"},
    ],
    "V6.6.2": [
        {"kind": "test", "path": "apps/api/test/auth/asvs-auth.test.ts", "name": "T-510: test for ASVS V10.5.1 and V6.6.2"},
        {"kind": "test", "path": "apps/api/test/auth/step-up.test.ts", "name": "a challenge is bound to its session and allows five attempts"},
        {"kind": "test", "path": "apps/api/test/auth/extension.test.ts", "name": "a wrong verifier fails and also burns the code"},
    ],
    "V6.6.3": [
        {"kind": "test", "path": "apps/api/test/auth/step-up.test.ts", "name": "a challenge is bound to its session and allows five attempts"},
        {"kind": "test", "path": "apps/api/test/auth/lockout.test.ts", "name": "locks after the limit, reports once, and unlocks after the duration"},
        {"kind": "provider", "provider": "WorkOS"},
    ],
    "V6.8.1": [
        {"kind": "test", "path": "apps/api/test/auth/linking.test.ts", "name": "a pending link blocks every non-auth route with 403 until confirmed"},
        {"kind": "test", "path": "apps/api/test/auth/linking.test.ts", "name": "a linked identity with an unverified email is refused at the callback"},
        {"kind": "test", "path": "apps/api/test/auth/linking.test.ts", "name": "confirming needs step-up"},
    ],
    "V6.8.2": [
        {"kind": "test", "path": "apps/api/test/auth/extension.test.ts", "name": "rejects wrong audience, alg none, HS256, unknown kid, wrong key and tampering"},
        {"kind": "provider", "provider": "WorkOS"},
    ],
    "V6.8.4": [
        {"kind": "test", "path": "apps/api/test/auth/step-up.test.ts", "name": "maxAge=0 re-auth via magic link without a TOTP verify does not pass a stepUp route"},
        {"kind": "test", "path": "apps/api/test/auth/step-up.test.ts", "name": "passkey re-auth passes without TOTP"},
    ],
    "V7.1.1": [
        {"kind": "doc", "path": "docs/design/T-103.md", "heading": "4. Sessions (S2, AC 2)"},
        {"kind": "test", "path": "apps/api/test/auth/sessions.test.ts", "name": "rejects an idle session after 12 h even though the provider still accepts it"},
        {"kind": "test", "path": "apps/api/test/auth/sessions.test.ts", "name": "rejects a session after 30 days absolute, however active"},
    ],
    "V7.1.2": [
        {"kind": "doc", "path": "docs/design/T-103.md", "heading": "14. Session policy (ASVS V7.1)"},
    ],
    "V7.1.3": [
        {"kind": "doc", "path": "docs/design/T-103.md", "heading": "14. Session policy (ASVS V7.1)"},
        {"kind": "test", "path": "apps/api/test/auth/sessions.test.ts", "name": "sign-out revokes at the provider, not just the cookie"},
    ],
    "V7.2.1": [
        {"kind": "test", "path": "apps/api/test/auth/sessions.test.ts", "name": "rejects an idle session after 12 h even though the provider still accepts it"},
        {"kind": "test", "path": "apps/api/test/auth/extension.test.ts", "name": "lists and revokes; a revoked pairing rejects its access token immediately"},
    ],
    "V7.2.2": [
        {"kind": "test", "path": "apps/api/test/auth/asvs-cookies.test.ts", "name": "T-510: test for ASVS V7.2.4 a new session token is issued on every authentication"},
        {"kind": "test", "path": "apps/api/test/auth/extension.test.ts", "name": "rotates; reusing an old token revokes the whole family and audits refresh_reuse"},
    ],
    "V7.2.3": [
        {"kind": "test", "path": "apps/api/test/auth/asvs-auth.test.ts", "name": "T-510: test for ASVS V7.2.3 and V6.5.3"},
        {"kind": "test", "path": "apps/api/test/auth/extension.test.ts", "name": "stores only a keyed hash, never the token"},
    ],
    "V7.4.2": [
        {"kind": "test", "path": "apps/workers/src/privacy/external/hooks.int.test.ts", "name": "revokes the grant, unpublishes the site and deletes the WorkOS user, for that user only"},
        {"kind": "test", "path": "apps/admin/src/app.int.test.ts", "name": "ends a session at once when the member is disabled"},
    ],
    "V2.1.2": [
        {"kind": "doc", "path": "docs/security/cross-field-rules.md", "heading": "How cross-field rules are validated"},
        {"kind": "test", "path": "apps/api/test/asvs-crossfield.test.ts", "name": "T-510: test for ASVS V2.1.2 experience end_before_start and current_with_end"},
        {"kind": "test", "path": "packages/core/src/preferences/preferences.test.ts", "name": "floor may not exceed target"},
        {"kind": "test", "path": "packages/core/src/answers/self-id.test.ts", "name": "validates choices and keeps declining on its own"},
    ],
    "V3.7.2": [
        {"kind": "test", "path": "apps/web/src/lib/auth-flow.test.ts", "name": "T-510: test for ASVS V3.7.2 refuses %s as the sign-in redirect"},
        {"kind": "test", "path": "apps/api/test/auth/asvs-auth.test.ts", "name": "T-510: test for ASVS V3.7.2 the real WorkOS provider builds the one authorize URL"},
        {"kind": "test", "path": "packages/app-client/src/inbox/view.test.ts", "name": "only sends the browser to https accounts.google.com"},
        {"kind": "test", "path": "apps/web/src/lib/privacy-view.test.ts", "name": "follows only https download links"},
        {"kind": "test", "path": "infra/test/services.test.ts", "name": "T-510: test for ASVS V3.7.2 web pins export download links"},
    ],
    "V7.4.4": [
        {"kind": "test", "path": "apps/web/src/lib/asvs-logout.test.ts", "name": "T-510: test for ASVS V7.4.4"},
        {"kind": "test", "path": "apps/web/e2e/auth.test.ts", "name": "sign-out is same-origin POST only, sends the CSRF header and passes the cleared cookies back"},
    ],
    "V7.4.5": [
        {"kind": "test", "path": "packages/db/src/support.int.test.ts", "name": "session revoke needs no grant, audits in the user log and revokes extension tokens (V7.4.5)"},
        {"kind": "test", "path": "apps/api/test/auth/revoke-floors.test.ts", "name": "signs out sessions from before the floor, also after a provider refresh"},
    ],
    "V7.6.1": [
        {"kind": "doc", "path": "docs/design/T-103.md", "heading": "14. Session policy (ASVS V7.1)"},
        {"kind": "test", "path": "apps/api/test/auth/sessions.test.ts", "name": "rejects an idle session after 12 h even though the provider still accepts it"},
        {"kind": "test", "path": "apps/api/test/auth/audit-and-boundary.test.ts", "name": "accepts the policy"},
    ],
    "V7.6.2": [
        {"kind": "test", "path": "apps/api/test/auth/asvs-auth.test.ts", "name": "T-510: test for ASVS V7.6.2"},
    ],
    "V9.2.1": [
        {"kind": "test", "path": "apps/api/test/auth/extension.test.ts", "name": "expires at 15 minutes"},
        {"kind": "test", "path": "apps/api/test/auth/step-up.test.ts", "name": "the grant expires after five minutes"},
    ],
    "V9.2.2": [
        {"kind": "test", "path": "apps/api/test/auth/extension.test.ts", "name": "works on routes that allow the extension and is 403 on web-only routes"},
        {"kind": "test", "path": "apps/api/test/auth/extension.test.ts", "name": "rejects wrong audience, alg none, HS256, unknown kid, wrong key and tampering"},
    ],
    "V9.2.4": [
        {"kind": "test", "path": "apps/api/test/auth/extension.test.ts", "name": "verifyJwt never throws on garbage and pins audience"},
    ],
    "V10.1.1": [
        {"kind": "test", "path": "apps/api/test/auth/asvs-cookies.test.ts", "name": "T-510: test for ASVS V3.3.4 only the CSRF cookie is readable by scripts"},
        {"kind": "test", "path": "apps/extension/src/background/tokens.test.ts", "name": "keeps tokens only in storage.session"},
    ],
    "V10.3.2": [
        {"kind": "test", "path": "apps/api/test/auth/extension.test.ts", "name": "works on routes that allow the extension and is 403 on web-only routes"},
        {"kind": "test", "path": "apps/api/test/auth/extension.test.ts", "name": "lists and revokes; a revoked pairing rejects its access token immediately"},
    ],
    "V10.3.3": [
        {"kind": "doc", "path": "docs/design/T-103.md", "heading": "3. Identity, providers and the users row"},
        {"kind": "test", "path": "apps/api/test/auth/extension.test.ts", "name": "rejects malformed, unknown and foreign-user refresh tokens"},
    ],
    "V10.5.1": [
        {"kind": "test", "path": "apps/api/test/auth/asvs-auth.test.ts", "name": "T-510: test for ASVS V10.5.1 and V6.6.2"},
        {"kind": "provider", "provider": "WorkOS"},
    ],
    "V10.5.2": [
        {"kind": "doc", "path": "docs/design/T-103.md", "heading": "3. Identity, providers and the users row"},
        {"kind": "provider", "provider": "WorkOS"},
    ],
    "V10.5.4": [
        {"kind": "provider", "provider": "WorkOS"},
    ],
    # T-510 G1 batch 2 (T-006, T-108): encoding, API platform, TLS, secrets, images.
    "V1.1.1": [
        {"kind": "test", "path": "apps/api/test/asvs-platform.test.ts", "name": "T-510: test for ASVS V1.1.1"},
    ],
    "V1.1.2": [
        {"kind": "test", "path": "apps/web/src/lib/asvs-encoding.test.ts", "name": "T-510: test for ASVS V1.1.2 and V1.2.3"},
        {"kind": "test", "path": "apps/admin/src/admin.unit.test.ts", "name": "escapes interpolated values and leaves nothing to inject"},
    ],
    "V1.2.3": [
        {"kind": "test", "path": "apps/web/src/lib/asvs-encoding.test.ts", "name": "T-510: test for ASVS V1.1.2 and V1.2.3"},
        {"kind": "test", "path": "apps/web/src/lib/lib.test.ts", "name": "production allows scripts and styles only by nonce, with no unsafe-* sources"},
    ],
    "V1.5.2": [
        {"kind": "test", "path": "apps/api/test/asvs-platform.test.ts", "name": "T-510: test for ASVS V15.3.6 and V1.5.2"},
        {"kind": "test", "path": "apps/api/test/behaviour.test.ts", "name": "non-JSON content type returns 415"},
    ],
    "V2.1.1": [
        {"kind": "doc", "path": "docs/design/T-108.md", "heading": "3. Schemas (S2)"},
        {"kind": "test", "path": "apps/api/test/meta.test.ts", "name": "generated openapi.json and client match committed files"},
    ],
    "V4.1.1": [
        {"kind": "test", "path": "apps/api/test/asvs-platform.test.ts", "name": "T-510: test for ASVS V4.1.1"},
    ],
    "V4.1.2": [
        {"kind": "policy", "path": "infra/test/policy.test.ts", "name": "has no plain-HTTP listener and a WAF on the load balancer"},
    ],
    "V6.3.2": [
        {"kind": "policy", "path": "infra/test/policy.test.ts", "name": "Postgres 16 is private, encrypted, TLS-only, backed up and protected"},
        {"kind": "test", "path": "packages/db/src/bootstrap.test.ts", "name": "creates the migrator login with IAM only, never a password or superuser"},
        {"kind": "policy", "path": "infra/test/policy.test.ts", "name": "no stack creates IAM users or access keys"},
    ],
    "V8.1.1": [
        {"kind": "doc", "path": "docs/design/T-108.md", "heading": "2. Route contract and authorization (AC 1, S1)"},
        {"kind": "test", "path": "apps/api/test/meta.test.ts", "name": "every operation carries its authz policy and every contract is in the table"},
    ],
    "V8.1.2": [
        {"kind": "doc", "path": "docs/design/T-108.md", "heading": "3. Schemas (S2)"},
        {"kind": "test", "path": "apps/admin/src/app.int.test.ts", "name": "shows consented grants and their scoped views, audited"},
    ],
    "V8.2.3": [
        {"kind": "test", "path": "apps/api/test/behaviour.test.ts", "name": "undeclared response field is stripped"},
        {"kind": "test", "path": "apps/api/test/behaviour.test.ts", "name": "unknown request key returns 400 without echoing input"},
    ],
    "V12.2.2": [
        {"kind": "test", "path": "infra/test/services.test.ts", "name": "is not built without the domain, certificates and WorkOS values"},
        {"kind": "policy", "path": "infra/test/policy.test.ts", "name": "every HTTPS listener negotiates only TLS 1.2 and 1.3 with the modern cipher policy"},
    ],
    "V12.3.2": [
        {"kind": "test", "path": "tools/build/asvs-images.test.ts", "name": "T-510: test for ASVS V12.3.2"},
        {"kind": "test", "path": "packages/db/src/pool-auth.test.ts", "name": "reads the CA bundle from the default path and carries the region"},
    ],
    "V12.3.4": [
        {"kind": "test", "path": "tools/build/dockerfiles.test.ts", "name": "ships the RDS CA bundle at the default path"},
        {"kind": "test", "path": "infra/test/attempt-api.test.ts", "name": "refuses to build without the internal certificate"},
    ],
    "V13.1.1": [
        {"kind": "doc", "path": "docs/legal/subprocessors.md", "heading": "Subprocessors"},
        {"kind": "doc", "path": "docs/design/T-702.md", "heading": "5.5 Security groups"},
        {"kind": "test", "path": "infra/test/runner-network.test.ts", "name": "CO-17: pins each vendor subnet to that vendor exact hosts on SNI, default drop and alert"},
    ],
    "V13.2.2": [
        {"kind": "policy", "path": "infra/test/policy.test.ts", "name": "AC3: IAM review — no wildcard actions"},
        {"kind": "test", "path": "infra/test/services.test.ts", "name": "G11: the privacy service runs as PrivacyWorkersTaskRole"},
        {"kind": "policy", "path": "infra/test/policy.test.ts", "name": "the API, worker and crawl task roles connect, each as its own cache user alone"},
    ],
    "V13.2.3": [
        {"kind": "test", "path": "packages/db/src/bootstrap.test.ts", "name": "creates the migrator login with IAM only, never a password or superuser"},
        {"kind": "policy", "path": "infra/test/policy.test.ts", "name": "only IAM users get in: default is off"},
    ],
    "V13.2.4": [
        {"kind": "test", "path": "infra/test/runner-network.test.ts", "name": "CO-17: pins each vendor subnet to that vendor exact hosts on SNI, default drop and alert"},
        {"kind": "test", "path": "apps/api/src/main.int.test.ts", "name": "installs the egress guard before composing: employer hosts are refused"},
        {"kind": "test", "path": "packages/sources/src/core/__tests__/ssrf.test.ts", "name": "refuses a redirect hop that leaves the allowed hosts, and connects to nothing there"},
    ],
    "V13.3.1": [
        {"kind": "test", "path": "infra/test/services.test.ts", "name": "injects only secrets the service may read, and each is a JSON field"},
        {"kind": "test", "path": "infra/test/services.test.ts", "name": "keeps secrets out of the plain environment"},
    ],
    "V13.3.2": [
        {"kind": "policy", "path": "infra/test/policy.test.ts", "name": "T-508 / ADR-0026: each execution role injects only its own secrets"},
        {"kind": "policy", "path": "infra/test/policy.test.ts", "name": "the KV key secret is injected into the API only"},
    ],
    "V13.4.1": [
        {"kind": "test", "path": "tools/build/asvs-images.test.ts", "name": "T-510: test for ASVS V13.4.1"},
        {"kind": "test", "path": "apps/api/test/asvs-platform.test.ts", "name": "T-510: test for ASVS V13.4.3 and V13.4.1"},
    ],
    "V13.4.3": [
        {"kind": "test", "path": "apps/api/test/asvs-platform.test.ts", "name": "T-510: test for ASVS V13.4.3 and V13.4.1"},
    ],
    "V14.2.2": [
        {"kind": "test", "path": "apps/api/test/behaviour.test.ts", "name": "every response has the security headers, errors included"},
        {"kind": "policy", "path": "infra/test/policy.test.ts", "name": "is serverless Valkey 8 in the isolated subnets, on our KMS key, with no snapshots"},
    ],
    "V15.2.3": [
        {"kind": "test", "path": "tools/build/asvs-images.test.ts", "name": "T-510: test for ASVS V15.2.3"},
        {"kind": "test", "path": "infra/test/services.test.ts", "name": "T-728: no task definition names a dev/test-only setting"},
        {"kind": "test", "path": "apps/api/test/meta.test.ts", "name": "/openapi.json is served outside prod and is a 404 in prod"},
    ],
    "V15.3.6": [
        {"kind": "test", "path": "apps/api/test/asvs-platform.test.ts", "name": "T-510: test for ASVS V15.3.6 and V1.5.2"},
    ],
    "V16.4.2": [
        {"kind": "policy", "path": "infra/test/policy.test.ts", "name": "task role is denied deleting or reconfiguring logs"},
        {"kind": "policy", "path": "infra/test/policy.test.ts", "name": "S4: a multi-region, validated, encrypted trail writes to an Object Lock bucket"},
    ],
    # T-510 G1 batch 3: the remaining owners (T-002 to T-606).
    "V1.2.9": [
        {"kind": "test", "path": "packages/core/src/voice/voice.test.ts", "name": "treats regex characters in phrases literally"},
        {"kind": "test", "path": "packages/sources/src/core/__tests__/robots.test.ts", "name": "hostile robots.txt (no regex from remote text)"},
        {"kind": "test", "path": "packages/inbox/src/filters/generate.test.ts", "name": "rejects injection through domains, phrases and the address"},
    ],
    "V1.3.2": [
        {"kind": "test", "path": "tools/eslint/asvs-lint-rules.test.ts", "name": "T-510: test for ASVS V1.3.2 and V15.3.5"},
        {"kind": "ci", "job": "lint"},
        {"kind": "test", "path": "tools/build/dockerfiles.test.ts", "name": "no string eval at runtime"},
        {"kind": "test", "path": "apps/web/src/lib/asvs-encoding.test.ts", "name": "T-510: test for ASVS V1.1.2 and V1.2.3"},
    ],
    "V1.3.3": [
        {"kind": "test", "path": "packages/inbox/src/filters/generate.test.ts", "name": "escapes XML special characters in attribute values"},
        {"kind": "test", "path": "packages/inbox/src/filters/generate.test.ts", "name": "rejects injection through domains, phrases and the address"},
    ],
    "V1.3.5": [
        {"kind": "test", "path": "apps/workers/src/site/site.test.ts", "name": "escapes hostile text and never emits script, handlers or javascript: links"},
        {"kind": "test", "path": "apps/workers/src/site/site.test.ts", "name": "rejects input with unknown keys (no raw html or css field can be smuggled in)"},
    ],
    "V1.3.7": [
        {"kind": "test", "path": "packages/llm-gateway/src/__tests__/gateway.test.ts", "name": "delimits untrusted fields in the rendered prompt"},
        {"kind": "test", "path": "apps/workers/src/site/site.test.ts", "name": "rejects input with unknown keys (no raw html or css field can be smuggled in)"},
    ],
    "V1.3.10": [
        {"kind": "test", "path": "packages/observability/src/logger.test.ts", "name": "keeps hostile input inside one JSON line (V16.4.1)"},
    ],
    "V1.3.11": [
        {"kind": "test", "path": "apps/workers/src/notify/notify.test.ts", "name": "rejects CR/LF and control characters in headers (ASVS V1.3.11)"},
        {"kind": "test", "path": "packages/app-client/src/agents/view.test.ts", "name": "accepts only a plain mailto link for the hand-off"},
    ],
    "V1.4.2": [
        {"kind": "test", "path": "apps/api/src/profiles/profiles.int.test.ts", "name": "DB and API reject fit_threshold 40 and daily_cap 50"},
        {"kind": "test", "path": "apps/api/src/preferences/preferences.int.test.ts", "name": "rejects a floor above the target, unknown places and bad shapes"},
    ],
    "V2.1.3": [
        {"kind": "doc", "path": "docs/security/threat-model.md", "heading": "7. Resource-intensive functions and business limits"},
        {"kind": "doc", "path": "docs/design/T-508.md", "heading": "6. Entitlements and caps (AC 2, TM-BIL-02)"},
    ],
    "V2.2.3": [
        {"kind": "test", "path": "apps/api/src/preferences/preferences.int.test.ts", "name": "rejects a floor above the target, unknown places and bad shapes"},
    ],
    "V2.3.2": [
        {"kind": "test", "path": "apps/api/src/profiles/profiles.int.test.ts", "name": "company cooldown and caps (AC 2, S1)"},
        {"kind": "test", "path": "apps/api/src/billing/billing.int.test.ts", "name": "AC 2: the free plan caps accepts server-side, and the synced paid plan lifts it"},
    ],
    "V2.3.4": [
        {"kind": "test", "path": "apps/api/src/profiles/profiles.int.test.ts", "name": "two concurrent applications to the same company: exactly one succeeds"},
        {"kind": "test", "path": "apps/api/src/profiles/profiles.int.test.ts", "name": "max 10 active profiles; concurrent create at the limit yields one 409"},
    ],
    "V3.5.4": [
        {"kind": "test", "path": "infra/test/services.test.ts", "name": "routes api and app hosts on the public listener and everything on the admin listener"},
    ],
    "V3.7.1": [
        {"kind": "test", "path": "apps/web/src/lib/asvs-encoding.test.ts", "name": "T-510: test for ASVS V3.7.1"},
        {"kind": "test", "path": "apps/extension/src/manifest.test.ts", "name": "is MV3 with a module service worker and the side panel"},
    ],
    "V10.1.2": [
        {"kind": "test", "path": "packages/inbox/src/gmail/gmail.int.test.ts", "name": "state is single-use and bound to the user"},
    ],
    "V10.2.1": [
        {"kind": "test", "path": "packages/inbox/src/gmail/gmail.test.ts", "name": "asks for gmail.modify only, offline, with PKCE"},
        {"kind": "test", "path": "packages/inbox/src/gmail/gmail.int.test.ts", "name": "state is single-use and bound to the user"},
    ],
    "V13.4.2": [
        {"kind": "test", "path": "packages/config/src/config.test.ts", "name": "rejects %s when ENV=prod"},
        {"kind": "test", "path": "packages/observability/src/logger.test.ts", "name": "omits the stack in production"},
        {"kind": "test", "path": "apps/api/test/behaviour.test.ts", "name": "thrown Error returns 500 with generic message and traceId, no stack"},
    ],
    "V15.1.3": [
        {"kind": "doc", "path": "docs/security/threat-model.md", "heading": "7. Resource-intensive functions and business limits"},
    ],
    "V15.3.5": [
        {"kind": "test", "path": "tools/eslint/asvs-lint-rules.test.ts", "name": "T-510: test for ASVS V1.3.2 and V15.3.5"},
        {"kind": "ci", "job": "lint"},
        {"kind": "ci", "job": "typecheck"},
    ],
    "V16.4.3": [
        {"kind": "test", "path": "infra/test/asvs-logs.test.ts", "name": "T-510: test for ASVS V16.4.3"},
        {"kind": "policy", "path": "infra/test/policy.test.ts", "name": "task role is denied deleting or reconfiguring logs"},
    ],
    "V16.5.2": [
        {"kind": "test", "path": "packages/llm-gateway/src/__tests__/resilience.test.ts", "name": "five consecutive 529s open it; then calls fail fast without reaching the provider"},
        {"kind": "test", "path": "apps/api/test/kv.test.ts", "name": "route fails closed when the store is down (AC 4)"},
        {"kind": "test", "path": "packages/sources/src/core/__tests__/host-budget.test.ts", "name": "the shared fetcher pauses every worker on a 429 with Retry-After"},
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
# {"TM-WEB-01": {"reviewedOn", "reviewer", "residual": "Low|Medium|High", "owner"?, "dueOn"?,
#                "evidence": [what on main mitigates it: PR, test or file]}}
# One file per threats.py section in register/threat_review/ (each defines REVIEW), so sections
# can be reviewed in parallel PRs without touching the same lines. An id in two files is an error.
def _threat_reviews():
    import importlib.util
    import pathlib

    out = {}
    for path in sorted((pathlib.Path(__file__).parent / "threat_review").glob("*.py")):
        spec = importlib.util.spec_from_file_location(f"sec_threat_review_{path.stem}", path)
        mod = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(mod)
        twice = sorted(out.keys() & mod.REVIEW.keys())
        if twice:
            raise ValueError(f"threat_review/{path.name}: reviewed twice: {', '.join(twice)}")
        out.update(mod.REVIEW)
    return out


THREAT_REVIEW = _threat_reviews()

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
     "summary": "Branch protection applied per docs/runbooks/branch-protection.md (ci-ok and CodeQL required). "
                "Applied by cole on 2026-12-25; read back from the GitHub API on 2026-12-30: ci-ok and the CodeQL "
                "job are required for everyone. Left for cole: also require the code-scanning result named CodeQL "
                "(app 57789), the check that fails on a new alert. Until then only the merge queue checks it."},
    {"id": "CO-5", "sourcePr": None, "status": "open", "fixPr": None,
     "summary": "T-308: 500k-job recall benchmark run on a larger box."},
    {"id": "CO-6", "sourcePr": None, "status": "open", "fixPr": None,
     "summary": "ATS fixture selectors verified read-only against real public pages."},
    {"id": "CO-7", "sourcePr": None, "status": "superseded", "fixPr": None, "by": "G4",
     "summary": "Privacy policy lawyer review (tracked by G4, not duplicated here)."},
    {"id": "CO-8", "sourcePr": None, "status": "done", "fixPr": 223,
     "summary": "Global kill switches the incident runbook marked as gaps, all built: agents pause and "
                "auto.kill (ops:switch, PR 218), bulk session and pairing revoke floors (ops:revoke, "
                "PR 230), SubmitGate reads auto.kill (PRs 229, 246), minimum extension version "
                "(ops:switch min-version, PR 223)."},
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
     "summary": "T-512: prod break-glass stays disabled until the review job runs. Code side done: the "
                "review function, the hourly privacy.breakglass_review job wired in the privacy worker "
                "(createReviewWiring), the privacy task's BREAKGLASS_* settings and grants, the page and "
                "heartbeat alarms, the bastion port forward, the SCP document (infra/org), and the "
                "<env>BreakglassReview=live switch that alone lets the admin task invoke the broker "
                "(infra/test/breakglass-wiring.test.ts). Left for cole: attach the SCP in the AWS "
                "organization, deploy, see the review job run green, then set BreakglassReview=live."},
    # G8 follow-ups (watchdog on #432): launch-gate work under T-510, each with an owner and dueOn
    # (a DUE_MILESTONES value or an ISO date).
    {"id": "CO-16", "sourcePr": 414, "status": "open", "fixPr": None, "owner": "O3", "dueOn": "public-beta",
     "summary": "TM-DSC-02: a scam-posting heuristic and a user report button for postings. Built: the user report (part 1), the automatic score that hides a flagged posting and queues it for review (part 2, app_posting_auto_flag). Built: support_clear_posting_flag, the support-only staff action (staff id, ticket, closed-list reason, audit row, advisory lock, 20 an hour per staff member) that is the only way to run app_posting_auto_clear. Left: the admin console screen that calls it, and per-title pay bands for the pay signal."},
    {"id": "CO-17", "sourcePr": 418, "status": "done", "fixPr": 476, "owner": "O3", "dueOn": "auto-lane-on",
     "summary": "TM-RUN-02: build and scan the runner image in images.yml, and pin runner egress per attempt to "
                "the target ATS host (SNI). The Auto lane stays off until both are done. Image in #475; the SNI "
                "pin is per vendor (exact hosts per vendor subnet) in #476."},
    {"id": "CO-18", "sourcePr": 419, "status": "done", "fixPr": 472, "owner": "O3", "dueOn": "gmail-ga",
     "summary": "TM-INB-01: move Gmail token decrypt into a Gmail-only task role (the CredentialsKeyOtherCaller "
                "alarm from #438 is the compensating control until then)."},
    {"id": "CO-19", "sourcePr": 421, "status": "done", "fixPr": 459, "owner": "O3", "dueOn": "public-beta",
     "summary": "TM-KEY-02: a test that the user_id in every KMS encryption context on the request path equals "
                "the authenticated subject. Runtime binding in #459; site census and the attempt-token fix in "
                "#461."},
    {"id": "CO-20", "sourcePr": 428, "status": "done", "fixPr": 462, "owner": "O3", "dueOn": "public-beta",
     "summary": "TM-OBS-02: ship audit_events to the Object Lock store."},
    {"id": "CO-21", "sourcePr": 422, "status": "done", "fixPr": 452, "owner": "O2", "dueOn": "public-beta",
     "summary": "TM-AUT-01 / AB-15: notify the user of a sign-in from a new device."},
    {"id": "CO-22", "sourcePr": 422, "status": "done", "fixPr": 464, "owner": "O3", "dueOn": "public-beta",
     "summary": "TM-AUT-03: a session id on the autonomy audit event, so grant, use and revoke correlate per "
                "session."},
    {"id": "CO-23", "sourcePr": 429, "status": "done", "fixPr": 446, "owner": "S5", "dueOn": "first-prod-deploy",
     "summary": "TM-SUP-02: provenance attestations on the service images, verified before staging and prod "
                "promotion. TM-SUP-02 stays Medium until the first live deploy run."},
    {"id": "CO-24", "sourcePr": 435, "status": "done", "fixPr": 468, "owner": "S2", "dueOn": "public-beta",
     "summary": "AB-06: detect plus-address and contact-email reuse across accounts."},
    {"id": "CO-25", "sourcePr": 443, "status": "done", "fixPr": 467, "owner": "O2", "dueOn": "public-beta",
     "summary": "Derive the audit sink and lockout counter keys from AUTH_COUNTER_KEY with their own HKDF "
                "labels. The new-device hash already uses HKDF info autopilot/device/v1 "
                "(apps/api/src/auth/devices.ts)."},
    {"id": "CO-26", "sourcePr": 450, "status": "done", "fixPr": 463, "owner": "O3", "dueOn": "public-beta",
     "summary": "TM-DSC-02 / CO-16 part 2: posting-report flags count only established accounts, by the same "
                "definition as the k >= 5 promotion rule."},
    {"id": "CO-27", "sourcePr": 468, "status": "done", "fixPr": 486, "owner": "S2", "dueOn": "public-beta",
     "summary": "AB-06: the account that arrives second on a shared mailbox is flagged; a flagged account "
                "loses abuse-sensitive weight (posting reports, exemplar promotion), is invisible to "
                "every user-facing role, and support can clear it with a grant and a ticket."},
    {"id": "CO-28", "sourcePr": None, "status": "open", "fixPr": None, "owner": "O3", "dueOn": "gmail-ga",
     "summary": "TM-INB-01 / CO-18 follow-up: give autopilot_gmail_login its own narrow group role instead of "
                "autopilot_worker (today the tokens are KMS-sealed and only GmailWorkers can open them)."},
    {"id": "CO-29", "sourcePr": 535, "status": "open", "fixPr": None, "owner": "S2", "dueOn": "2027-02-15",
     "summary": "T-805 contract step: the outbox read schema still treats `trace` as optional (for the 7-day "
                "retention of rows written before enqueueOutbox required it). One release after the carriers "
                "ship, plus 7 days, make the read schema require it, drop the write/read split, and add the "
                "NOT NULL checks on application_events and llm_calls (docs/design/T-805.md section 4). Watch "
                "`outbox.trace_missing`: it must read zero first. Where a W3C CHECK can be validated "
                "(llm_calls, which is not append-only), run a batched backfill that sets every legacy "
                "non-W3C trace_id (`wf:`, hyphenated uuid and other forms) to NULL, in small keyed "
                "batches that never hold the table, then VALIDATE. application_events and audit_events "
                "are append-only (an UPDATE is rejected by trigger, and that history is kept for "
                "ever), so their W3C CHECKs stay NOT VALID for good: Postgres still checks every new "
                "row, and `convalidated = false` is the expected end state, asserted by a test. "
                "Rewriting them would mean bypassing the append-only trigger. "
"The date is the latest it may slip to."},
    {"id": "CO-30", "sourcePr": 766, "status": "open", "fixPr": None, "owner": "O1", "dueOn": "first-prod-deploy",
     "summary": "T-965 retention: the register says employer_audit_events are kept 3 years and pending "
                "employer_invitations 7 days, but no purge enforces either yet (today expired invitations "
                "are only revoked on the organisation's next invitation write). Add both to the retention "
                "purge with tests, or change the register text to what is enforced."},
]
