# 03 — Design decisions

Each decision has options, a recommendation and what it blocks. All decisions were answered by cole on 2026-12-19 (status lines below), and T-001 settled the two engineering picks left to it (D-05 provider, D-21). Each decision is recorded as an ADR in [docs/adr](../adr/README.md). Items blocked by an open decision are listed in doc 10.

Decisions are grouped: **A. Product decisions** (change what users get; cole should decide), **B. Platform decisions** (change cost, security or ops), **C. Engineering defaults** (adopted unless cole objects).

---

## A. Product decisions

### D-02 — Where applications are filled and submitted  ★ most consequential
- **Status: ACCEPTED 2026-12-19 by cole — extension-first; Auto lane cloud runner off by default until its gate passes (recommendation).**
- **Context.** Greenhouse forms carry invisible reCAPTCHA by default and Greenhouse Real Talent flags bots and mass applications (doc 02 R-4). A cloud headless browser applying for a user can be scored as a bot and silently spam-flagged, which hurts the user. Our rules forbid captcha solving.
- **Options.**
  1. **Extension-first.** A browser extension fills the form in the user's own browser; the user reviews and clicks submit. A cloud runner auto-submits only in a narrow, proven-safe Auto lane that is off by default.
  2. Cloud-first. Cloud browsers fill and submit everything they can; anything challenged goes to "needs you".
  3. Extension only. No cloud submission at all.
- **Recommendation: 1.** It is how the market leaders work, survives bot detection honestly, and still lets cole's "auto apply where possible" exist for the cases that truly allow it.
- **Blocks:** T-405, T-408, T-409, T-310.

### D-03 — The three job lanes and default autonomy
- **Status: ACCEPTED 2026-12-19 by cole — approve as proposed (recommendation).**
- **Proposal.** Every matched job is placed in one lane by a deterministic policy (doc 04 §5):
  - **Auto** (L2): user opted in for that profile; ATS on the allowlist; every field mapped with confidence ≥ 0.95; no risky question without a stored, user-confirmed answer; no bot challenge seen on that board in 30 days; fit ≥ the profile's threshold; within the daily Auto cap (default 5).
  - **One-tap** (L1, default): everything is prefilled and tailored; the user reviews and clicks submit (extension or review page).
  - **Manual**: account creation, Workday/iCIMS/Taleo, assessments, unknown required fields, or risky questions we can't answer. We give a prep checklist and the tailored materials.
- **Recommendation:** adopt as written; launch with Auto disabled for everyone until the Auto runner (T-409) has passed its gate.
- **Blocks:** T-310, T-311, T-409.

### D-04 — Gmail strategy
- **Status: ACCEPTED 2026-12-19 by cole — option 2, full Gmail access (OAuth `gmail.modify`) and the CASA assessment from day one.** Consequences: T-504 is CRITICAL and lands with the inbox wave; new item T-513 (Google OAuth verification + CASA) gates public launch; the filter generator T-501 becomes a fallback for users who decline Gmail access; the Apps Script item T-503 is deferred. While unverified, Gmail access is capped at 100 users.
- **Options.**
  1. Phase 1 plus-address (`you+jobs@gmail.com`) + generated filter XML → Phase 2 user-owned Apps Script → Phase 3 OAuth `gmail.modify` beta (≤100 users) then CASA.
  2. Skip to OAuth + CASA now (CASA looks like ~$0.5k–$5.4k/yr from lab list prices, not $15k–$75k).
  3. Filter XML only for v1.
- **Recommendation: 1, with Phase 3 pulled forward** to right after MVP launch because CASA is cheaper than the brief assumed. Also confirm cole is fine with employers seeing a `+jobs` tag (we can let users pick the tag or turn it off).
- **Blocks:** T-501, T-503, T-504.

### D-04b — Plus address on applications
- **Status: ACCEPTED 2026-12-19 by cole — applications use `you+jobs@gmail.com` by default; users can change the tag or turn it off.** Applies to profile contact email (T-202/T-206) and the Gmail worker's scoping (T-504).

