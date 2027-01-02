# Threat model

Item T-005. Expands doc 05 §2 into a STRIDE model per component and trust boundary. Companion files: [data-classification.md](data-classification.md) (every planned column, S0–S3), [asvs-map.md](asvs-map.md) (ASVS 5.0 L1+L2 → items) and [abuse-cases.md](abuse-cases.md). Security acceptance criteria derived from this model are appended to the affected item blocks in `docs/plan/08_IMPLEMENTATION_ROADMAP.md`.

The tables in section 5 are generated from `register/threats.py`. Edit the register, run `python3 docs/security/tools/gen.py`, and `python3 docs/security/tools/check.py` must pass (T-003 runs it in CI).

## 1. Scope and method

- **Scope:** everything in doc 04: web app, extension, API, Postgres, workflow engine and workers, discovery, LLM gateway, tailoring, Auto runner, Gmail inbox, files, keys, auth, billing, agents, coach, support console, observability, CI/CD and generated portfolio sites. Since T-940 it also covers the mobile app (docs/plan/mobile, T-901 to T-943): the app on the phone, native push, and the mobile build, signing and store release.
- **Method:** a data-flow view with sixteen trust boundaries (section 3), then STRIDE applied per component at each boundary its data crosses. Every threat names a control and the roadmap item that owns it, plus a residual rating after the control (Low, Medium, High). LLM-specific threats are cross-checked against the OWASP Top 10 for LLM Applications 2025 (section 6). Product misuse is modelled separately as abuse cases.
- **Out of scope here:** legal review of ATS and aggregator terms (T-510), Google's CASA evidence pack (T-513), the auth provider's and AWS's internal controls (evidence collected in T-510).
- **Review cadence:** re-run when a table, route family, external service or agent capability is added; full review at T-510 and yearly.

## 2. Assets and security objectives

Ranked by harm if lost.

| #   | Asset                                                                       | Why it matters                                                                                                                  | Primary objective            |
| --- | --------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------- | ---------------------------- |
| A1  | Self-ID and other S3 answers (EEO, disability, veteran, criminal, DOB, IDs) | Special-category data; discrimination and legal exposure                                                                        | Confidentiality              |
| A2  | Gmail access (`gmail.modify` refresh tokens)                                | Full read/modify of a personal mailbox; Google can revoke our access for everyone                                               | Confidentiality              |
| A3  | Applications submitted in the user's name                                   | A fabricated claim, wrong answer or unwanted submission harms the user's reputation with an employer, and it cannot be recalled | Integrity                    |
| A4  | Interview and assessment signals in the inbox                               | Missing one costs the user a job                                                                                                | Availability / integrity     |
| A5  | Resumes, contact details, salary, work authorization (S2)                   | Identity theft, discrimination                                                                                                  | Confidentiality              |
| A6  | Experience facts, tailored materials, scores (S1)                           | Private career data                                                                                                             | Confidentiality              |
| A7  | Third-party contacts gathered for outreach                                  | Personal data of people who are not our users                                                                                   | Confidentiality / lawful use |
| A8  | Spend budget (LLM, speech, crawling)                                        | Cost exhaustion                                                                                                                 | Availability                 |
| A9  | Our standing with ATS vendors, employers, Google and the Chrome Web Store   | Losing it ends the product                                                                                                      | Integrity of behaviour       |
| A10 | Extension and build pipeline                                                | One compromise reaches every user                                                                                               | Integrity                    |
| A11 | A paired phone: device-bound refresh token, device key, screens showing S2/S3 | A lost, shared or infected phone is a standing session into A1, A5 and A6                                                        | Confidentiality              |
| A12 | Mobile signing keys and store accounts                                      | One compromise ships a malicious update to every phone                                                                          | Integrity                    |

**Hard rules that are also security objectives** (brief): never submit from tests or non-prod; never touch a CAPTCHA, bot challenge, email code or login wall; never invent experience; no LinkedIn, Indeed or Glassdoor automation; never delete user email.

## 3. Data flows and trust boundaries

```
                        TB1 Internet → edge (CloudFront / ALB / WAF)
  ┌──────────────┐  TB2   ┌──────────────┐  TB4  ┌────────────────────────┐
  │ Web app      │───────►│ API (Fastify)│──────►│ Postgres 16 + RLS      │
  │ (browser)    │        │ Zod, authz   │       │ DBOS schema, pgvector  │
  └──────────────┘        └──────┬───────┘       └──────────▲─────────────┘
  ┌──────────────┐  TB2          │ outbox                   │ TB4 (withUserTx / scoped system actor)
  │ Extension    │───────────────┘                ┌─────────┴──────────────────────────────┐
  │ bg + panel   │                                │ Workers: discovery, enrich, tailor,     │
  └──────┬───────┘                                │ render, inbox, coach, agents, notify    │
   TB3   │ content script                         └──┬─────────┬──────────┬──────────┬─────┘
  ┌──────▼───────┐                             TB5   │   TB6   │    TB7   │          │ isolated
  │ ATS page DOM │                       ATS boards, │ Anthropic│  Gmail  │   ┌──────▼───────┐
  │ (untrusted)  │                       career pages│ Voyage,  │  API +  │   │ Auto runner  │ TB5
  └──────────────┘                       aggregators │ STT      │  Pub/Sub│   │ (Playwright) │──► ATS forms
                                                     ▼          ▼         ▼   └──────────────┘
  TB8 webhooks in: Stripe, auth provider, Pub/Sub push → API        S3 (SSE-KMS) + KMS (per-user DEKs)
  TB9 GitHub Actions ──OIDC──► AWS deploy role                     TB10 staff → support console
  TB11 public visitors → portfolio sites (separate registrable domain)

  Mobile (T-940):
  ┌──────────────┐  TB12 bearer + DPoP refresh   ┌──────────────┐  TB15  ┌──────────────┐
  │ Phone app    │──────────────────────────────►│ API          │        │ Workers      │──► APNs / FCM ──► phone
  │ (Expo)       │◄───┐                          └──────▲───────┘        └──────────────┘    (id-only notices)
  └──────┬───────┘    │ TB14 verified HTTPS link        │
   TB13  │ OS, other  │ (code + state only)      ┌──────┴───────┐
         ▼ apps, user └──────────────────────────│ System browser│ pairing, step-up, Gmail connect
  clipboard, capture, backups, links             └──────────────┘
  TB16 release jobs ──► App Store Connect / Google Play (signing keys, store accounts)
```

Key properties the design relies on:

1. **Two walls on user data:** route-level ownership checks in the API (T-108) and Postgres RLS on every user-owned table (T-101/T-102). Either one alone stops cross-user reads.
2. **Untrusted text never drives actions:** job text, form labels, emails and web pages (flag U in the register) reach models only through tool-less, schema-only routes (T-106). Side effects happen only through the state machine (T-107) or approved agent actions (T-607).
3. **S3 data has one plaintext path:** decrypted only inside the fill-plan builder at fill time or in a user-requested export after step-up. It never goes to a model, a log, a trace or the support console.
4. **Submission is gated three times:** lane policy (T-310), SubmitGate re-check at submit time (T-405), and the real-employer guard outside prod (T-008).
5. **The phone is one more API client (ADR-0029):** it holds no rule and no secret beyond its own session, keeps server data in memory only (T-911), never fills or submits a form, and signs every refresh with a non-exportable hardware key (T-901). Rows owned only by mobile items are re-reviewed by the mobile launch gate (T-943), and the OWASP MASVS v2 map is [masvs-map.md](masvs-map.md).

## 4. External communication inventory

ASVS V13.1.1. Each entry becomes an egress allowlist rule in T-006.

