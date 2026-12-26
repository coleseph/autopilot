"""Security acceptance criteria appended to roadmap item blocks (T-005).

docs/plan/tools/gen.py renders these under each item as "Security acceptance (T-005)".
They are part of the item's definition of done, alongside its own acceptance criteria.
Ids in brackets point to threats (TM-*) and abuse cases (AB-*) in threat-model.md / abuse-cases.md.
"""

SEC = {
"T-002": [
    "ESLint bans eval/new Function/implied eval, enforces eqeqeq and no-implicit-coercion (ASVS V1.3.2, V15.3.5)",
    "CODEOWNERS covers packages/db, packages/crypto, packages/llm-gateway, packages/core/policy, packages/core/state-machine, apps/extension and infra"],
"T-003": [
    "Semgrep rules with seeded fixtures for: sql.raw outside packages/db, child_process.exec, Math.random in token code, known CAPTCHA-solver or stealth packages, S2/S3 field names in route paths or query schemas [TM-DB-05, AB-08]",
    "`python3 docs/security/tools/check.py` runs in CI and fails on an unclassified column, unmapped ASVS requirement or ownerless threat",
    "Dependency remediation SLAs (critical 7 days, high 30 days) enforced by the osv-scanner job (ASVS V15.1.1, V15.2.1)"],
"T-006": [
    "App, API, user-file downloads and portfolio sites are on separate hostnames; portfolio sites on a separate registrable domain [TM-SIT-01]",
    "KMS key policies scope Decrypt by encryption context (user id) and by role; only roles that need S3 plaintext get Decrypt; CloudTrail data events on Decrypt [TM-KEY-02]",
    "Per-service egress allowlists; crawler egress via proxy; IMDSv2 with hop limit 1 [TM-DSC-01]",
    "Logs ship to a separate account or bucket with object lock; app roles cannot delete logs [TM-OBS-02]",
    "Deploy role trusts only main + protected environment [TM-SUP-03]"],
"T-008": [
    "Guard state is logged and audited on every refused submit; guard fails closed when config cannot be read [TM-RUN-01]"],
"T-101": [
    "A CI test compares every Drizzle table and column with docs/security/register/classification.py and fails on a missing column or class mismatch",
    "Every column flagged E is a ciphertext type named enc_*; S3 intents cannot be written to plaintext `value` columns (CHECK constraint)",
    "UPDATE/DELETE rejected on application_events, audit_events, consents and application_snapshots [TM-DB-02]",
    "Separate roles: app (no BYPASSRLS), worker, migrator, read-only analytics with no access to E/K/H columns"],
"T-102": [
    "Cross-tenant integration test: user A cannot read or write any row of user B in every user-owned table, via API and direct repository calls [TM-API-01, TM-DB-01]",
    "System-actor scopes are an enumerated list; each use writes an audit event [TM-DB-04]"],
"T-103": [
    "Password sign-in disabled in the provider unless an ADR says otherwise; no SMS OTP (ASVS V6.2, V6.6.1)",
    "Session policy implemented and documented: web idle 12 h, absolute 30 days; extension access tokens 15 min with rotating refresh and reuse detection [TM-EXT-03]",
    "Step-up MFA (fresh within 10 minutes) for export, delete, viewing S3 answers, enabling Auto, approving agent sends, changing email or factors [AB-15]",
    "Account linking only on provider-verified email with explicit confirmation [TM-AUT-02]",
    "All auth events (success, failure, step-up, revoke) produce audit events (ASVS V16.3.1)"],
"T-104": [
    "docs/security/crypto.md: key policy, rotation and a cryptographic inventory (ASVS V11.1)",
    "Ciphertext format carries algorithm and key version for agility; AAD = table, column and row id [TM-KEY-01]",
    "Gmail tokens and push secrets use a dedicated KMS key separate from user DEKs [TM-INB-01]"],
"T-105": [
    "Redaction is driven by the classification register: S2 redacted, S3 and E/K/H never emitted; test feeds every register column through the logger [TM-OBS-01]",
    "Log inventory per layer in the package README (ASVS V16.1.1)"],
"T-106": [
    "Gateway input guard rejects every register column flagged N; a generated test tries each one against each route [TM-LLM-02]",
    "Cross-user response cache only for routes whose declared inputs are all S0 [TM-LLM-05]",
    "Each route that reads U-flagged text has an injection test set in evals with zero tolerated side effects or schema escapes [TM-LLM-01]"],
"T-107": [
    "Workflow and outbox payloads are Zod schemas of ids and enums only; a test scans DBOS tables after a full run for register-classified S2/S3 values [TM-DB-06]"],
"T-108": [
    "Authorization matrix test generated from the route table: every route x (owner, other user, anonymous, extension token) [TM-API-01]",
    "Request schemas are strict (unknown keys rejected); response schemas strip undeclared fields [TM-API-02]",
    "No S2/S3 fields in paths or query strings; Cache-Control: no-store on all API responses; TRACE returns 405; OpenAPI UI disabled in prod",
    "trustProxy limited to the ALB hop; duplicate scalar query params rejected (ASVS V15.3.4, V15.3.7)"],
"T-109": [
    "Upload policy per purpose documented (types, extensions, max size, max unpacked size, max entries for DOCX) (ASVS V5.1.1)",
    "SVG and HTML uploads rejected; downloads served as attachments from the separate files hostname [TM-FIL-03]",
    "Objects for S3 purposes (traces, exports, snapshots) encrypted with the user DEK before upload [TM-RUN-04]"],
"T-110": [
    "No third-party scripts or trackers; Sentry browser SDK with PII scrubbing keyed on the register [TM-WEB-05]",
    "No S2/S3 values in localStorage, sessionStorage or IndexedDB; logout clears client caches [TM-WEB-04]"],
"T-111": [
    "Config schema rejects debug or test flags when ENV=prod; fixture servers and dev routes are excluded from prod builds (test) (ASVS V13.4.2, V15.2.3)"],
"T-112": [
    "Alerts on: authz-denial spikes, RLS errors, never_llm guard hits, guard refusals, LLM budget burn, cap-ceiling hits [AB-01, TM-LLM-04]"],
"T-113": [
    "Injection and abuse eval sets per route (hidden instructions in job text, emails and profile fields) gate prompt changes [TM-LLM-01, AB-10]"],
"T-202": [
    "Hard ceilings are per user summed across profiles; duplicating a profile cannot raise the total [AB-01]",
    "Legal name and contact come from the account, not the profile [AB-07]"],
"T-203": [
    "Parser runs with no network, no AWS credentials, read-only FS, CPU/memory/time limits; XML external entities disabled [TM-FIL-01]",
    "Resume name that differs from the account legal name is flagged for the user [AB-07]"],
"T-205": [
    "Global exemplars and mappings change only after review or confirmation by k >= 5 distinct established accounts; risky intents never auto-promoted [AB-16]"],
"T-206": [
    "Viewing S3 answers requires step-up and writes an audit event; S3 answers are never returned in list endpoints [AB-15]"],
"T-210": [
    "Export archive delivered by a 10-minute signed URL after step-up; export contains only the user's own records (no job corpus, no other users' data) [AB-03, AB-15]",
    "Retention jobs implement every retention rule in data-classification.md (test per table)"],
"T-301": [
    "Fetcher refuses non-https, non-443/80 ports, private, loopback, link-local, CGNAT and metadata ranges after DNS resolution; redirects re-validated per hop, max 3 [TM-DSC-01, AB-04]",
    "Response size and time caps; decompression-bomb test [TM-DSC-03]"],
"T-304": [
    "User-added boards are validated (known ATS or JobPosting JSON-LD) and limited per user; per-host limits are global across users [AB-04]"],
"T-307": [
    "Apply URLs must resolve to a known ATS host or the company's own domain; scam/ghost heuristics with a user report path [TM-DSC-02]"],
"T-310": [
    "Policy errors or missing inputs fail closed to Manual (ASVS V16.5.3)"],
"T-311": [
    "Hard ceilings independent of plan and profile count, enforced in the same transaction as the cap decrement (concurrency test) [AB-01]",
    "Same company at most once per 7 days across profiles; per-board daily limit; fit-threshold floor"],
"T-401": [
    "Profile and fact text is treated as data: an eval proves instructions planted in facts or voice samples do not change output structure or add claims [AB-05, AB-10]"],
"T-405": [
    "Fill only fields in the reviewed FillPlan by signature; hidden or zero-size inputs never filled; S3 fields only on exact intent match [TM-EXT-02, TM-TLR-03]",
    "DOM-sourced FormSchemas carry no field values (test) [TM-EXT-05]",
    "S3 fields masked in screenshots and traces [TM-RUN-04]"],
"T-408": [
    "Background accepts messages only from its own content scripts on allowlisted hosts, Zod-validated; no externally_connectable [TM-EXT-01]",
    "Tokens only in chrome.storage.session; no S2/S3 persisted in extension storage",
    "No fill code path on LinkedIn, Indeed or Glassdoor hosts [AB-09]",
    "Releases built and uploaded by CI only; store account has 2FA [TM-EXT-04]"],
"T-409": [
    "One container per attempt with read-only FS, no AWS credentials beyond a one-time scoped token, egress only to the target ATS host [TM-RUN-02]"],
"T-502": [
    "ATS-domain trust requires DMARC/DKIM pass in Authentication-Results [AB-12]",
    "Classifier route has no tools and enum-only output; injection set in the eval [TM-INB-04]"],
"T-504": [
    "Pub/Sub push verified by OIDC token audience and issuer [TM-INB-06]",
    "Test asserts no body or subject text in DB, logs, traces, LLM ledger or Sentry events [TM-INB-02]",
    "One Gmail mailbox can be connected to one account only [AB-06]"],
"T-508": [
    "One active subscription per payment fingerprint; entitlements recomputed from Stripe state, never from client input [AB-06, TM-BIL-01]"],
"T-509": [
    "No S2/S3 values in email or push bodies; header values reject CR/LF (ASVS V1.3.11)"],
"T-510": [
    "Verification runs against docs/security/asvs-map.md; provider-evidence rows have the auth provider's and AWS's reports filed",
    "Threat model and abuse cases re-reviewed; any new residual risk rated High has an owner and date"],
"T-512": [
    "Prod database access only through break-glass with two-person approval, time-boxed and audited [AB-13]",
    "Staff accounts require hardware-key MFA; support can terminate a user's sessions (ASVS V7.4.5)"],
"T-602": [
    "If audio streams over our own WebSocket: WSS only, Origin check, token bound to the session (ASVS V4.4)",
    "Audio objects tagged for a 24-hour lifecycle as well as the deletion job (belt and braces) [TM-COA-01]"],
"T-603": [
    "One message per contact per 30 days; suppression list honoured [AB-02]"],
"T-604": [
    "Weekly cap on new contacts and sends; contact emails hidden until a draft is approved; global suppression list; CAN-SPAM identity and opt-out line in every draft [AB-02, AB-14]"],
"T-605": [
    "Fixed themes from structured fields only (no raw HTML/JS); outbound links checked against a malicious-URL list; takedown runbook [AB-11, TM-SIT-01]"],
"T-607": [
    "No bulk approve: each send is approved individually; first approval per session needs step-up [AB-02, TM-AGT-01]",
    "Email-derived content can never create an agent_action without the user starting it [TM-INB-04]"],
"T-910": [
    "A refresh is refused without a valid DPoP proof from this phone's hardware key, and a reused refresh token revokes the pairing [TM-APP-04, AB-19]",
    "Sign-in uses the system browser with PKCE and state from the platform random source; no WebView [TM-APP-05, TM-APP-15]"],
"T-911": [
    "The T-911 emulator test finds no S1, S2 or S3 value on disk, in a backup or in the app-switcher snapshot [TM-APP-02, TM-APP-03]",
    "S3 values re-mask after 2 minutes and on background; capture is blocked or masked while one shows [TM-APP-01, AB-18]",
    "A CI check reads the built prod manifest and Info.plist: no cleartext, system CAs only, allowBackup false [TM-APP-07]"],
"T-914": [
    "Raising mobile.min_version refuses older builds with a 426, and a call with no version is refused once a minimum is set [TM-APP-14, TM-MRL-02]"],
"T-915": [
    "A table test shows no link can trigger a write; ids are validated as UUIDs before navigation [TM-APP-06]"],
"T-953": [
    "The authorization matrix: confirming without terms_confirmer, or without a security key, is refused; granting takes an admin; the app and worker roles cannot write a confirmation or read the tables [TM-POL-01]",
    "A confirmation binds one entry hash, so editing an entry or withdrawing the confirmation falls back to one click; no migration, seed or fixture writes a confirmation (grep test) [TM-POL-01]",
    "The watcher test: a changed page, an unreachable page and a due re-read each open one task, and no entry or confirmation moves [TM-POL-02]"],
"T-934": [
    "Payload tests: only a loc-key, the kind and the notification id leave us; device tokens are sealed and looked up by keyed hash [TM-PSH-01, TM-PSH-02]",
    "Every revoke path deletes the push row in the same transaction; the claim function is executable only by the register route's role [TM-PSH-03]"],
"T-939": [
    "zizmor and Checkov pass on mobile-release.yml; the build job holds no secret and the signing job runs no project code [TM-MRL-01]",
    "A release needs a protected mobile-v* tag on green main and two separate approvals; store credentials are scoped as in T-939 section 8 [TM-MRL-02, TM-MRL-03, AB-20]"],
"T-943": [
    "Every MASVS control in docs/security/masvs-map.md has evidence from the built app, and every threat owned only by mobile items is re-reviewed [TM-MRL-03]"],
}