### D-11 — LinkedIn, Indeed and Glassdoor
- **Status: ACCEPTED 2026-12-19 by cole — no automation; resolve saved links to company ATS postings; job-alert emails parsed once Gmail is connected (recommendation).**
- **Recommendation.** No automation (brief rule). Coverage via: user saves a URL (extension button or paste) and we resolve the job on the company's ATS; Phase 3 parses the user's own job-alert emails. The extension's "save job" captures only the URL and title of a page the user explicitly saves; it never reads or acts on LinkedIn pages otherwise. LinkedIn posting by the content agent uses LinkedIn's official member-share API only if available (verify in T-606), else copy-paste drafts.
- **Blocks:** T-408 (save-job button), T-606.

### D-12 — Profiles (personas)
- **Status: ACCEPTED 2026-12-19 by cole — shared experience and answer banks per user; profiles override titles, resume, targets, autonomy and profile-sensitive answers (recommendation).**
- **Recommendation.** One user owns one experience bank and one universal answer bank. A **profile** owns: target titles, seniority, resume variant(s), preferences (comp, location, remote/hybrid, industries, exclusions), autonomy and caps, and *overrides* for profile-sensitive answers (salary expectation, relocation, "why this field", cover-letter template). Everything else is inherited from the user level. A job can match several profiles; the best-fitting profile applies, and the same company is never applied to twice from two profiles in the same week.
- **Blocks:** T-202 onward.

### D-13 — Voluntary self-identification defaults
- **Status: ACCEPTED 2026-12-19 by cole — option 2: users must pick each self-ID answer at onboarding ("I don't wish to answer" remains a choice, no pre-selected default); still encrypted and never sent to AI.**
- **Recommendation.** Default every EEO, veteran and disability answer to "I don't wish to answer"; the user can change each. Explain that the disability form CC-305 was retired on 2026-09-21 but employers may still ask, and that veteran self-ID is still asked by federal contractors. Store these answers field-encrypted and never send them to an LLM.
- **Blocks:** T-206.

### D-14 — Launch market
- **Status: ACCEPTED 2026-12-19 by cole — US tech and tech-adjacent roles at launch (recommendation).**
- **Recommendation.** US, tech and tech-adjacent roles (engineering, data, product, design, GTM/ops at tech companies) because Greenhouse/Lever/Ashby boards are concentrated there and title packs need depth. Other markets later.
- **Blocks:** T-207 content scope, T-304 seeding priorities.

### D-15 — What agents may do on their own
- **Status: ACCEPTED 2026-12-19 by cole — agents draft only; every send needs per-message approval; weekly caps and a kill switch (recommendation).**
- **Recommendation.** Agents draft; nothing leaves the product without the user's approval, per message. Sending starts as mailto/copy; Gmail `gmail.send` (sensitive scope, OAuth verification, no CASA, verify) comes later. Hard caps on outreach per week. A kill switch per agent.
- **Blocks:** T-607 and all of W6.

### D-19 — Interview coach modality
- **Status: ACCEPTED 2026-12-19 by cole — option 2: voice practice from the start (spoken answers, transcription, STAR feedback). Adds D-21 (speech-to-text provider, picked in T-001 on accuracy, latency, price and data terms) and makes T-602 an L-sized Opus design → Sonnet impl item. Audio is S2 data: transcribed then deleted within 24 hours; transcripts kept until the user deletes them.**
- **Recommendation.** Text practice first (rubric feedback on STAR completeness, specificity, measurable result, length, relevance), voice practice later.
- **Blocks:** T-602 scope only.