| Service                                                                                     | Direction      | Used by           | Data classes sent                                   | Auth                                                   | Owner item  |
| ------------------------------------------------------------------------------------------- | -------------- | ----------------- | --------------------------------------------------- | ------------------------------------------------------ | ----------- |
| Anthropic API (Sonnet 5.5, Opus 5.5)                                                        | out            | llm-gateway       | S0, S1, S2 fields a route declares; never N-flagged | API key (Secrets Manager)                              | T-106       |
| Voyage AI embeddings                                                                        | out            | llm-gateway       | S0 job text, S1 facts                               | API key                                                | T-308       |
| Amazon Transcribe streaming (ADR-0019)                                                      | internal (AWS) | coach worker      | S2 audio                                            | IAM role                                               | T-602       |
| WorkOS AuthKit (ADR-0006); sessions live in WorkOS                                          | in/out         | API, web          | S2 email, name                                      | API key, signed webhooks                               | T-103       |
| Google OAuth, Gmail API, Pub/Sub                                                            | in/out         | gmail worker, API | S2 message ids, labels; no bodies stored            | OAuth client secret, per-user tokens (K), Pub/Sub OIDC | T-504       |
| Stripe                                                                                      | in/out         | billing           | S2 customer id, email                               | secret key, webhook signing secret                     | T-508       |
| ATS public APIs and boards (Greenhouse, Lever, Ashby, SmartRecruiters, Recruitee, Workable) | out            | discovery         | none                                                | none                                                   | T-302/T-303 |
| Company career pages (crawler)                                                              | out            | discovery         | none                                                | none                                                   | T-304       |
| Aggregators (HN via Algolia, The Muse, Arbeitnow; USAJOBS, Adzuna later)                    | out            | discovery         | none                                                | API keys where needed                                  | T-305       |
| ATS application forms (Auto lane, prod only)                                                | out            | auto runner       | S1–S3 answers for that one application              | none (public forms)                                    | T-409       |
| Geocoding service                                                                           | out            | API               | S2 location text                                    | API key                                                | T-204       |
| Email delivery and web push                                                                 | out            | notify            | S1 notification text (no S2/S3)                     | API key / VAPID                                        | T-509       |
| Sentry                                                                                      | out            | all               | scrubbed errors (no S2/S3)                          | DSN                                                    | T-112       |
| Malware scanning engine                                                                     | internal       | files             | S2 files                                            | IAM                                                    | T-109       |
| AWS (S3, KMS, RDS, Secrets Manager, ECS, CloudWatch)                                        | internal       | all               | all classes, encrypted                              | IAM roles                                              | T-006       |
| GitHub Actions → AWS                                                                        | in             | CI                | build artifacts                                     | OIDC                                                   | T-003/T-006 |
| Apple Push Notification service (APNs)                                                      | out            | notify            | S2 device token; S0 kind, notification id, loc-key  | ES256 provider token from a .p8 key (Secrets Manager)  | T-934       |
| Firebase Cloud Messaging (FCM HTTP v1)                                                      | out            | notify            | S2 device token; S0 kind, notification id, loc-key  | Workload Identity Federation, no stored key            | T-934       |
| App Store Connect and Google Play                                                           | out            | release jobs      | signed builds, store metadata                       | App Manager API key; Play Workload Identity            | T-939       |

## 5. Threats by component

<!-- BEGIN GENERATED: threats -->
### Trust boundaries

| Id | Boundary | Threats |
|---|---|---|
| TB1 | Internet -> edge (CloudFront/ALB/WAF) | 2 |
| TB2 | User's browser or extension -> API (all input untrusted) | 20 |
| TB3 | Extension content script <-> third-party ATS page DOM | 8 |
| TB4 | API and workers -> Postgres (RLS-scoped transaction per request) | 23 |
| TB5 | Workers -> third-party websites and APIs (untrusted HTML/JSON in) | 12 |
| TB6 | Gateway -> Anthropic / Voyage / speech-to-text (data leaves us; injection comes back) | 10 |
| TB7 | Inbox worker <-> Gmail API and Google Pub/Sub | 5 |
| TB8 | Webhooks in: Stripe, auth provider, Google Pub/Sub -> API | 3 |
| TB9 | GitHub Actions -> AWS (OIDC deploy role) | 4 |
| TB10 | Staff -> support console -> user data | 2 |
| TB11 | Public visitors -> generated portfolio sites | 2 |
| TB12 | Phone app -> API (mobile-audience bearer token and device-bound refresh over TLS) | 6 |
| TB13 | Other apps, the OS and people near the phone <-> our app (links, clipboard, keyboard, capture, app switcher, backups) | 8 |
| TB14 | System browser <-> web hand-off pages and API (pairing, step-up, Gmail connect), back to the app by a verified HTTPS link | 3 |
| TB15 | Workers -> Apple APNs and Google FCM (notices leave us) | 2 |
| TB16 | Release jobs -> App Store Connect and Google Play (signing keys, store accounts) | 3 |
| TB17 | Employer browser -> employer web app and employer API (own origin, audience, identity and database role; T-965) | 8 |
| TB18 | Internet mail -> Amazon SES receiving -> our mail gate, bucket, sorter and forwarder (T-1013) | 8 |

### WEB: Web app (Next.js) in the user's browser

| Id | Boundary | STRIDE | Threat | Control | Owner items | Residual |
|---|---|---|---|---|---|---|
| TM-WEB-01 | TB2 | T,I | Stored XSS through job text, company names, email-derived fields or user content rendered in the app. | React escaping; no raw HTML sinks (eslint ban on dangerouslySetInnerHTML and the source-scan test in apps/web/src/lib/asvs-web.test.ts); nonce CSP without unsafe-inline; no Markdown renderer. | T-110, T-003 | Low |
| TM-WEB-02 | TB2 | S,E | CSRF on state-changing routes (enable Auto, approve agent send, delete account). | SameSite cookies + CSRF token + non-GET methods; step-up MFA for the most sensitive actions. | T-103, T-108 | Low |
| TM-WEB-03 | TB1 | T | Clickjacking of approve/submit/enable-Auto buttons. | frame-ancestors 'none'. | T-110 | Low |
| TM-WEB-04 | TB2 | I | S2/S3 data left in browser storage or caches after logout on a shared computer. | No S2/S3 in local storage; Cache-Control no-store; logout clears client state. | T-110, T-108 | Low |
| TM-WEB-05 | TB2 | I | Third-party scripts (analytics, fonts, widgets) exfiltrate page data. | No third-party trackers; self-hosted fonts; CSP allowlist. Sentry is not integrated yet; scrubSentryEvent (packages/observability) is its beforeSend when it is. | T-110, T-112 | Low |

### EXT: Browser extension (MV3): background worker, side panel, content scripts on ATS pages

| Id | Boundary | STRIDE | Threat | Control | Owner items | Residual |
|---|---|---|---|---|---|---|
| TM-EXT-01 | TB3 | T,E | Hostile ATS page (or script injected into it) sends forged messages to the extension to read profile data or trigger fills. | Background accepts messages only from its own content scripts (sender.id + tab url host allowlist); Zod-validated messages; page context never talks to the extension directly. | T-408 | Medium |
| TM-EXT-02 | TB3 | I | Fill plan leaks answers into hidden or attacker-added fields on a page (form-field injection). | Fill only fields present in the reviewed FillPlan by signature; skip hidden/invisible inputs; S3 answers filled only into fields with an exact intent (a fixed vendor field name or a reviewed mapping), never on confidence alone; every S3 answer decrypted into a fill plan writes an answers.s3_fill_read audit event (intent key only) and the plan is sent no-store. | T-405, T-408 | Medium |
| TM-EXT-03 | TB2 | S | Stolen extension token used to call the API from elsewhere. | 15-minute audience-bound tokens, refresh rotation with reuse detection, extension tokens rejected by web-only routes, device list with revoke. | T-103 | Low |
| TM-EXT-04 | TB9 | T,E | Malicious extension update or compromised store account ships code to every user. | MV3 with no remote code, store 2FA, release from CI only with signed provenance, CODEOWNERS on apps/extension, minimal host permissions. | T-408, T-003 | Medium |
| TM-EXT-05 | TB3 | I | DOM-sourced form schemas uploaded to the shared form_schemas table carry the user's prefilled values. | The DOM snapshot reads only whether a control is empty, never its value, and a test asserts the DOM schema carries no values; the extension uploads no DOM schema today (schemas come from vendor APIs). | T-405, T-408 | Low |
| TM-EXT-06 | TB3 | R | Extension clicks submit, or user disputes that they submitted. | In One-tap only the person clicks submit (a send without a press is TM-EXT-07 to TM-EXT-10); submission captured only after the site's own Submit click by the user; snapshot + event with actor 'user' and reason extension_observed, audited as application.submit.observed and undoable by the user (undo_observed_submit, audited as application.submit.undo, only while it is the latest event). | T-408, T-411 | Low |
| TM-EXT-07 | TB2 | S,T | A stolen or replayed send permit makes a browser submit an application the person did not approve. | T-957: a permit is 32 random bytes, stored as a hash, bound to one attempt, one paired browser, one host and path and one environment, valid 60 seconds and once; the redemption needs the browser's access token, the attempt token and the permit together, takes the approval row's lock and reads the approval, the kill switch, the T-959 switch, the terms register and the lane again; any mismatch is one generic refusal with an audit row naming the reason; withdrawing the approval revokes unused permits. | T-957, T-955, T-959 | Low |
| TM-EXT-08 | TB3 | S,T | A forged 'go', or a build that is not for production, presses Submit on a real employer's form. | T-957: one file presses (content/send-click.ts) and one sends the message that asks for it (background/send/redeem.ts), held to that by dependency-cruiser, Semgrep and a test of the built files; the content script takes messages from its own extension only, looks at the page again (address, checks, fields, account) and presses once per page; a build that is not for production presses on loopback fixtures only, and a permit from another environment is not redeemed. A person who changes the extension on their own computer can press what they like there, as they can by hand. | T-957, T-008 | Low |
| TM-EXT-09 | TB3 | T,D | The browser stops the worker between the press and the report, and the application is sent twice or lost from view. | T-957: a journal in storage.session (trusted contexts only) is written before each step; a new worker never presses, it reads the tab and reports; the database allows one open attempt per application and one browser attempt per person; the server takes one result, and its sweeper ends a silent press after 15 minutes as unclear, which goes to the person and is never tried again. | T-957 | Low |
| TM-EXT-10 | TB3 | T | The extension sends from a page signed in to the person's account with the hiring system, against that system's terms. | T-957 D9: the page snapshot carries closed markers for a sign-out control and for a MyGreenhouse control that does not invite the person to sign in, never their text; an uncertain one counts as signed in; the content script and the server both refuse. The markers are built from fixtures and must be checked on real pages before the Greenhouse pilot opens (docs/runbooks/zero-click-pilot.md). | T-957, T-953 | Medium |

