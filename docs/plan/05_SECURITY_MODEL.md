# 05 — Security model

Target: **OWASP ASVS 5.0 Level 2** for web, API and extension, verified before public launch (T-510). Security is enforced in the database, the API and CI, not by convention.

## 1. What we protect (data classification)

The column-level register is [docs/security/data-classification.md](../security/data-classification.md) (T-005).

| Class | Examples | Rules |
|---|---|---|
| **S3 – special category** | EEO race/ethnicity/gender, disability, veteran status, criminal history, date of birth, government IDs (never collected unless a form requires; then pause) | field-level encryption with the user's data key; never sent to an LLM (`never_llm`); never logged; decrypted only inside the fill-plan builder at the moment of filling |
| **S2 – sensitive PII** | resume files, contact details, work authorization, salary, email metadata, OAuth tokens, interview-practice audio (deleted within 24 hours) and transcripts | encrypted at rest (KMS); access only via RLS-scoped queries; redacted in logs; tokens encrypted with a separate key |
| **S1 – user content** | experience facts, answers, tailored resumes, preferences | RLS; encrypted at rest at storage level |
| **S0 – public** | job postings, company boards, title catalog | integrity matters (provenance), not secrecy |

## 2. Threat model (STRIDE summary; full model in [docs/security/threat-model.md](../security/threat-model.md), T-005)

| Threat | Where | Control |
|---|---|---|
| Cross-user data access | API, workers | Postgres RLS on every user table, request-scoped transaction setting `app.user_id`, app DB role without BYPASSRLS, drift test that fails CI if a user table lacks a policy (T-102) |
| Account takeover | auth | WorkOS AuthKit (ADR-0006): passkeys, MFA required, no SMS factor, step-up (auth_time ≤ 5 min) for sensitive actions, session rotation, rate limits, breached-password check if passwords exist, device/session list with revoke |
| Prompt injection from job text or emails | gateway | untrusted text delimited; routes reading it have no tools and schema-only output; no route triggers side effects; output validators (provenance, number checks) |
| Fabricated claims submitted to employers | tailoring | provenance validator blocks any bullet without fact IDs or with numbers not in facts; human review in One-tap |
| Submitting to a real employer from tests/dev | workers, extension | real-employer guard (T-008): non-prod egress allowlist, Playwright route interception, adapter `submit` refuses unless `ENV=prod` and the gate passes |
| Bot-detection evasion / captcha solving | auto runner, extension | forbidden by policy and code: an interactive or unclassifiable check, emailed code or login wall aborts to needs-you; a passive (invisible) check is never touched and is passed openly only through SubmitGate once the system's T-959 switch is on (ADR-0034, T-954); the extension fills a form whose only checks are passive and a person presses Submit, and any other check stops the fill (T-889); no token is read, set, waited on or replayed; no solving services; no stealth, fingerprint or human-movement plugins; real UA |
| Malicious uploads | resume upload | type sniffing, size limits, parsing in a sandboxed worker with no network, malware scan, PDFs re-rendered never served raw to other users |
| Sending without a press | extension, API | one press path (T-957): a permit bound to one attempt, browser, page and environment, valid 60 s and once; every rule read again at the redemption; one file presses, once, right after the server's go; non-prod builds press on loopback only; a stopped worker never presses again |
| Extension abuse | extension | MV3, no remote code, minimal host permissions (named ATS hosts + activeTab), short-lived tokens bound to the extension, message validation between content script and background, CSP |
| SSRF via user URLs | resolver, crawler | URL allowlist by scheme/port, DNS resolution checks against private ranges, egress through a proxy |
| Secrets leakage | repo, CI | gitleaks pre-commit and CI, GitHub OIDC to cloud (no long-lived keys), Secrets Manager, no secrets in env files committed |
| Supply chain | deps, CI | lockfile, `pnpm audit`/osv-scanner, Dependabot/Renovate with review, pinned actions by SHA, SBOM per build, provenance attestations |
| Insider/support access | admin | no standing access to user data; break-glass with user consent + audit (T-512) |
| Email misfiling hides an interview | inbox | conservative thresholds, interview/assessment never archived, dry run, undo, verification codes never touched |
| Abuse of agents (spam outreach) | agents | per-action approval, weekly caps, kill switch, CAN-SPAM-aware drafts |

## 3. Encryption and keys

