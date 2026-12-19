# Autopilot (working title): AI Job Application Agent

Project brief for kickoff in Claude Code. Owner: Cole Ellsworth.

Status legend used below:
- **[Decision]**: Cole has decided this.
- **[Proposed]**: my recommendation, change freely.
- **[Unverified]**: from vendor blogs or third-party roundups, or my own estimate. Verify before relying on it.

---

## 1. One-paragraph summary

A self-serve consumer product. A user fills out a profile once, states what jobs they want, and answers a few questions. An agent then discovers matching jobs, tailors the resume and cover letter from the user's real experience, answers application questions, and submits (or prepares for one-click approval). A second agent triages the job-search email so rejections, auto-acknowledgements and no-reply noise are filed away and anything needing action is surfaced. Everything is built from scratch. No consulting, no enterprise sales.

## 2. Goals and non-goals

### Goals
- Cut the manual work of applying: fill out once, apply many times.
- Cut inbox noise: "no more rejection emails" is the headline differentiator.
- Produce applications that are honest, specific and good, not generic AI output.
- Self-serve distribution only (SEO, content, community). No sales calls.

### Non-goals / hard rules
- **[Decision]** No Claude Gmail connector dependency. No "email alias on our domain" approach. Build everything from scratch.
- **[Decision]** Avoid generic portal automation. See section 5 for the one narrow exception (company ATS career pages).
- **[Proposed]** No automation of LinkedIn, Indeed or Glassdoor. LinkedIn's help center says it does not permit third-party bots, browser plug-ins or extensions that automate activity on its services, and users risk account restrictions.
- No CAPTCHA or bot-detection bypass. These always hand off to the human.
- No fake accounts, no fabricated experience, no marketing claims of "beats AI detectors".
- Tests never submit to real employers.

## 3. Original differentiation plan vs what research found

| Cole's plan | Finding | Revised stance |
|---|---|---|
| Marketing: "no more rejection emails" | Not fully owned by anyone; one competitor (Resumly) claims to track recruiter replies. [Unverified] | **Keep as the lead differentiator.** |
| Price (Sonara "~$50/mo") | Sonara reportedly shut down Feb 2024, was acquired by BOLD, and relaunched. Reported pricing: $2.95 trial renewing at $23.95 per 4 weeks, or $5.95/month on an annual plan. Others reported at roughly $6-30/mo, with free tiers (Jobright). [Unverified] | **Weak differentiator.** Price low, but don't compete on price alone. Model COGS first. |
| Scale: submit more applications | Employer backlash: 67% of HR leaders say AI-generated applications slowed hiring; 62% reject resumes lacking a personal touch; 86% changed their hiring process because of fake or AI-generated applications. One engineer applied to 5,000 jobs and got about 20 interviews (0.4%). | **Reverse it.** Sell fewer, better applications with volume caps. |

## 4. Feature set

### 4.1 Table-stakes (seen across competitors) [Unverified: derived from vendor sites and roundups]
Competitors surveyed: Sonara, LoopCV, Jobright, Simplify (Copilot/Autopilot), AIApply, LazyApply, JobCopilot, Massive, Jobscan, Resumly, FastApply.

- One-time profile and resume upload; saved answers to common questions.
- Job discovery and matching from the user's preferences, with a match score.
- Per-job resume tailoring and cover letter generation.
- Auto-fill of application forms, with either auto-submit or "user clicks submit" (several competitors, e.g. Simplify Copilot, Jobscan and Jobright, leave the final click to the user).
- Application tracking dashboard with statuses.
- Daily or weekly application caps and usage-based plans (some use credit packs).
- Free tier or low-priced trial.
- ATS-friendly resume output and scoring (Jobscan-style).
- Interview prep (AIApply-style). Nice-to-have, not v1.

### 4.2 Differentiators
1. **Inbox triage** (section 7): file away rejections, auto-acks and noise; surface what needs action.
2. **Experience bank with provenance**: tailoring selects and lightly rewrites the user's real accomplishments. Every claim traces to a user-supplied fact. No invention.
3. **Knockout-aware pre-filtering**: skip jobs the user would fail on work authorization, location, licenses, etc.
4. **Honest "needs you" queue**: anything the agent can't or shouldn't do alone (CAPTCHA, account creation, risky questions) is queued with context, not silently skipped.
5. **Quality over volume**: configurable daily cap, fit threshold, per-company variation grounded in real company facts.

### 4.3 Functional spec by module

**A. Onboarding and profile**
- Resume upload and parse (PDF/DOCX) into structured experience items.
- Preferences: titles, seniority, location/remote, salary floor, industries, excluded companies, work authorization, start date.
- Answer bank: standard questions with user-approved answers (see risky categories in 4.4).
- Writing samples (optional) to build a voice profile.