### API: API (Fastify) behind ALB + WAF

| Id | Boundary | STRIDE | Threat | Control | Owner items | Residual |
|---|---|---|---|---|---|---|
| TM-API-01 | TB2 | E,I | Broken object-level authorization (IDOR) across users. | Route-declared ownership checks, default deny, RLS as a second wall, generated authorization matrix test. | T-108, T-102 | Low |
| TM-API-02 | TB2 | T | Mass assignment sets server-owned fields (state, lane, caps, plan). | Strict Zod request schemas per route; server-owned fields absent from input schemas. | T-108 | Low |
| TM-API-03 | TB1 | D | Request floods, large bodies or slow clients exhaust the API. | WAF rate rules, per-IP/per-user limits, body limits, timeouts, autoscaling with budget alarms. | T-108, T-006 | Medium |
| TM-API-04 | TB2 | I | Verbose errors or stack traces disclose internals. | Typed error model; generic messages; details only in logs with trace id. | T-108 | Low |
| TM-API-05 | TB8 | S,T | Forged webhooks (Stripe, auth provider, Pub/Sub) change plans, sessions or trigger syncs. | Signature verification (Stripe signing secret, Pub/Sub OIDC JWT with audience), timestamp tolerance, idempotent handlers. No auth-provider webhook exists. | T-508, T-103, T-504 | Low |
| TM-API-06 | TB2 | I | Sensitive values in URLs end up in ALB/CloudFront logs and Referer headers. | Ids only in paths/queries; Referrer-Policy strict-origin-when-cross-origin. | T-108 | Low |

### DB: Postgres 16 (RLS, pgvector) and the DBOS workflow schema

| Id | Boundary | STRIDE | Threat | Control | Owner items | Residual |
|---|---|---|---|---|---|---|
| TM-DB-01 | TB4 | I,E | A missing or wrong RLS policy exposes another user's rows. | RLS forced on every user-owned table, drift test in CI, app role without BYPASSRLS, cross-tenant integration tests. | T-101, T-102 | Low |
| TM-DB-02 | TB4 | T | Direct UPDATE of applications.state or edits to append-only tables erase history. | Triggers reject direct state writes and UPDATE/DELETE on application_events, audit_events, snapshots. | T-101, T-107 | Low |
| TM-DB-03 | TB4 | I | Backups/snapshots or a DB dump expose S3-class data. | S3 fields are ciphertext under per-user DEKs; RDS encryption at rest; deletion destroys the DEK so backups become unreadable. | T-104, T-006 | Low |
| TM-DB-04 | TB4 | E | Worker system-actor transactions read data for users they were not asked to process. | withUserTx(userId) for all user data; system scope is explicit, enumerated and audited; lint forbids raw pool queries. | T-102 | Medium |
| TM-DB-05 | TB4 | T | SQL injection. | Drizzle parameterised queries; Semgrep rule against sql.raw outside packages/db. | T-101, T-003 | Low |
| TM-DB-06 | TB4 | I | Workflow engine tables (DBOS) persist S2/S3 workflow arguments outside RLS. | Workflow inputs/outputs carry ids only (Zod schema on workflow args); test scans DBOS tables for register-classified values. | T-107 | Low |

### WRK: Workers and the workflow engine (outbox, queues, retries)

| Id | Boundary | STRIDE | Threat | Control | Owner items | Residual |
|---|---|---|---|---|---|---|
| TM-WRK-01 | TB4 | T,R | Duplicate side effects on retry (two submissions, two emails). | Idempotency keys, outbox in the same transaction, exactly-once step results in DBOS. | T-107, T-509 | Low |
| TM-WRK-02 | TB4 | T | Forged or malformed queue messages drive workers. | Zod-validated messages; queues writable only by our task roles. | T-107, T-006 | Low |
| TM-WRK-03 | TB5 | D | Third-party slowness or poison payloads stall queues. | Timeouts, dead-letter queues, per-host concurrency, alerts on stuck queues. The outbox-lag alarm is pending until #398 merges. | T-107, T-112 | Low |

### DSC: Discovery: board connectors, career-page crawler, URL resolver

| Id | Boundary | STRIDE | Threat | Control | Owner items | Residual |
|---|---|---|---|---|---|---|
| TM-DSC-01 | TB5 | I,E | SSRF via user-added company URLs or saved links reaches VPC, metadata service or internal hosts. | SSRF-safe fetcher: https only, port allowlist, DNS resolution pinned and checked against private/link-local/metadata ranges, manual redirects re-validated (the address policy refuses the 169.254.170.2 task-metadata address; Fargate has no EC2 instance metadata service). No egress proxy. | T-301, T-006 | Low |
| TM-DSC-02 | TB5 | T | Fake or malicious postings (scam jobs, phishing apply links) enter the feed. | Postings only from ATS boards and licensed sources; apply URLs must resolve to a known ATS host; ghost penalty in scoring; a deterministic scam score hides a posting from every feed and queues it for review (CO-16 part 2), and a user report hides it for that user and flags it for review at three established reporters (CO-16 part 1, CO-26). Not built: a reviewer console to clear an automatic flag (the clear function and scope exist), and per-title pay bands for the scam score. | T-301, T-307 | Medium |
| TM-DSC-03 | TB5 | D | Huge or decompression-bomb responses exhaust workers. | Response size and time caps, streaming parse with limits. | T-301 | Low |
| TM-DSC-04 | TB5 | R | Our crawler breaks site terms or robots rules, harming reputation and access. | robots.txt for crawls, per-host rate limits, terms flags per source, honest User-Agent with contact page, no LinkedIn/Indeed/Glassdoor. | T-301, T-304, T-305 | Low |

### LLM: LLM gateway and model/embedding/speech providers

| Id | Boundary | STRIDE | Threat | Control | Owner items | Residual |
|---|---|---|---|---|---|---|
| TM-LLM-01 | TB6 | T,E | Prompt injection in job descriptions, form labels, emails or web pages steers outputs (fake knockouts, hidden instructions to add claims, mis-classifying interview emails). | Untrusted text in delimited blocks; routes reading it have no tools and schema-only output; validators (provenance, numbers, enums); no route triggers a side effect; injection eval set per route. | T-106, T-113, T-401, T-502 | Medium |
| TM-LLM-02 | TB6 | I | S3 data or credentials sent to a model provider. | never_llm guard on register-flagged fields; routes declare input fields; tests feed every N column through every route. | T-106 | Low |
| TM-LLM-03 | TB6 | I | Provider retains or trains on user data. | Commercial API terms with no training; the Anthropic DPA signature and a zero data retention request are open for cole; subprocessor list; speech via Amazon Transcribe in our AWS account with AI-services data opt-out policy (ADR-0019). | T-001, T-510 | Low |
| TM-LLM-04 | TB6 | D | Cost exhaustion through loops, retries or abuse of LLM-backed routes. | Per-user and per-route budgets fail closed, rate limits, max tokens per route, alerts on burn. | T-106, T-112 | Low |
| TM-LLM-05 | TB6 | I | Shared response cache returns one user's personalised output to another. | Response cache only for routes whose input is public job text (no user fields); cache key includes route, prompt hash and input hash; per-user routes never cached across users. | T-106 | Low |
| TM-LLM-06 | TB6 | T | Poisoned embeddings or exemplars bias matching or intent mapping for everyone. | Global exemplars and mappings promoted only after review or k distinct users; per-user data never in global indexes. | T-205, T-308 | Medium |