- KMS customer-managed key per environment; per-user **data encryption key** (DEK) generated on signup, stored wrapped in `users.wrapped_dek`.
- S3-class fields encrypted with AES-256-GCM using the user's DEK, with the row id as associated data (prevents swapping ciphertexts between rows).
- Resumes and generated PDFs in S3 with SSE-KMS plus object keys namespaced by user id; access only through short-lived signed URLs issued after an ownership check.
- Deletion = delete rows + delete objects + destroy the wrapped DEK (crypto-shred for backups).
- **Contact key (T-604).** The suppression list is global, so `contacts.email_hash` and `contact_suppressions.email_hash` are HMAC-SHA256 under one platform key `K_contact` (Secrets Manager, under the secrets KMS key, readable only by the api and worker task roles), not a per-user DEK. Rotation: suppression rows hold hashes only and cannot be re-hashed, so each records `key_version`, the caller checks every retained version, and old versions are kept while rows made with them exist; contacts are re-hashed under the new version. See docs/design/T-604.md section 6.
- TLS 1.2+ everywhere; HSTS; DB connections require TLS.

## 4. Application security controls (ASVS-aligned)

- **Validation:** Zod at every boundary (HTTP, queue messages, extension messages, LLM outputs); body size limits; strict content types.
- **AuthZ:** every route declares its resource and the ownership check; default deny; tested by an authorization matrix test generated from the route table.
- **Sessions/CSRF:** SameSite=Lax/Strict cookies, CSRF tokens for state-changing requests from the web; extension uses bearer tokens with audience restriction.
- **Headers:** strict CSP (nonces), frame-ancestors none, X-Content-Type-Options, Referrer-Policy, Permissions-Policy.
- **Rate limiting:** per IP and per user on auth, uploads, LLM-backed routes.
- **Logging:** structured logs with a redaction layer keyed on the data classification; no S2/S3 values in logs or traces; audit events for every sensitive action (view of S3 answers, export, delete, enabling Auto, agent approvals).
- **Free text the person saves (T-741 D11):** every entry title, organisation and fact text goes through the S3 screen (`screenStartText`) in the API before it is stored, and again before it is embedded or sent to a model. `clean` saves; `cut` is not saved as typed (the page offers the text without that part); `unsure` asks one fixed question and a "yes" saves it with a mark, the hash of exactly that text, which an edit clears. Rows from before the gate have no mark and are screened on every use. The wording never names a category, and a cut, a question or a "no" is never logged, counted or stored. Resume imports have the same gap (T-896).
- **Errors:** typed error model; no stack traces to clients.

## 5. CI security gates (T-003)

Required on every PR: typecheck, lint (incl. security lint rules), unit + integration tests, RLS drift test, authorization matrix test, gitleaks, Semgrep (OWASP + custom rules: no direct model SDK import outside gateway, no `applications.state` writes outside state machine, no `fetch` to ATS submit hosts outside adapters), CodeQL, osv-scanner, licence check, SBOM generation. Branch protection: required checks, one approving review, no force-push to main, CODEOWNERS on `packages/db`, `packages/crypto`, `packages/llm-gateway`, `packages/core/policy`, `apps/extension`, `infra`.

## 6. Privacy and compliance

- Consent records versioned (`consents`); purpose-limited processing; data export and deletion self-serve (T-210).
- Subprocessor list published before launch: AWS (hosting, KMS, Amazon Transcribe for voice practice, with the AWS AI services opt-out policy in force, ADR-0019), Anthropic, Voyage, WorkOS (auth, AWS-hosted in the US, ADR-0006), Stripe, Sentry. Adding a vendor needs an ADR that checks its region (ADR-0016) and training/retention terms.
- Legal review before charging (brief §5): ToS, privacy policy, state privacy laws, ATS terms review, aggregator licences.
- Gmail (ADR-0004): OAuth `gmail.modify` from day one; Google OAuth verification and CASA (T-513) gate public launch, with a 100-user cap until then. Keep the CASA scope narrow: only the inbox worker touches Gmail data, and no bodies are stored.

## 7. Security ownership in the plan

Opus 5.5 owns: T-005 threat model, T-008 real-employer guard, T-101/T-102 schema and RLS, T-104 encryption, T-106 gateway, T-107 state machine, T-310 lane policy, T-405 adapter framework, T-409 auto runner, T-502 classifier safety, T-504 Gmail OAuth, T-510 launch gate, T-607 agent guardrails. Any Sonnet item touching `packages/db`, `packages/crypto`, `packages/llm-gateway`, `packages/core/policy`, `packages/core/state-machine`, `apps/extension/background` or `infra` gets an Opus review before merge (doc 09).