### D-21 — Speech-to-text provider (added after D-19)
- **Status: DECIDED in T-001 (2026-12-19) — Amazon Transcribe streaming behind a swappable adapter, with a Deepgram bake-off in T-602's design pass; see ADR-0019.** Compared accuracy on interview-style speech, streaming latency, price per minute, and data terms (no training on user audio, deletion on request). Route through one adapter so it can be swapped.
- **Blocks:** T-602.

### D-20 — Pricing
- **Status: ACCEPTED 2026-12-19 by cole — set prices after real cost data (recommendation).**
- **Recommendation.** Defer the number until T-508 has real cost data; plan for a free tier with a small monthly cap and one paid plan with higher caps, all limits enforced server-side. Rough COGS is under $0.10 per application (doc 02 R-9).

---

## B. Platform decisions

### D-01 — Cloud and hosting
- **Status: ACCEPTED 2026-12-19 by cole — AWS for everything, defined as code (recommendation).**
- **Options.**
  1. **AWS for everything**, defined in TypeScript IaC (SST v3 or CDK): web via OpenNext on Lambda/CloudFront, API and workers on ECS Fargate, RDS Postgres 16 + pgvector, S3 with SSE-KMS, KMS envelope encryption, Secrets Manager, SQS if needed, GitHub OIDC deploys.
  2. Vercel (web) + Supabase (Postgres, auth, storage) + Fly.io (workers and browsers).
  3. Google Cloud (Cloud Run, Cloud SQL, GCS, Cloud KMS).
- **Recommendation: 1.** One trust boundary, first-class KMS and IAM for per-user encryption, private networking for browser workers, and the mainstream security tooling. Option 2 is faster to start but spreads PII across three vendors.
- **Blocks:** T-006, T-104, T-109, T-409.

### D-05 — Authentication
- **Status: ACCEPTED 2026-12-19 by cole — managed provider (WorkOS AuthKit or Clerk); final pick in T-001 after a pricing and data-processing check (recommendation). T-001 picked WorkOS AuthKit; see ADR-0006.**
- **Options.** Managed (WorkOS AuthKit or Clerk: passkeys, MFA, bot protection) vs self-hosted library (Better Auth) storing users in our Postgres.
- **Recommendation:** managed provider, pick in T-001 after a current pricing and data-processing check; passkeys + email magic link + Google sign-in; MFA required for sensitive actions (export, delete, enabling Auto).
- **Blocks:** T-103.

### D-06 — Durable workflow engine
- **Status: ACCEPTED 2026-12-19 by cole — DBOS Transact on our Postgres, with our own typed state machine so the engine stays swappable (recommendation).**
- **Options.** DBOS Transact (durable workflows inside our Postgres, TypeScript) vs Temporal Cloud ($100/mo minimum) vs Inngest vs pg-boss + our own state machine.
- **Recommendation:** DBOS Transact, with the application state machine owned by our own typed transition table so we can swap engines. Fallback pg-boss.
- **Blocks:** T-107.

### D-08 — Runtime models inside the product
- **Status: ACCEPTED 2026-12-19 by cole — option 2: the running app calls only Sonnet 5.5 and Opus 5.5, no Haiku. High-volume routes (classification, extraction, field mapping, rerank) run on Sonnet 5.5 at low effort, behind deterministic rules first and per-job caching, so model calls happen only when rules can't decide.**
- *Your instruction limits build work to Opus 5.5 and Sonnet 5.5. This decision is about the models the running product calls.*
- **Recommendation.** Haiku 5.5 ($0.10/$0.50 per M tokens) for high-volume classification, extraction and form-field mapping; Sonnet 5.5 ($2/$10) for tailoring, free-text answers and coaching; Opus 5.5 ($4/$20) only for low-volume, high-value work (weekly strategy narrative), if at all. All routed through the gateway so any route can be changed by config.
- **Blocks:** T-106 routing table.

### D-09 — Embeddings
- **Status: ACCEPTED 2026-12-19 by cole — Voyage 4-lite embeddings in pgvector (recommendation).**
- **Recommendation.** Voyage 4-lite ($0.02/M tokens, 200M free) through the gateway; vectors in pgvector. Alternative: self-hosted open model in a worker.
- **Blocks:** T-308.