### TLR: Tailoring, answer resolution and provenance validator

| Id | Boundary | STRIDE | Threat | Control | Owner items | Residual |
|---|---|---|---|---|---|---|
| TM-TLR-01 | TB6 | T | Fabricated claims or invented numbers reach an employer. | Provenance validator: every bullet cites fact ids and every number exists in a cited fact; human review in One-tap; golden-set evals. | T-401, T-404, T-113 | Low |
| TM-TLR-02 | TB6 | T | Risky questions (authorization, sponsorship, EEO, criminal, salary) answered by composition or a guess. | Risky intents resolve only to stored user-confirmed answers; otherwise needs-you; Auto lane impossible without them. | T-404, T-310 | Low |
| TM-TLR-03 | TB3 | T | Wrong field mapping puts an answer in the wrong field (e.g. salary into phone, 'yes' into a felony question). | Signature cache with confidence; >= 0.95 for Auto; S3/risky fields only with exact intent match; review screen shows every field. | T-405, T-412 | Medium |

### RUN: Auto-lane cloud runner (Playwright, isolated per attempt)

| Id | Boundary | STRIDE | Threat | Control | Owner items | Residual |
|---|---|---|---|---|---|---|
| TM-RUN-01 | TB5 | T,R | Submission to a real employer from dev, test or staging. | Real-employer guard: non-prod egress allowlist, Playwright route interception, SubmitGate refuses unless ENV=prod, guard not disableable by env var alone. | T-008, T-409 | Low |
| TM-RUN-02 | TB5 | E | Hostile page exploits the browser to escape the runner and reach other users' data. | One container per attempt, no AWS credentials, a scoped one-time token, read-only FS, its own VPC with a DNS firewall on the shared ATS domain list and a per-vendor SNI pin (CO-17): each vendor's runner subnet passes TLS only to that vendor's exact hosts plus the shared asset domains, the orchestrator and launcher refuse a target host on no vendor list (audited auto.launch_refused), and the browser narrows to the same hosts; no host network. The runner image (deploy/images/runner.Dockerfile, CO-17) ships the Chromium Playwright pins (a bump is the patch path), Trivy-gated at PR time and ECR-scan-gated at deploy, with no shell or package tools. Chromium runs without its own sandbox because Fargate has no unprivileged user namespaces, so the container is the boundary (read-only root, all capabilities dropped, uid 65532). The pin is per vendor, not per tenant (SNI cannot tell tenants apart on a shared ATS host). | T-409, T-006 | Medium |
| TM-RUN-03 | TB5 | T | Runner interacts with a CAPTCHA, bot challenge, email code or login wall, or tries to influence a check's score. | Challenge detectors classify every check (T-954, ADR-0034): passive (a badge, hidden frames, a hidden token field) or interactive (a visible widget or puzzle, an emailed code, a login wall, an unknown vendor); anything uncertain is interactive and aborts to needs-you, before or after the click, with no second click. A passive check is never touched, only passed through SubmitGate when the system's T-959 switch is on (closed by default, a throw counts as closed). The extension fills past a passive check without touching it, with the same input events as on a form without one, and a person presses Submit; any other check stops the fill, also when it appears while filling (T-889). No code reads, sets, waits on or replays a token (Semgrep challenge-token); no solvers, stealth, fingerprint or human-movement packages (Semgrep banned-packages); real User-Agent. | T-405, T-409, T-954, T-889 | Low |
| TM-RUN-04 | TB5 | I | Traces and screenshots capture self-ID answers in clear. | Playwright mask for S3 fields; 30-day lifecycle on the traces bucket. The runner writes no traces or screenshots today, so the DEK-encrypted trace store is not exercised yet. | T-405, T-109 | Low |
| TM-RUN-05 | TB4 | T,E | A forged pilot record, a seed or a stale deploy opens automatic sending on a hiring system to everyone. | T-959: send_routes and the pilot evidence tables have no grant to any app, worker or ops role; only migrator-owned definers write them, behind a staff session with ops_switch and a trace id, each pinning the app.send_pilot gate; widening to everyone needs the computed record (census, 20 ok runs of the current owner since the last close with the email confirmation, a review of the deployed commit); a deploy with no DEPLOY_COMMIT_SHA clears the commit; an owner change closes owner routes; a grep test and a fresh-migrate test keep seeds at nobody. | T-959 | Low |
| TM-RUN-06 | TB4 | D,R | An open send route is held because its daily health check stopped, and nobody learns that automatic sending has silently ended; or the read view of the routes leaks who the pilot owner is or what was sent. | T-959 part 3: the ops snapshot reads one number through app_send_route_hold_hours (scope ops_metrics, migrator-owned, every gate pinned) and the send-route-held alarm fires after a day; a hold writes nothing and no role but the migrator can lift it by hand. support_send_routes is read only, for an active administrator, and returns counts, dates, enums and the deployed commit: whether an owner is set, never a user, attempt or answer; the admin page has no form and gate.ts routes reads an exported file only. | T-959 | Low |

### INB: Inbox worker (Gmail OAuth, push, classifier) and mail received on our own domain (T-1013)

| Id | Boundary | STRIDE | Threat | Control | Owner items | Residual |
|---|---|---|---|---|---|---|
| TM-INB-01 | TB7 | I | Gmail refresh tokens stolen from the DB or logs give full mailbox access. | Tokens encrypted with a dedicated KMS key, sealed by the API (Encrypt only) and opened only by the Gmail-only workers role (sync, undo, disconnect) and the privacy workers (revoke on deletion), under the token context (CO-18); the general workers that crawl, fill ATS forms and parse resumes hold no statement on the key; a CredentialsKeyOtherCaller alarm pages on any other Decrypt; never logged; revoke on disconnect. | T-504, T-104 | Low |
| TM-INB-02 | TB7 | I | Email bodies or subjects persisted (DB, logs, traces, LLM ledger, error reports). | Process in memory; store hashes and categories only; test asserts no body text in any sink. Sentry is not integrated yet. | T-504, T-105 | Low |
| TM-INB-03 | TB7 | T | An interview or assessment email is archived or mislabelled and the user misses it. | Interview/assessment never leave the inbox; low confidence leaves mail untouched; dry-run first; undo; 0-false-negative eval gate. | T-502, T-504 | Medium |
| TM-INB-04 | TB7 | E | Crafted email instructs the classifier or downstream agents to act (indirect prompt injection). | Classifier has no tools and enum output; email-derived data never starts an agent action without user approval. | T-502, T-607 | Low |
| TM-INB-05 | TB7 | T | Verification codes or password-reset emails are archived, hiding account-security signals. | Verification-code category is never actioned. | T-502, T-504 | Low |
| TM-INB-06 | TB8 | S | Forged Pub/Sub push triggers syncs for arbitrary users. | Verify Pub/Sub OIDC token audience/issuer; map by history id + stored email only. | T-504 | Low |
| TM-INB-09 | TB18 | S,I | The mail domain lapses or its DNS is taken over, and someone else receives employers' replies to our users. | Planned (T-1014, design section 9): Route 53 registration for the longest term with renewal and transfer lock, an organization policy against deleting the domain or zone, DNSSEC, an alarm 13 months before the end, and a test message every 15 minutes through the real MX record. | T-1013, T-1014 | Low |
| TM-INB-10 | TB18 | S,T,D | An address is guessed or passed on, and a stranger forges an outcome or floods the person. | Planned (T-1014, sections 4 and 7): 40 random bits behind a name for the public address and 130 for the private one, no answer to an unknown address, addresses never reissued (keyed hash kept); an outcome needs an authenticated hiring-system sender, the person's own address in To or Cc (so a signed message sent on to someone else moves nothing) and exactly one application, can be undone and never starts a send; limits per person and sender hold unauthenticated mail and never switch an address off. | T-1013, T-1014 | Medium |
| TM-INB-11 | TB18 | T,E | A hostile message attacks the parser, the sorter's model or the page that shows it. | Planned (T-1014, T-1015): parsing in plain JavaScript in a limited child process with caps on parts, depth and size; links and attachments never opened; the sorter's role cannot send, crawl or open Gmail tokens; the model has no tools and an enum answer; the page shows plain text without live links or remote content. | T-1014, T-1015 | Medium |
| TM-INB-12 | TB18 | I | A forwarding rule that is too wide sends us a person's whole mailbox. | Planned (T-1014, T-1017, sections 3.1 and 7): a gate that sees headers only drops mail not addressed to the person's +jobs address before it is stored, and stops this way altogether when it cannot decide; many drops that provably came from their own mailbox pause the address and tell them; the set-up proves the rule with a test message. | T-1014, T-1017 | Medium |
| TM-INB-13 | TB18 | D | A mail loop, or forwards that get us listed, stop forwarding for everyone; or a forward lends our name to a stranger's message. | Planned (T-1016, sections 3.4 and 9): a keyed mark on every forward, no forwards to our own domains, 20 messages an hour for each sender, nothing marked as spam forwarded except from authenticated hiring systems and the person's employers or on the person's request, no virus ever, released mail counted apart in the alarms, strangers' domains in the notice not clickable and marked not verified, own subdomain and SES tenant, the authenticated domain shown beside every sender name and our own name never allowed in it, a second domain in reserve, alarms below AWS's limits; every message stays readable in the app. | T-1016, T-1015 | Medium |
| TM-INB-14 | TB18 | D | An employer's reply is lost or late with us, and the person misses an interview. | Planned (T-1014 to T-1016, sections 3 and 10): forwarded unsorted when sorting takes over 5 minutes, deleted only on SES's delivery report, retries and a notice after the second failure, held mail deleted only 7 days after the person was told of it (section 3.5), dead-letter queues and an age alarm that page, and the test message that covers the whole path. | T-1014, T-1015, T-1016 | Medium |
| TM-INB-15 | TB18 | I | Received mail is read by staff, through a stolen login or session, or in a log. | Planned (T-1014, section 5): own bucket and KMS key, raw mail deleted once sorted or forwarded and after 7 days at most; a readable copy without attachments for 7 days in the same bucket, outside database backups, under a key for each message that the worker cannot open; no staff route; logs hold enums and counts; planted-value test over every sink. | T-1014 | Medium |
| TM-INB-16 | TB18 | I,E | A password reset or sign-in code reaches us and is used, shown or logged. | Planned (T-1014, T-1017, sections 3.3, 4.2 and 8): forms with an account and resumes always carry the plain address; the code rule runs first, keeps no text, never reaches a model and forwards at once; the one exception, Gmail's own forwarding confirmation, waits for the owner's yes and is shown once to the person who started the set-up. | T-1014, T-1017 | Low |