**B. Experience bank**
- Atomic facts: role, employer, dates, accomplishment, metric, tools, source text.
- Every generated resume bullet or cover-letter claim stores references to the fact IDs it came from.
- User can edit, add, and mark facts as "never use".

**C. Job discovery**
- Primary sources: public job feeds of company ATS boards (Greenhouse, Lever, Ashby). My understanding is these expose public posting endpoints. [Unverified: confirm before building.]
- Dedupe across sources, freshness check, ghost-job heuristics (age, repostings).
- Normalize into a common job schema. Extract requirements and knockout-style requirements.

**D. Matching**
- LLM and embedding-based fit score against profile and experience bank.
- Hard filters from preferences and knockout checks.
- Output: ranked queue with an explanation per job, and a threshold below which nothing is applied.

**E. Tailoring**
- Select the most relevant experience facts, reorder, lightly rewrite in the user's voice.
- Use the posting's terminology only where it truthfully matches the user's experience (e.g. exact tool names and job-title phrasing). No keyword stuffing, no wholesale mirroring.
- Banned-phrase list for stock AI buzzwords. Style check against the voice profile.
- Cover letter: optional, human approval required on first version and on the template.
- Resume output: single column, text-based PDF, no tables or graphics (clean parsing).
- Consistency check: dates and titles must match the user's stored history. Never smooth gaps.

**F. Application engine**
- ATS adapter per platform (see section 6.3). Deterministic scripts for known form structures; LLM only for unknown fields and free-text questions.
- Autonomy levels per user and per ATS:
  - **L0**: draft only.
  - **L1 (default)**: pre-fill, user reviews and clicks submit.
  - **L2**: auto-submit only for allowlisted ATSs, high-confidence field mapping, and no risky questions.
- Handoff to human on: CAPTCHA/bot challenge, required account creation, login walls, unknown required fields, risky questions, low confidence.
- Review mode: user can watch or approve in a streamed browser session (phase 2).