### D-10 — Discovery sources at launch
- **Status: ACCEPTED 2026-12-19 by cole — ATS boards, career-page crawler, HN Who's Hiring and The Muse at launch; USAJOBS and Adzuna after licence checks; Workday jobs go to Manual; no paid scrapers (recommendation).**
- **Recommendation.** Greenhouse, Lever, Ashby, SmartRecruiters, Recruitee, Workable public boards; JobPosting JSON-LD crawler; HN "Who is hiring"; The Muse. USAJOBS and Adzuna only after a licence check (USAJOBS forbids derivative works without approval; Adzuna needs a commercial licence). Workday read-only discovery only after a ToS review, and Workday jobs always go to the Manual lane. Skip Remotive and paid LinkedIn/Indeed scrapers.
- **Blocks:** T-305.

### D-16 — Data region and retention
- **Status: ACCEPTED 2026-12-19 by cole — US region only; no email bodies stored; traces 30 days; snapshots until user deletes; deletion within 30 days (recommendation).**
- **Changed 2026-12-31 by cole, for one case (card `cmsg_012TUKQvKZnsendvkXPtrai9NiwyDPWML7RvdNkjcuorpq`):** mail that came to an address of **ours** is kept as plain text for 7 days, encrypted, without attachments or links, and only the person can open it. No text of a sign-in code, of held mail, or of anything from the person's own mailbox (docs/design/T-1013.md section 5).
- **Recommendation.** US region only. Raw email bodies are never stored (only sender, subject, received time, category, confidence). Browser traces and screenshots kept 30 days. Submitted-application snapshots kept until the user deletes them. Full account deletion within 30 days with crypto-shredding.
- **Blocks:** T-104, T-210, T-502.

---

## C. Engineering defaults (adopted unless cole objects)

**Status: ACCEPTED 2026-12-19 by cole — all defaults E-1 to E-8 approved.**

| # | Default | Why |
|---|---|---|
| E-1 | TypeScript end to end, strict mode, pnpm + Turborepo monorepo | one language for web, API, workers, extension |
| E-2 | Drizzle ORM (SQL-first) over Prisma | explicit SQL, easy Postgres RLS, no engine binary |
| E-3 | Fastify + Zod + generated OpenAPI for the API; typed client package | contract-first, validation at every boundary |
| E-4 | Next.js (App Router) for web; WXT for the MV3 extension | mainstream, testable |
| E-5 | Vitest (unit), Testcontainers or in-container Postgres (integration), Playwright (fixtures and e2e) | real Postgres in tests, no mocks of the DB |
| E-6 | OpenTelemetry tracing + structured JSON logs with PII redaction; Sentry for errors | traceable by design |
| E-7 | Every model call through `packages/llm-gateway`; prompts are versioned files | cost control, replayable tests |
| E-8 | Postgres row-level security on every user-owned table | isolation enforced by the DB, not only by code |

---

### D-22 — How runner PRs merge
- **Status: ACCEPTED 2026-12-19 by cole — auto-merge when checks pass.** Runners squash-merge their own PRs once required checks pass; PRs flagged for Opus review (or touching an invariant carrier) also need the watchdog's approval. cole reviews after the fact; reverts via PR. Details in doc 11.

### D-23 — Shared store for auth state and rate limits (Audit 1, F-09)
- **Status: PROPOSED 2026-12-19 — proceeding on the recommendation under D-22's "do not wait" rule; cole can change it before T-709 merges.**
Pairing codes, lockout counters, device deny lists and every rate limit live in process memory today, which breaks as soon as two API tasks run. Options: (a) **ElastiCache Serverless for Valkey** in the private subnets, TLS and IAM auth (recommended: atomic counters with TTL are native, sub-millisecond, no load on Postgres; costs roughly $6 to $90 a month at our size [Estimate]); (b) a Postgres table with a sweeper (no new service, but puts a write on the primary for every rate-limited request); (c) DynamoDB with TTL (serverless, but single-digit-millisecond latency on every request and coarser TTL). Blocks T-709, then T-714.