### FIL: File storage, upload scanning and signed URLs (S3)

| Id | Boundary | STRIDE | Threat | Control | Owner items | Residual |
|---|---|---|---|---|---|---|
| TM-FIL-01 | TB2 | T,E | Malicious resume (malware, parser exploit, zip bomb, polyglot) compromises the parser or other users. | Magic-byte sniffing, size and unpacked-size limits, malware scan before use, parsing in a sandbox with no network and no credentials. | T-109, T-203 | Medium |
| TM-FIL-02 | TB2 | I | Guessable or leaked object URLs expose resumes or exports. | Private buckets, user-namespaced keys, signed URLs (<= 10 min) issued after an ownership check, separate download hostname. | T-109, T-104 | Low |
| TM-FIL-03 | TB2 | T | Uploaded HTML/SVG served inline runs script in our origin. | SVG/HTML rejected; downloads as attachment from a separate origin with nosniff. | T-109 | Low |

### KEY: KMS, per-user DEKs and the crypto package

| Id | Boundary | STRIDE | Threat | Control | Owner items | Residual |
|---|---|---|---|---|---|---|
| TM-KEY-01 | TB4 | I | Ciphertext swapped between rows or users to make the app decrypt the wrong value. | Row id and column name as AES-GCM associated data. | T-104 | Low |
| TM-KEY-02 | TB4 | E | Over-broad KMS permissions let any service decrypt any user's DEK. | KMS key policies per role with encryption context = user id; only services that need S3 plaintext may Decrypt; CloudTrail on Decrypt. | T-104, T-006 | Medium |
| TM-KEY-03 | TB4 | I | Deleted user's data recoverable from backups. | Crypto-shred: destroy the wrapped DEK; backups hold only ciphertext. | T-104, T-210 | Low |

### AUT: Managed auth provider integration and extension pairing

| Id | Boundary | STRIDE | Threat | Control | Owner items | Residual |
|---|---|---|---|---|---|---|
| TM-AUT-01 | TB2 | S | Account takeover via phishing, credential stuffing or magic-link interception. | Passkeys first; no passwords; provider bot protection (WorkOS tenant settings, unverified until auth-staging runs); rate limits; step-up for sensitive actions. Not built: new-device notice (T-510 follow-up). | T-103 | Medium |
| TM-AUT-02 | TB2 | S | Account linking confusion: Google sign-in merges into another user's email account. | Link only on provider-verified email; explicit user confirmation for linking; sub is the identity key. | T-103 | Low |
| TM-AUT-03 | TB2 | R | User disputes enabling Auto or approving an agent send. | Step-up MFA and an audit event for each such action; agent approvals and Auto grant and revoke events record the web session id. | T-103, T-105 | Low |

### BIL: Billing (Stripe webhooks, entitlements)

| Id | Boundary | STRIDE | Threat | Control | Owner items | Residual |
|---|---|---|---|---|---|---|
| TM-BIL-01 | TB8 | T | Replayed or out-of-order Stripe events grant a plan or caps for free. | Signature verification, event id idempotency table, entitlement recomputed from Stripe state. | T-508 | Low |
| TM-BIL-02 | TB2 | E | Client-side tampering bypasses plan limits. | Entitlements and caps enforced server-side only. | T-508, T-311 | Low |

### AGT: Agents runner, drafts and outreach contacts

| Id | Boundary | STRIDE | Threat | Control | Owner items | Residual |
|---|---|---|---|---|---|---|
| TM-AGT-01 | TB6 | E | An agent sends, posts or emails without approval (excessive agency). | Every external effect is a pending agent_action; per-action approval with step-up; kill switch; weekly caps; no send scopes without approval. | T-607 | Low |
| TM-AGT-02 | TB5 | I | Outreach contacts (third-party personal data) leak across users or get bulk-harvested. | Contacts are per-user with RLS; no cross-user sharing; no bulk export; suppression list honoured globally. | T-604 | Low |

### COA: Interview coach and voice practice

| Id | Boundary | STRIDE | Threat | Control | Owner items | Residual |
|---|---|---|---|---|---|---|
| TM-COA-01 | TB6 | I | Voice audio retained beyond 24 hours or used for training by the provider. | Lifecycle + deletion job with clock-controlled test; AWS AI-services opt-out policy so audio is not used for service improvement (ADR-0019); mic consent. | T-602, T-001 | Low |
| TM-COA-02 | TB5 | T | Company brief cites fabricated or malicious sources. | Every claim cites a fetched public source; fetched via the SSRF-safe fetcher. | T-601, T-301 | Low |

### ADM: Support console and staff access

| Id | Boundary | STRIDE | Threat | Control | Owner items | Residual |
|---|---|---|---|---|---|---|
| TM-ADM-01 | TB10 | E,I | Insider or compromised staff account reads user data. | No standing access; user-granted time-boxed scopes; S3 never viewable; every view audited and visible to the user; staff MFA (hardware keys). | T-512 | Medium |

### OBS: Logs, traces, audit trail, error tracking

| Id | Boundary | STRIDE | Threat | Control | Owner items | Residual |
|---|---|---|---|---|---|---|
| TM-OBS-01 | TB4 | I | PII or secrets written to logs, traces or error reports. | Classification-driven redaction in the logger; test that S3 values never appear in log output. Sentry is not integrated yet. | T-105, T-112 | Low |
| TM-OBS-02 | TB4 | R | Audit trail tampered with to hide misuse. | Append-only table (triggers stop every role, the owner included); audit_events live in Postgres only, so a DB superuser could rewrite them; CloudTrail (Object Lock) and pgaudit DDL and role logging are the tamper-evident record. Shipping audit_events to Object Lock is a T-510 follow-up. | T-105, T-112 | Low |
| TM-OBS-03 | TB4 | T | Log injection forges entries. | Structured JSON logging; values encoded; no string-concatenated messages. | T-105 | Low |
| TM-OBS-04 | TB12 | I | Client telemetry from the phone carries user data. | Closed event schema with no free strings, checked by a schema-walker test; no user link (T-936 D2); no message or name in stacks (D4). | T-936 | Low |
| TM-OBS-05 | TB12 | T,D | The client events route is used to poison health metrics. | Mobile audience only, per-user rate class, bounded batches and attributes, the minimum-session guard on alarms; traceparent format-checked and used for correlation only (T-936). | T-936 | Low |