**G. Risky-question policy** (always user-confirmed answers or a pause)
Work authorization and sponsorship, salary expectations, EEO/demographics (use user's preset answer or "decline to answer"), criminal history, disability and veteran status, relocation, references, "previously employed here", any AI-use attestation. Unknown question types default to pause.

**H. Email triage** (section 7)

**I. Tracking and dashboard**
- Pipeline view: discovered, drafted, awaiting review, submitted, needs you, response, interview, rejected, offer.
- Per-application artifact history (exact resume and answers submitted).
- Weekly summary: applications, responses, interview rate by fit score (feedback loop for tuning).

**J. Billing and accounts**
- Auth, Stripe subscription, usage metering. Pricing set after COGS modeling.

## 5. Platform and legal constraints

- **LinkedIn / Indeed / Glassdoor**: out of scope for automation (ToS and account-restriction risk falls on the customer). LinkedIn has also sued scrapers (e.g. Proxycurl, ProAPIs).
- **Company ATS career pages**: the intended surface. Still review each employer's and ATS's terms; not researched.
- **ATS behavior** (small recruiter survey by a resume-builder vendor; treat with caution): knockout questions are the real automated filter (100% of surveyed recruiters used them); content-based auto-reject was configured by only 8%; match scores mostly sort rather than reject. Keywords help recruiter search and ranking, not a pass/fail gate. [Unverified]
- **Privacy**: resumes, EEO answers and email metadata are sensitive PII. Minimize, encrypt at rest, deletion on request. Terms of service and privacy policy needed before charging users. State and AI-hiring laws not researched. Get legal review before launch.
- **Employer posture**: surveys show employers distrust generic AI applications. Product design (provenance, caps, human approval) is the mitigation, not detector evasion.

## 6. Architecture [Proposed]

### 6.1 High level

```
Web app (user UI)  <->  API  <->  Postgres
                          |
                          +--> Job queue --> Workers
                                              |- Discovery workers (ATS board fetchers)
                                              |- Matching/tailoring workers (LLM)
                                              |- Application workers (Playwright, one browser context per job)
                                              |- Email triage workers
Object storage: resumes, generated PDFs, screenshots/traces
LLM gateway: model routing, caching, cost tracking, prompt versions
```

### 6.2 Suggested stack (change freely)
- TypeScript end to end: Next.js (web), Node API, Playwright workers.
- Postgres for data; a Postgres-backed or Redis queue (BullMQ or similar).
- S3-compatible object storage.
- Stripe for billing; a standard auth provider.
- LLM gateway module: all model calls go through one interface with caching, budgets and logging.
- Python is fine for parsing and analysis scripts if preferred.

### 6.3 ATS adapter interface
```
detect(url) -> AtsType | null
parseForm(page) -> FormSchema            // fields, types, required, options
mapFields(FormSchema, profile, answers) -> FieldPlan   // deterministic first, LLM for unknowns
fill(page, FieldPlan)
verify(page) -> issues[]                  // missing required, validation errors
submit(page) -> SubmissionResult          // gated by autonomy level
```
- Cache field mappings keyed by ATS + field signature so the LLM is used once per new field shape, not per application.
- Batch Playwright actions and parse API/network responses deterministically where possible to cut LLM turns and tokens.
- Record trace and screenshots per attempt for debugging and user transparency.
- Start with Greenhouse, Lever, Ashby. Defer Workday, iCIMS, Taleo (per-company accounts, heavier flows).

### 6.4 Application state machine
`discovered -> matched -> drafted -> awaiting_review -> submitting -> submitted`
Branches: `needs_human` (CAPTCHA, account, risky question, low confidence), `failed` (retryable or not), `skipped` (below threshold or knockout), then post-submit email-derived states: `acknowledged`, `interview_request`, `assessment`, `rejected`, `offer`.

### 6.5 Data model sketch
`users`, `profiles`, `preferences`, `experience_facts`, `answer_bank`, `voice_profile`, `jobs`, `job_sources`, `matches`, `applications`, `application_events`, `artifacts` (resume/cover letter versions with `fact_ids` provenance), `email_rules`, `email_events`, `subscriptions`, `usage_ledger`.

### 6.6 Cost drivers to model early
LLM tokens (matching, tailoring, field mapping), browser compute time per application, storage for traces, and email processing. Price must cover these with margin. [Needs modeling]

## 7. Email triage design

**Goal (MVP):** move job-search emails out of the primary inbox into a user-chosen destination (folder/label, archive, or trash). The user decides the destination.

**Constraint:** server-side access that reads or modifies Gmail uses restricted scopes. `gmail.modify`, `gmail.readonly`, `gmail.metadata`, `gmail.settings.basic` and IMAP-based access are restricted; `gmail.labels` is non-sensitive but can only manage labels, not apply them to messages. Apps that store or transmit restricted data on a server need an annual third-party security assessment (CASA). An older estimate put the cost at $15,000-$75,000+; current cost not found. [Unverified]

**Rejected by Cole:** Claude Gmail connector; per-user alias addresses on the app's domain.

**Phased approach (cheapest and safest first):**
1. **Gmail filter generator (no API, no OAuth).** Generate an importable Gmail filter file from the user's applications: ATS sender domains and rejection/auto-ack subject patterns, applying a label and skipping the inbox. Default is label and skip inbox, not trash. The user imports it in Gmail settings. Limitation: rules only, so it can't tell a rejection from an interview invite by meaning.
2. **Apps Script in the user's own Google account.** A template script on a timer that labels and moves mail. The data stays in the user's account. Open question: how Google treats email text sent to an LLM from such a script; verify.
3. **OAuth with `gmail.modify`, unverified beta.** Unverified apps are capped at 100 new users and show a warning screen. Enough to validate demand. Pursue the security assessment only once revenue justifies it.
4. **Browser-extension or UI automation over Gmail**: possible fallback, brittle and unsanctioned; low priority.
5. Outlook/Microsoft Graph and other providers: out of scope for v1; not researched.

**Classifier categories:** rejection, interview/scheduling request, assessment or action required, recruiter outreach, auto-acknowledgement, verification code (never touch), other.

**Safety rules:**
- Never auto-delete by default. Label and archive first; trash only if the user opts in.
- Everything reversible; keep an undo log.
- Dry-run mode shows what would move before it does.
- Anything classified as interview, assessment or action goes to a "needs you" surface and stays in the inbox.
- Low classifier confidence means leave it alone.

## 8. Phased roadmap [Proposed; estimates are my rough judgment, not researched]

**Phase 0: Validate (days)**
- Confirm how far existing code from the earlier build got and what to reuse.
- Smoke test ATS public feeds and form structures for Greenhouse, Lever, Ashby.
- Landing page and waitlist to test the "no more rejection emails" message.

**Phase 1: MVP (about 4-8 weeks solo)**
- Profile, experience bank, preferences, answer bank.
- Discovery from ATS boards, matching, ranked queue with caps.
- Tailoring with provenance and style/consistency checks.
- Application engine at L1 (pre-fill, user clicks submit) for Greenhouse, Lever, Ashby.
- Tracking dashboard.
- Email triage step 1 (filter generator).
- Stripe billing, basic usage limits.

**Phase 2: Quality and smarter triage (about 1-2 months)**
- Apps Script triage with classifier; "needs you" queue.
- Review mode with browser streaming.
- L2 auto-submit for allowlisted ATSs.
- Feedback loop: interview rate by fit score; tune thresholds.

**Phase 3: Scale (months)**
- OAuth `gmail.modify` beta (up to 100 users), then security assessment when justified.
- More ATSs (Workday, iCIMS, etc.), interview prep, ATS scoring tools.

Full vision is roughly 4-6+ months and never "done": forms change, so adapter maintenance is permanent.

## 9. Testing and quality

- Local fixture sites that mimic each ATS form for Playwright tests. **Never submit to real employers in tests.**
- Recorded network traces (HAR) for deterministic replay of parsing logic.
- Golden tests for tailoring: given fixed facts and a posting, assert every claim maps to a fact ID and no banned phrases appear.
- Classifier eval set of labeled job-search emails; measure false positives on "interview/assessment" first (the costly error).
- Cost and latency budgets tracked per application.

## 10. Risks

| Risk | Mitigation |
|---|---|
| Submission reliability across ATSs | Start with 3 ATSs, deterministic adapters, human handoff, traces |
| Employer backlash against AI applications | Provenance, caps, human approval, no mass blasting |
| Burying a real interview email | Conservative classifier, label-not-trash default, undo, dry run |
| Gmail restricted-scope burden | Phased approach; filter generator first |
| Platform and ToS exposure | No LinkedIn/Indeed automation; review ATS terms |
| Short customer lifetime (users leave once hired) | Low price, strong word of mouth, maybe pause/resume plans [my reasoning, not verified] |
| Crowded market with cheap rivals | Differentiate on inbox triage and quality, not price |
| PII and compliance | Data minimization, encryption, legal review before charging |

## 11. Open questions for Cole

1. How much of the earlier build exists, and in what stack?
2. Target user: general job seekers, or a niche (e.g. tech, remote, a given seniority)? Niche helps SEO and tailoring quality.
3. Default autonomy: is L1 (user clicks submit) acceptable for launch?
4. Pricing model: monthly, per-application credits, or hybrid, after COGS modeling?
5. Triage destination default: label-and-skip-inbox, archive, or trash?

## 12. Claude Code kickoff

**Suggested repo layout**
```
/apps/web            # Next.js UI
/apps/api            # API + auth + billing
/workers/discovery
/workers/tailoring
/workers/apply       # Playwright + ATS adapters
/workers/email
/packages/core       # schemas, state machine, LLM gateway
/packages/ats        # adapters: greenhouse, lever, ashby
/fixtures            # fake ATS form sites for tests
/docs                # this brief, ADRs
```

**Suggested CLAUDE.md rules for the repo**
- Read `docs/auto-apply-project-brief.md` first.
- All LLM calls go through the gateway module. Never call a model directly.
- Every generated resume or letter claim must reference experience-fact IDs.
- Default autonomy is L1. Never auto-submit without an explicit allowlist and confidence check.
- Never submit to a real employer from tests or dev. Use fixtures only.
- Never auto-delete user email. Label and archive first, with undo.
- No automation against LinkedIn, Indeed or Glassdoor. No CAPTCHA bypass.
- Prefer deterministic code over LLM calls where the structure is known.

**First sessions**
1. Scaffold the monorepo, Postgres schema (section 6.5), and the state machine with tests.
2. Build the LLM gateway (caching, budgets, logging, prompt versioning).
3. Build the Greenhouse fixture site and adapter (detect, parseForm, mapFields, fill, verify) at L1.
4. Build resume parsing into experience facts, and the tailoring pipeline with provenance tests.
5. Build the Gmail filter generator and classifier eval set.

## 13. Sources (as of Dec 2026)

- Gmail scopes: https://developers.google.com/workspace/gmail/api/auth/scopes
- Restricted scopes list: https://support.google.com/cloud/answer/13464325
- Restricted scope verification and security assessment: https://developers.google.com/identity/protocols/oauth2/production-readiness/restricted-scope-verification
- Unverified app user cap: https://support.google.com/cloud/answer/7454865
- Gmail filter import/export: https://support.google.com/mail/answer/6579
- Security assessment cost estimate (older): https://www.gmass.co/blog/google-oauth-verification-security-assessment/
- LinkedIn prohibited software: https://www.linkedin.com/help/linkedin/answer/a1341387
- ATS auto-reject survey (vendor, small sample): https://enhancv.com/blog/does-ats-reject-resumes/
- Employer sentiment on AI applications: https://blog.theinterviewguys.com/ai-resumes-are-backfiring/ and https://www.hrdive.com/news/job-candidates-ai-usage-is-obscuring-their-viability-report-finds/875232/
- Real candidates rejected as "AI": https://fastcompany.com/91651591/w_32
- Sonara pricing (third-party): https://blog.fastapply.co/sonara-pricing-2026
- Competitor roundups (vendor-authored): https://simplify.jobs/blog/best-ai-auto-apply-tools-2026, https://aiapply.co/blog/best-ai-auto-apply-tools, https://www.remotejobassistant.com/blog/best-ai-auto-apply-tools-2026