### D-24 — Extension pairing after a browser restart (Audit 1, F-22)
- **Status: PROPOSED 2026-12-19 — proceeding on the recommendation; cole can change it before T-726 merges.**
Tokens are kept only in `chrome.storage.session`, so closing the browser unpairs the extension and the user must pair again with step-up each time. Options: (a) **keep session-only tokens and make re-pairing one click from the side panel** (recommended: a stolen profile directory never yields a refresh token; the cost is one extra click and a passkey touch per browser start); (b) persist the refresh token in `storage.local`, wrapped by a non-extractable WebCrypto key, with the absolute lifetime cut from 30 days to 7 (smoother, but the wrapped token and its key sit in the same profile, so the protection is against casual copying only). Blocks the pairing half of T-726.

### D-25 — When an application needs a click
- **Status: ACCEPTED 2026-12-25 by cole — zero clicks wherever terms allow; one click only for legal and compliance reasons.** Recorded in ADR-0033, which amends D-02 and D-03.

### D-26 — Forms with only an invisible bot check
- **Status: ACCEPTED 2026-12-25 by cole — "Yes, openly, after a pilot".** Submit without disguise, stop at any visible check, pilot on cole's own account first. Recorded in ADR-0034.
- **Extended 2026-12-31 by cole — "Yes, fill and leave the check alone".** The extension may fill a form with only an invisible check when the person presses Submit (T-889). Recorded in the amendment to ADR-0034.

### D-27 — How employers get jobs into the app
- **Status: ACCEPTED 2026-12-25 by cole — employers link existing postings or let us read them, and can create an application from scratch in the app.** Recorded in ADR-0035.

### D-28 — Whether employers can find a candidate
- **Status: PROPOSED 2026-12-25 — proceeding on the recommendation under D-22; cole can change it before T-975 merges.**
Options: (a) **off by default, anonymous until the candidate accepts, renewed every 60 days** (recommended: a visible job search can cost someone their job); (b) on by default with an opt-out (larger pool at once, and the design that made Triplebyte withdraw its public profiles in 2020). Blocks T-975, T-976 and T-977.

### D-29 — Who can host an event
- **Status: ACCEPTED 2026-12-30 by cole — option (a), "Yes, verified hosts only".** A school sees totals plus what a student chooses to share, and never uploads a student list. Recorded in ADR-0037.
Options: (a) **Autopilot staff, verified schools and student organisations, and verified employers** (recommended: 94% of career centres hold fairs in person and run them themselves, so a product only staff can host reaches few students; a school sees attendance totals and only what each student chooses to share); (b) staff only, as in the T-976 design (less to build and to check, but every event needs us). In-person events are in scope under (a). Blocks T-835, T-836 and T-840.

### D-30 — What the website opens with
- **Status: ACCEPTED 2026-12-30 by cole — a chat that asks "what jobs are you looking for?", shows matches, then offers the profile and automatic applying.** Matching happens before any account. Recorded in ADR-0036; design in doc 21.

### D-31 — How a visitor without an account agrees to AI reading their words
- **Status: ACCEPTED 2026-12-30 by cole — option (a), "Yes, one line".** A lawyer reads the wording before the page opens. Recorded in ADR-0038.
Options: (a) **a clear line under the box naming the provider, where pressing the button is the agreement, recorded with its version; the full question from T-924 follows once at sign-up** (recommended: no extra step before the first answer; the wording waits for counsel before the page opens); (b) an Allow or Not now question before the first message, as in the phone app (the strictest reading, and the first barrier people meet); (c) rules only, no AI, until there is an account (no question needed, but free wording is understood worse). Blocks T-863 and T-866.