### SUP: Source, CI/CD and supply chain

| Id | Boundary | STRIDE | Threat | Control | Owner items | Residual |
|---|---|---|---|---|---|---|
| TM-SUP-01 | TB9 | E | Long-lived cloud keys in CI or the repo leak. | GitHub OIDC to AWS; gitleaks pre-commit and CI; Secrets Manager. | T-003, T-006 | Low |
| TM-SUP-02 | TB9 | T | Compromised dependency or GitHub Action. | Frozen lockfile, osv-scanner, actions pinned by SHA, SBOM, review on dependency PRs, provenance attestations. | T-003 | Medium |
| TM-SUP-03 | TB9 | E | A PR from a fork or a compromised session deploys to prod. | Deploy role trust bound to main branch + environment protection; CODEOWNERS. Required reviews are 0 under D-22 and branch protection is applied by hand until cole raises them before the first prod deploy. | T-003, T-006 | Low |

### SIT: Generated portfolio sites (public)

| Id | Boundary | STRIDE | Threat | Control | Owner items | Residual |
|---|---|---|---|---|---|---|
| TM-SIT-01 | TB11 | T,E | Generated sites host phishing or script that reaches the app origin. | Fixed themes from structured fields only; no user HTML/JS; separate registrable domain (not verifiable until the T-605b publisher is built); CSP; link scanning; takedown runbook. | T-605, T-006 | Low |
| TM-SIT-02 | TB11 | I | Private facts published by mistake. | Only facts marked is_public; preview before publish; unpublish anytime. | T-605 | Low |

### APP: Mobile app (React Native, Expo) on the user's phone: session, secure store, device key, screens

| Id | Boundary | STRIDE | Threat | Control | Owner items | Residual |
|---|---|---|---|---|---|---|
| TM-APP-01 | TB13 | I | A lost, stolen or shared unlocked phone shows S2 or S3 data, or keeps a live session. | Optional app lock that clears the in-memory cache (T-911 R10); S3 masked by default and re-masked after 2 minutes or on background (R6); step-up for reveal, export, approve and Auto (T-913); revoke this or any device from web or the phone (T-931); refresh 30 days idle, 180 absolute. | T-911, T-913, T-931, T-901 | Low |
| TM-APP-02 | TB13 | I | A backup or forensic image of a locked phone yields server data or tokens. | Server data in memory only, NSURLCache disk capacity 0 (R1); secrets in the secure store, WHEN_UNLOCKED_THIS_DEVICE_ONLY, never in a backup (R2); allowBackup false and Application Support excluded (R8). | T-911, T-910 | Low |
| TM-APP-03 | TB13 | I | Another app, or someone looking on, gets our data through the clipboard, screen capture, the app-switcher snapshot or keyboard learning. | Cover the app switcher (R4); FLAG_SECURE and capture masking for S2 answer-bank and S3 values (R5); opt-in, expiring, local-only clipboard with no preview (R7); SensitiveInput turns off autocorrect and autofill (R11); lint bans direct clipboard and storage access. | T-911, T-923 | Low |
| TM-APP-04 | TB12 | S | A refresh token copied from a phone (backup, malware dump) is replayed from another device. | Refresh needs a DPoP proof from the non-exportable hardware key (T-901 T2b, T-911 R3); rotation with reuse detection that revokes the pairing; 30/180-day limits; device-list revoke and the new-device notice. | T-901, T-910, T-911 | Low |
| TM-APP-05 | TB14 | S,I | Link hijacking: another app claims our return link and receives a pairing code, a step-up result or a Gmail return. | Claimed HTTPS App Links and Universal Links only, no custom schemes; per-environment association files (T-902); exact redirect allowlist; PKCE verifier and state made on the device, so an intercepted code cannot be exchanged; the return carries only the code and state. | T-901, T-902, T-910 | Low |
| TM-APP-06 | TB13 | T,E | A crafted link from an email, a web page or another app makes the app write data or open an attacker-chosen view. | Links only open screens, never write (T-915 AC); ids validated as UUIDs; unknown paths open Today; unsubscribe and opt-out links stay in the browser. | T-915 | Low |
| TM-APP-07 | TB12 | I | TLS interception on a phone by a CA in the system store (compromised, coerced or enterprise-installed). | System CAs only, user CAs ignored, no cleartext, ATS defaults (R9); HSTS on the API; device-bound refresh, so a captured token alone is useless. No pinning at launch (MD-11). | T-911 | Low |
| TM-APP-08 | TB13 | E,I | Malware with root or jailbreak on an unlocked phone reads app memory or uses the device key in place. | Memory-only data (R1); non-exportable key (R3); 15-minute access tokens; device-list revoke. Cannot be closed without attestation, which is later hardening (T-911 section 3). | T-911, T-901 | Low |
| TM-APP-09 | TB12 | T,E | A tampered or repackaged app, or a script posing as the app, calls the API outside the app's rules. | The API is the authority: every rule, cap and approval is enforced server side and the app holds no secret (ADR-0029 point 6); routes opt in to the mobile audience one by one (T-906); minimum-version switch (T-914); store signing (T-939). No attestation at launch (MD-11). | T-906, T-914, T-939 | Low |
| TM-APP-10 | TB13 | I | Logs or crash output on the phone carry tokens or user data. | log.ts takes ids, enums and error class names only, scrubbed by scrubString; console stripped from release builds and no-console lint; no crash SDK (R12, MD-09); T-910's test scans logs, navigation state and storage for tokens. | T-911, T-910 | Low |
| TM-APP-11 | TB13 | I | Practice audio is left on the phone. | One owner and one directory; deletion on every exit path, consent withdrawal and sign-out stop the recorder first; a sweep at launch; complete file protection on iOS; excluded from backup; no background recording (T-928 D6). A forensic image taken during the seconds a file exists could hold one answer. | T-928 | Low |
| TM-APP-12 | TB14 | S | A fresh web session on a shared or hijacked browser pairs an attacker's phone. | Pairing needs a sign-in no older than 300 s; new-device notice; step-up still required on sensitive routes; device-list revoke (T-901). | T-901, T-902 | Low |
| TM-APP-13 | TB14 | S,E | A Gmail connection started on one phone is completed with another person's consent (CSRF in either direction). | __Host- flow cookie bound to the state by hash; stash bound to the pairing and a verifier; single-use, short-lived state; mobile-audience ticket stored as an HMAC and redeemed atomically; the AB-06 mailbox-owner check (T-926 D1 to D3). | T-926 | Low |
| TM-APP-14 | TB12 | E | An old build with a known flaw keeps running after a fix. | mobile.min_version per platform, read through a short cache and failing closed, with a 426 update page (T-914); no over-the-air updates (MD-07). | T-914 | Low |
| TM-APP-15 | TB13 | I,E | An in-app web view loads an employer or sign-in page, exposing cookies or letting page script reach the app. | No WebView anywhere (lint rule); sign-in and step-up in ASWebAuthenticationSession or Custom Tabs; employer pages open in the system browser. | T-903, T-910, T-920 | Low |

### PSH: Native push: device tokens and the APNs and FCM senders

| Id | Boundary | STRIDE | Threat | Control | Owner items | Residual |
|---|---|---|---|---|---|---|
| TM-PSH-01 | TB4 | I | Device tokens leak from the database. | Tokens sealed under the notify key with a keyed hash for lookup; a token alone sends only a text-free notice to that phone; providers can rotate it; workers-only secrets (T-934). | T-934 | Low |
| TM-PSH-02 | TB15 | I | Notification content leaks to Apple or Google, or onto a locked screen. | Payloads carry a loc-key, the kind and the notification id only; the app fetches details with its token (T-934 D4, T-911 R13); the app registers native tokens only and never uses Expo's push service (MD-09). | T-934, T-935 | Low |
| TM-PSH-03 | TB4 | S,T | A phone handed to another account keeps a push token on the old user's pairing, so one user's notices reach another person. | Definer app_push_claim_native_token moves the token by hash behind a pinned gate, EXECUTE granted to the register route's role only; pairing_id ON DELETE CASCADE and every revoke path deletes the push row in the same transaction; the loader joins the live pairing (T-934 section 4). | T-934 | Low |
| TM-PSH-04 | TB15 | S,E | The APNs or FCM sending credential leaks and lets an attacker push to our users. | FCM through Workload Identity Federation from the workers' role, with no stored Google key; the APNs .p8 in Secrets Manager readable by the workers only, with an other-caller alarm; a forged notice carries only a fixed loc-key and opens a screen through the API. | T-934 | Low |

### MRL: Mobile build, signing and store release (GitHub Actions, App Store Connect, Google Play)

| Id | Boundary | STRIDE | Threat | Control | Owner items | Residual |
|---|---|---|---|---|---|---|
| TM-MRL-01 | TB16 | E,I | A compromised dependency steals signing keys during the build. | Unsigned build with no secrets (T-939 D4); signing in a job that runs no project code (D5); locked native dependencies (D13); harden-runner egress block on Ubuntu jobs; keychain and key files in RUNNER_TEMP, mode 600, removed in always(). | T-939 | Low |
| TM-MRL-02 | TB16 | T | A malicious or mistaken build is promoted to the stores. | Protected mobile-v* tags (D1); a green-main check that fetches origin/main itself (D2); two separate human approvals; promote by reference with a hash check (D10); the minimum-version switch as recall (T-914). | T-939, T-914 | Low |
| TM-MRL-03 | TB16 | S,E | A store account or store API key is taken over and used to ship a malicious update or pull the app. | Company store accounts (MD-03) with hardware security keys on every member, a cole-only step listed by the mobile launch gate; the Apple API key holds App Manager at most; the Play principal is Workload Identity scoped to the two release environments on refs/tags/mobile-v*, with no stored key (T-939). Medium until the accounts exist and the 2FA step is recorded. | T-939, T-943 | Medium |

### POL: Lane policy and the terms register: what each application site's terms allow, and who confirmed it

| Id | Boundary | STRIDE | Threat | Control | Owner items | Residual |
|---|---|---|---|---|---|---|
| TM-POL-01 | TB10 | S,E,T | A build session, or a staff member without the right, marks a site's terms as allowing automatic sending. | The register is code, but an entry resolves to automatic sending only while a person who holds terms_confirmer has confirmed its exact content hash; a confirmation is written only by the admin console after a security-key step-up, and the person's id comes from the staff session. Any edit to an entry changes its hash and voids the confirmation. The API and workers read confirmations through one function that drops a row whose confirmer is disabled or has lost the grant. Granting needs an admin and is audited (terms.grant, terms.confirm, terms.withdraw). | T-953 | Low |
| TM-POL-02 | TB5 | T,R | A site's terms change and we keep sending automatically. | A weekly watcher hashes each register terms page and opens a task when it changes, is unreachable for three runs, or its re-read date is 30 days away; the 180-day re-read limit expires an entry on its own and an expired entry is one click. The watcher never edits an entry or a confirmation. Residual: up to a week between a change and its task, and the time until a person acts on it. | T-953 | Medium |

### EMP: Employer surface: the employer web app (apps/employer), the employer API process and the autopilot_employer database role

| Id | Boundary | STRIDE | Threat | Control | Owner items | Residual |
|---|---|---|---|---|---|---|
| TM-EMP-01 | TB4 | I,E | A fake or curious employer reads candidate data: resumes, applications, inbox mail, fit scores or self-ID. | The employer role holds no grant on any candidate table, sequence or definer (T-965 D4, AC 1 catalogue test); candidate-shared copies are read only through audited SECURITY DEFINER functions that refuse an unverified organisation (D9, D12); organisation creation and invitations are rate limited and fail closed when the shared store is down. | T-965, T-966, T-969 | Low |
| TM-EMP-02 | TB17 | I,E | One organisation reads or changes another organisation's members, invitations or audit trail. | RLS by app_current_employer_org(), which returns the organisation only while a live membership exists; membership checked in the same transaction on every request; RESTRICTIVE owner-only policies for member, role, rename and invitation writes; a missing and a foreign row both answer 404 (T-965 D5, part 2). | T-965 | Low |
| TM-EMP-03 | TB17 | S,E | An employer session is used on a candidate route, or a candidate session on an employer route. | Single-audience route table checked by defineContract and at boot; a separate API process that registers only employer routes and connects as autopilot_employer_login; separate origin and __Host-ape_* cookies with their own derived keys; the employer web app forwards only employer cookies (T-965 D1, D2, D6). | T-965 | Low |
| TM-EMP-04 | TB17 | S,I | A person who is both a candidate and a recruiter is linked across the two sides, or signed in to one through the other. | A separate WorkOS client and employer_users row with no key to any candidate table; sign-in upserts on the provider subject, never on email; employer responses never carry a candidate id (T-965 D3). | T-965 | Low |
| TM-EMP-05 | TB17 | S,E | An invitation is forwarded, replayed or guessed to join an organisation. | 32 random bytes shown once to the owner, stored as SHA-256, single use, 7-day expiry, accepted only by a signed-in employer whose verified email matches; one answer for unknown, expired and used codes; the code is pasted into a form, never put in a URL (T-965 D8, part 3). | T-965 | Low |
| TM-EMP-06 | TB17 | E | A removed or disabled employer keeps access through an open session. | Membership and account status re-checked on every request; a disabled account signs in to nothing; idle and absolute session limits (T-965 part 2). | T-965 | Low |
| TM-EMP-07 | TB17 | T,I | XSS or CSRF in the employer web app, for example through an organisation or member name. | React escaping and the eslint ban on dangerouslySetInnerHTML (render tests escape names); nonce CSP with connect-src 'self', frame-ancestors 'none', no-referrer and no-store; CSRF token bound to the session on every write, POST-only same-origin sign-out (T-965 parts 2 and 3). | T-965 | Low |
| TM-EMP-08 | TB17 | E | Employer code imports candidate code, so a later change in a shared module leaks candidate data to the employer side. | Boundary rules: apps/employer imports only the employer contracts entry, and employer API handlers import no candidate module, each with a self-test; a closure test pins what the employer contracts reach (T-965 D11, part 3). | T-965 | Low |
| TM-EMP-09 | TB17 | I,T | An application reaches the wrong organisation, reaches a real employer from staging, stays readable after the candidate withdrew, or tells the employer when and how it was sent. | app_deliver_in_app is the only writer: it needs a start_submit written in the same transaction, a listed job with that form version live, a verified organisation, and a test organisation outside prod, with no recorded environment read as not prod (T-969 D9, D10, conditions 1, 10, 11). One copy per application; the copy holds no user id or application id. Withdrawal, application deletion and account deletion close the copy in the same transaction. Copy ids are random and the employer sees a date only (D14). | T-969 | Low |

### GST: Visitors without an account: the start chat's cookie, facts, limits and AI budget (T-863)

| Id | Boundary | STRIDE | Threat | Control | Owner items | Residual |
|---|---|---|---|---|---|---|
| TM-GST-01 | TB4 | I,T | One visitor without an account reads or changes what another one said. | Three separate random values: the cookie token, the guest id it leads to and the key that encrypts the facts (docs/design/T-863.md D1); the autopilot_guest role holds one table, RLS lets it touch only the row of its own guest id, and no user role, worker or definer reads the facts (D3, catalog test). | T-863 | Low |
| TM-GST-02 | TB4 | I | A visitor's facts come back out of a backup, a snapshot or a restored database. | The key lives only in the shared key store, never in Postgres, S3 or a log, so a backup holds text nobody can open; the restore command deletes every visitor's row and file before traffic (D1, D10). | T-863 | Low |
| TM-GST-03 | TB2 | D | Anonymous traffic spends the model budget, or the share that people with accounts depend on. | One daily pot for all visitors that is smaller than the total and reserved before the call, their own concurrency limit, and per-visitor and per-address limits that fail closed (D6, D7). | T-863, T-874 | Medium |
| TM-GST-04 | TB2 | D,E | Limits are reset by dropping the cookie, clearing the facts or changing address. | Every limit is counted for the visitor and for the network address, and clearing the facts resets neither; many addresses at once still meet the shared pot (D7, D8). | T-863, T-874 | Medium |
| TM-GST-05 | TB2 | I | A visitor types a special category fact and it reaches a model, a log or a table. | The S3 screen runs before anything is sent, stored or logged, and a hit is dropped with a fixed reply (T-864); field rules for guest words in the logger; the screen misses some phrasings, measured on a fresh set, so T-866 sends only words it can place (T-863 section 3, D11). | T-863, T-864, T-866 | Medium |
| TM-GST-06 | TB4 | E | The visitor role becomes a way into the other tables. | autopilot_guest is NOLOGIN, holds no other table, sequence or function that runs as its owner, and has no policy elsewhere; a catalog test pins its grants, the holders of its table and every policy on it (D3). | T-863 | Low |
| TM-GST-07 | TB4 | S,T,I | What one person said in a browser ends up in the account of the next person who signs in there. | Sign-in only offers it, to the one session that began with the same visitor's cookie; the person sees every fact and the account it goes to before anything is written, and what changed since is refused; one transaction removes the visitor and writes the profile; eligibility answers need a yes of their own (docs/design/T-869.md D1 to D5). | T-869 | Low |