### D-32 — What a visitor without an account can see
- **Status: ACCEPTED 2026-12-30 by cole — option (a), "Yes, count and five jobs".** Recorded in ADR-0038.
Options: (a) **counts, and up to five sample jobs per search as facts only** (recommended: enough to believe the number, too little to copy the database); (b) counts only; (c) every match, with paging. Narrows T-964's "no signed-out search". Blocks T-865.

### D-33 — What may go out in a user's name without a press for each
- **Status: ACCEPTED 2026-12-30 by cole — option (c) in steps, "Yes, and to strangers too", "Yes, one press per post", "Yes, with a day to stop each post".** Email to strangers stays off until a lawyer and Google accept it. Recorded in ADR-0039.
Options: (a) nothing, agents only draft (ADR-0015); (b) **email to people the user knows and their own blog under one approval, one press for each LinkedIn post** (recommended: does what was asked where terms allow it); (c) the same, and email to people we find (more reach, with a risk of spam complaints and of Google restricting our access for every user). Blocks T-746 to T-751.

### D-34 — Which more forms the extension fills, with the person sending
- **Status: ACCEPTED 2026-12-30 by cole — option (c), "All six, in order".** Workday, Taleo with Oracle Recruiting, and iCIMS start only after a lawyer's yes. Recorded in ADR-0040.
Options: (a) SmartRecruiters, Workable and Paylocity; (b) those and Workday; (c) **those and Workday, Taleo and iCIMS, in that order** (recommended: covers most jobs outside software, and a lawyer's no drops only that system). Changes the Manual lane of D-03. Blocks T-754 to T-757.

### D-35 — One industry version before launch
- **Status: ACCEPTED 2026-12-30 by cole — option (a), "Yes, sales in any field".** Recorded in ADR-0041.
Options: (a) **sales in any field** (recommended: many people, similar roles, and least to build); (b) sales, then accounting; (c) none before launch. Widens D-14. Blocks T-758.

### D-36 — How applications go out when nobody installs an extension
- **Status: ACCEPTED 2026-12-31 by cole — option (a), "Cloud now, test sign-in after launch".** The same day: build the cloud and the extension in parallel, and retire the extension if the cloud is enough. Recorded in ADR-0042.
Options: (a) **our cloud sends on Greenhouse, Lever and Ashby, the extension is optional, and after a lawyer's yes we test accounts we make on Workday, on cole first** (recommended: nobody installs anything, launch does not wait, and signing in stays possible without betting on it); (b) the same, and never sign in for people; (c) no extension at all; (d) the extension first, as ADR-0033 had it. Blocks T-759, T-1011 and T-1012.

### D-37 — How employers' replies reach us before Google approves the Gmail connection
- **Status: ACCEPTED 2026-12-31 by cole — (a) and (c), "We're gonna have to build both. We cant delay launch waiting for google approval".** Recorded in ADR-0043.
Options: (a) **an application address on our own domain for each person** (recommended: nothing to set up, and Google leaves the launch path); (b) keep connecting Gmail; (c) the person's own address, with a rule that forwards a copy to us. Amends D-04 and D-04b, and reverses the brief's rule against addresses on our domain. Blocks T-1013 to T-1018.

## D. Setup questions for cole (not design, but blocking)

### D-17 — Local storage
- **Status: ACCEPTED 2026-12-19 by cole — D:\ is the Crucial D9; any local copy lives in WSL on D:, nothing on C:.**
Confirm D:\ is the Crucial D9. If yes, any local clone goes in WSL on D: (DockerData and WSL already live there) and nothing goes on C:. All builds and tests run in cloud sessions.

### D-18 — Repository
- **Status: ACCEPTED 2026-12-19 by cole — create private repo coleseph/autopilot.**
May I create a private GitHub repo `coleseph/autopilot` and attach it to this project? The parallel runners need it. (Nothing is created until you say yes.)