### STRIDE coverage

| Component | S | T | R | I | D | E |
|---|---|---|---|---|---|---|
| WEB | 1 | 2 | · | 3 | · | 1 |
| EXT | 3 | 6 | 1 | 2 | 1 | 2 |
| API | 1 | 2 | · | 3 | 1 | 1 |
| DB | · | 2 | · | 3 | · | 2 |
| WRK | · | 2 | 1 | · | 1 | · |
| DSC | · | 1 | 1 | 1 | 1 | 1 |
| LLM | · | 2 | · | 3 | 1 | 1 |
| TLR | · | 3 | · | · | · | · |
| RUN | · | 3 | 2 | 1 | 1 | 2 |
| INB | 3 | 4 | · | 6 | 3 | 3 |
| FIL | · | 2 | · | 1 | · | 1 |
| KEY | · | · | · | 2 | · | 1 |
| AUT | 2 | · | 1 | · | · | · |
| BIL | · | 1 | · | · | · | 1 |
| AGT | · | · | · | 1 | · | 1 |
| COA | · | 1 | · | 1 | · | · |
| ADM | · | · | · | 1 | · | 1 |
| OBS | · | 2 | 1 | 2 | 1 | · |
| SUP | · | 1 | · | · | · | 2 |
| SIT | · | 1 | · | 1 | · | 1 |
| APP | 4 | 2 | · | 9 | · | 6 |
| PSH | 2 | 1 | · | 2 | · | 1 |
| MRL | 1 | 1 | · | 1 | · | 2 |
| POL | 1 | 2 | 1 | · | · | 1 |
| EMP | 3 | 2 | · | 5 | · | 6 |
| GST | 1 | 2 | · | 4 | 2 | 2 |
<!-- END GENERATED: threats -->

## 6. LLM-specific threats (OWASP Top 10 for LLM Applications 2025)

| OWASP LLM 2025                         | Where it applies                                                     | Threats                         | Main controls                                                                                   | Items                      |
| -------------------------------------- | -------------------------------------------------------------------- | ------------------------------- | ----------------------------------------------------------------------------------------------- | -------------------------- |
| LLM01 Prompt injection                 | Job descriptions, form labels, emails, company pages, user free text | TM-LLM-01, TM-INB-04, AB-10     | Delimited untrusted blocks, tool-less schema-only routes, validators, injection eval sets       | T-106, T-113, T-401, T-502 |
| LLM02 Sensitive information disclosure | Prompts carrying profile data; shared caches                         | TM-LLM-02, TM-LLM-05            | `never_llm` guard from the register, declared route inputs, cross-user cache only for S0 inputs | T-106                      |
| LLM03 Supply chain                     | Model SDK, prompt files, eval datasets                               | TM-SUP-02                       | SDK only in the gateway, pinned deps, prompt files hashed and reviewed                          | T-003, T-106               |
| LLM04 Data and model poisoning         | Shared intent exemplars, field mappings, embeddings                  | TM-LLM-06, AB-16                | Review or k-distinct-user promotion; per-user data never in global indexes                      | T-205, T-405, T-308        |
| LLM05 Improper output handling         | Tailored bullets, answers, filter XML, Markdown                      | TM-TLR-01, TM-WEB-01            | Zod output schemas, provenance and number validators, escaping on render                        | T-401, T-404, T-110        |
| LLM06 Excessive agency                 | Agents, Auto runner, inbox actions                                   | TM-AGT-01, TM-RUN-01, TM-INB-03 | No route has side effects; per-action approval; SubmitGate; label/archive only with undo        | T-607, T-405, T-504        |
| LLM07 System prompt leakage            | Prompts                                                              | —                               | Prompts hold no secrets or user data from other users; leakage is low impact by design          | T-106                      |
| LLM08 Vector and embedding weaknesses  | pgvector indexes                                                     | TM-LLM-06, TM-DB-01             | Job vectors are S0; fact vectors are S1 under RLS; no cross-user vector search over user data   | T-308, T-101               |
| LLM09 Misinformation                   | Fit explanations, company briefs, strategy narrative                 | TM-TLR-01, TM-COA-02            | Cited sources, numbers checked against computed stats, human review                             | T-401, T-507, T-601        |
| LLM10 Unbounded consumption            | Every LLM-backed route, speech                                       | TM-LLM-04, AB-10                | Per-user and per-route budgets that fail closed, rate limits, max tokens                        | T-106, T-112               |

## 7. Resource-intensive functions and business limits

ASVS V2.1.3 and V15.1.3. Numbers are starting values; T-311 and T-508 own them and may tune them through config, but the hard ceilings change only by ADR.

| Function                                         | Cost driver                        | Limit                                                                                                                           | Owner        |
| ------------------------------------------------ | ---------------------------------- | ------------------------------------------------------------------------------------------------------------------------------- | ------------ |
| Applications submitted (all lanes, all profiles) | Employer goodwill, LLM spend       | **Hard ceiling per user: 25 per day, 100 per week** (plan caps sit below it); same company once per 7 days; fit-threshold floor | T-311, T-202 |
| Auto-lane attempts                               | Browser compute, employer goodwill | Off by default; per-board and per-user daily limits; stop on any challenge                                                      | T-409        |
| Tailoring and free-text answers                  | LLM tokens                         | < $0.05 per application; per-user daily budget fails closed                                                                     | T-106, T-401 |
| Job enrichment                                   | LLM tokens                         | Once per job version, shared across users; batch API for non-urgent                                                             | T-306        |
| Resume parsing                                   | CPU, LLM                           | 10 uploads per user per day; 10 MB; sandbox time limit                                                                          | T-109, T-203 |
| Crawling and board refresh                       | Third-party load                   | ≤ 2 requests/s per host globally; robots.txt; ETag                                                                              | T-301        |
| Voice practice                                   | Speech-to-text minutes             | Per-user daily minutes budget                                                                                                   | T-602        |
| Outreach and follow-ups                          | Recipients' inboxes                | Weekly send cap per user; one message per contact per 30 days                                                                   | T-604, T-603 |
| Data export                                      | DB and S3 load                     | 1 per user per day, step-up required                                                                                            | T-210        |
| Auth endpoints                                   | Abuse                              | Provider limits plus per-IP limits on magic-link requests                                                                       | T-103        |

## 8. Highest residual risks

Threats still rated **Medium** after their controls, where review effort should go first: TM-EXT-01 and TM-EXT-02 (hostile ATS pages talking to the extension and field injection), TM-EXT-04 (extension supply chain), TM-API-03 (DoS), TM-DB-04 (worker system scope), TM-DSC-02 (scam postings), TM-LLM-01 (prompt injection), TM-LLM-06 (poisoning shared mappings), TM-TLR-03 (wrong field mapping), TM-RUN-02 (browser escape in the runner), TM-INB-01 (Gmail token theft), TM-INB-03 (missed interview email), TM-FIL-01 (malicious uploads), TM-KEY-02 (over-broad KMS), TM-AUT-01 (account takeover), TM-ADM-01 (insider), TM-SUP-02 (dependency compromise), TM-MRL-03 (store account takeover, Medium until the store accounts exist with hardware-key sign-in). None is rated High.

## 9. Assumptions

1. The managed auth provider, AWS, Anthropic, Voyage, Stripe, Google and the speech provider meet their published security and data terms (verified as subprocessors in T-001 and T-510).
2. The user's own device, browser and phone are not compromised (root or jailbreak malware on an unlocked phone is TM-APP-08, accepted at Low); we limit what a compromised browser can do (short-lived extension tokens, step-up for sensitive actions) but cannot prevent it.
3. ATS forms are public pages; filling them in the user's own browser on their instruction is the user's action.
4. Users are the source of truth for their own facts; we guarantee only that we add nothing beyond them.
