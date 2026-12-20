# 04 — Target architecture

Reflects the accepted decisions in doc 03, recorded as ADRs in [docs/adr](../adr/README.md): AWS (ADR-0001), extension-first (ADR-0002), WorkOS AuthKit (ADR-0006), DBOS (ADR-0007), Sonnet/Opus-only runtime routing (ADR-0008), Gmail OAuth from day one (ADR-0004), Amazon Transcribe for voice practice (ADR-0019). Where a decision changes, add a superseding ADR and update the affected section.

## 1. System context

```
 User's browser ──► Web app (Next.js) ──┐
 User's browser ──► Extension (MV3) ────┼──► API (Fastify, Zod, OpenAPI) ──► Postgres 16 (+pgvector, RLS)
                                        │            │                         ▲
 User's Gmail ◄── OAuth gmail.modify (filter XML fallback) ┤                         │
                                                     ├──► Workflow engine (DBOS, in Postgres)
                                                     │        ├─ discovery workers  (HTTP fetchers, no browser)
                                                     │        ├─ enrichment / matching workers (LLM via gateway)
                                                     │        ├─ tailoring workers (LLM via gateway)
                                                     │        ├─ auto-submit runner (Playwright, isolated, D-02 Auto lane only)
                                                     │        ├─ inbox workers (Phase 2/3)
                                                     │        └─ agents runner (W6)
                                                     ├──► S3 (resumes, generated PDFs, traces) SSE-KMS
                                                     ├──► KMS (per-user data keys)
                                                     ├──► LLM gateway ──► Anthropic API (Sonnet 5.5 / Opus 5.5), Voyage embeddings
                                                     ├──► SpeechToText adapter ──► Amazon Transcribe streaming (voice practice)
                                                     └──► WorkOS AuthKit (sign-in, MFA, step-up via auth_time)
```

Trust boundaries: browser ↔ API (untrusted input), API ↔ DB (RLS-scoped transaction per request), workers ↔ third-party sites (untrusted HTML, isolated network), gateway ↔ LLM (prompt-injection surface: job descriptions and emails are untrusted text).

## 2. Repository layout

```
/apps/web               Next.js UI (no business logic; calls API via typed client)
/apps/api               Fastify API: routes → services → repositories
/apps/extension         MV3 extension (WXT): content scripts per ATS, review panel
/apps/workers           worker entrypoints, one per queue/workflow family
/packages/contracts     Zod schemas + generated OpenAPI + typed client (the shared language)
/packages/db            Drizzle schema split per domain, migrations, RLS policies, seed
/packages/core          domain logic: state machine, policy engine (lanes), scoring, provenance validator
/packages/llm-gateway   the only path to any model: routing, prompts, caching, budgets, ledger, replay
/packages/ats-core      adapter interface, FormSchema, field mapping, runtime-agnostic fill plan
/packages/ats-adapters  greenhouse, lever, ashby, (smartrecruiters, recruitee, workable later)
/packages/sources       discovery connectors + resolver
/packages/intents       Question Intent Library: taxonomy, lexicon, matcher
/packages/crypto        envelope encryption helpers, KMS client, redaction
/packages/observability OTel setup, logger with PII redaction, audit writer
/packages/ui            design system components
/fixtures               fake ATS sites, recorded HTTP (HAR), golden files, eval sets
/infra                  IaC (SST/CDK), environments
/docs                   this package, ADRs, runbooks, security
```

Dependency rule (enforced by dependency-cruiser in CI): `apps/*` → `packages/*`; `packages/core` depends only on `contracts`; nothing imports `llm-gateway` internals; no package imports from `apps/*`.

No business logic in web ([ADR-0029](../adr/0029-native-app-client-contract.md)): `apps/web` renders and forwards. Every action that changes data is an API route in `packages/contracts`, so a future native client gets the same contract. Web talks only to the API origin and its own same-origin route handlers, imports no store, model, cloud or crypto package, and uses `@autopilot/core` only for constants, types and pure display helpers; a validator it runs early is a pre-check that the API repeats. `apps/web/src/lib/web-boundary.test.ts` enforces this.

## 3. Data model (core tables)

All user-owned tables carry `user_id` and an RLS policy `user_id = current_setting('app.user_id')::uuid`. Sensitive columns are encrypted (doc 05 §3) and marked `enc_` in the schema.

| Domain | Tables |
|---|---|
| Identity | `users` (our UUID; `workos_user_id` external reference), `user_settings`, `extension_pairings` (our short-lived, audience-bound tokens), `consents` (what the user agreed to, versioned). Sessions live in WorkOS (ADR-0006). |
| Profiles | `profiles` (persona), `profile_titles`, `profile_preferences`, `profile_resume_variants`, `profile_answer_overrides` |
| Experience | `experience_items` (role, employer, dates), `experience_facts` (atomic accomplishment, metric, tools, source span, never_use flag), `projects`, `skills`, `voice_profile` |
| Answers | `question_intents` (global taxonomy, versioned), `intent_lexicon`, `answers` (user-level answer per intent; `enc_value` for sensitive intents), `question_observations` (raw question text seen on forms → intent, confidence) |
| Catalog | `title_catalog` (O*NET + overlay), `title_families`, `title_family_question_packs`, `seniority_levels` |
| Discovery | `companies`, `company_boards` (ats, slug, health), `job_sources` (terms flags), `jobs` (normalized), `job_raw` (payload hash + pointer), `job_requirements`, `job_knockouts`, `job_embeddings` |
| Matching | `matches` (profile × job: score, components JSON, explanation, lane, lane_reasons, policy_version) |
| Applying | `applications`, `application_events` (append-only transitions), `artifacts` (resume/cover letter/answers snapshot, content hash, `fact_ids[]`), `form_schemas` (by ATS + signature), `field_mappings` (signature → intent/value rule, confidence), `needs_you_items`, `attempt_traces` (S3 pointers) |
| Inbox | `email_rules` (generated filters), `email_events` (sender, subject hash, category, confidence, linked application; no bodies), `undo_log` |
| Insights | `outcome_facts` (denormalized per application for analytics), `recommendations` |
| Coach/agents | `prep_packs`, `story_bank`, `practice_sessions`, `agent_runs`, `agent_actions` (each needs approval), `outbound_drafts` |
| Platform | `audit_events` (append-only), `llm_calls` (ledger: route, model, tokens, cost, prompt version, cache hit, trace id; no prompt text), `usage_ledger`, `subscriptions`, `feature_flags`, `outbox` |

## 4. Application state machine

```
discovered → matched → (skipped | queued)
queued → drafting → drafted → awaiting_review (One-tap) | auto_ready (Auto) | manual_prep (Manual)
awaiting_review → submitting → submitted
auto_ready → submitting → submitted
any pre-submit state → needs_you → (back to the state that raised it) | withdrawn
submitting → failed_retryable → submitting | failed_final
submitted → acknowledged → assessment | interview_requested | rejected | offer | ghosted (no signal after N days)
interview_requested → interviewing → offer | rejected | withdrawn
```
Rules: transitions only through `core/state-machine.transition(app, event, actor)`, which validates the edge, writes `application_events` (actor: user | system | worker:<name> | agent:<name>, reason, trace id) and enqueues side effects through the outbox in the same transaction. No code updates `applications.state` directly (lint rule + DB trigger).

## 5. Lanes policy engine (cole's three categories)

`core/policy/lane.ts` is a pure function: `classify(input) → { lane: 'auto' | 'one_tap' | 'manual', reasons: Reason[], policyVersion }`.

Inputs: ATS type and adapter support level, FormSchema completeness, every required field's mapping confidence, set of risky intents present and whether each has a user-confirmed answer, challenge history for the board (captcha, email code, login wall), user's autonomy setting for the profile, Auto daily cap remaining, fit score vs threshold, account-required flag.

Order of evaluation (first failing rule decides): account required or unsupported ATS → Manual; unknown required field or risky intent without answer → Manual (with needs-you items so it can move up later); Auto not enabled / ATS not allowlisted / any confidence < 0.95 / challenge seen in 30 days / cap reached / fit below threshold → One-tap; else Auto. Every reason is user-visible ("Moved to One-tap: this board asked for an email code last week").

## 6. ATS adapter framework

```ts
interface AtsAdapter {
  detect(url: URL): AtsMatch | null
  fetchSchema(job: JobRef): Promise<FormSchema | null>   // API-first (Greenhouse questions=true)
  parseForm(dom: DomSnapshot): FormSchema                 // DOM fallback, pure over a snapshot
  plan(schema: FormSchema, ctx: FillContext): FillPlan    // deterministic; unknowns → needs_you
  fill(driver: BrowserDriver, plan: FillPlan): Promise<FillResult>
  verify(driver: BrowserDriver): Promise<Issue[]>
  submit(driver: BrowserDriver, gate: SubmitGate): Promise<SubmitResult>
}
```
`BrowserDriver` has two implementations: the extension's content script (user's browser) and Playwright (Auto runner). `plan` is pure and shared, so the same FillPlan is unit-tested once and executed by either runtime. `SubmitGate` enforces autonomy: in One-tap the extension never clicks submit; in Auto the runner submits only if the gate re-checks the lane policy at submit time and no challenge is present. Challenge detectors (reCAPTCHA iframe/badge, hCaptcha, Turnstile, email-code prompt, login wall) abort to needs-you; nothing ever interacts with a challenge.

Field mapping: each field gets a signature (ATS + normalized label + type + options hash). `field_mappings` caches signature → intent with confidence, so an LLM is consulted once per new field shape globally, not per application.

## 7. Question Intent pipeline

1. Normalize question text (lowercase, strip punctuation, collapse whitespace, remove company name).
2. Lexicon match (`intent_lexicon`: regex and phrase lists per intent) → confidence 0.99 on exact hit.
3. Embedding nearest-neighbour over intent exemplars → accept ≥ 0.90.
4. Sonnet 5.5 (low effort) classification with the intent list → accept ≥ 0.85, else `unknown`.
5. Unknown → needs-you; when the user answers, the observation is stored and may become a new exemplar after review.
Answer resolution: profile override → user answer → title-family pack answer → compose from facts (free text, provenance required) → needs-you. Risky intents (auth, sponsorship, EEO, veteran, disability, criminal, salary, relocation, AI attestation) only ever use a stored user-confirmed answer.

## 8. LLM gateway

- One function per *route* (e.g. `extractRequirements`, `mapField`, `tailorResume`, `answerFreeText`, `classifyEmail`, `coachFeedback`), each with a Zod output schema, a prompt file with a content hash, a model from the routing table, effort level, max tokens, and a budget class.
- Uses structured outputs; refusal and error handling; server-side fallbacks where available.
- Caching: Anthropic prompt caching for stable prefixes; a response cache keyed by (route, prompt hash, input hash) for deterministic routes like requirement extraction (shared across users because job text is public).
- Budgets: per-user daily token/cost budget and per-route global budget; over-budget calls fail closed with a typed error.
- PII minimization: routes declare the fields they need; the gateway rejects inputs with fields marked `never_llm` (EEO, disability, veteran, criminal, DOB, government IDs).
- Ledger: `llm_calls` row per call (no prompt or completion text stored in prod), with trace id.
- Test modes: `replay` (serve recorded responses from fixtures, default in CI), `record`, `live` (needs an explicit flag; never in CI).
- Prompt-injection defence: untrusted text (job descriptions, emails, web pages) is passed in clearly delimited blocks; routes that read untrusted text have no tools and output only schema-validated data; no route can trigger an action directly.

Runtime routing table (D-08, accepted: Sonnet 5.5 and Opus 5.5 only): Sonnet 5.5 at **low** effort → `extractRequirements`, `extractKnockouts`, `mapField`, `classifyIntent`, `classifyEmail`, `rerankMatches` (each behind deterministic rules and caching so the model runs only when rules can't decide); Sonnet 5.5 at medium/high effort → `parseResume`, `tailorResume`, `answerFreeText`, `coverLetter`, `draftStarStories`, `companyBrief` (T-601), `coachFeedback`, `draftOutreach`; Opus 5.5 → `weeklyStrategyNarrative`. Cost control without Haiku: rules first, per-job caching shared across users, field-mapping cache by signature, batch API (50% off) for non-urgent enrichment, prompt caching on stable prefixes.

## 9. Discovery pipeline

Scheduler → per-board fetch (ETag / If-Modified-Since, per-host rate limit, robots.txt for crawls) → raw payload hashed and stored by pointer → normalize to `jobs` → dedupe (company + normalized title + location + description simhash) → enrich once per job (requirements, knockouts, seniority, comp, remote type; cached) → embed → fan out to matching for profiles whose hard filters pass (SQL pre-filter, then vector recall). Freshness: closed detection on each refresh; ghost-job score from age, repost count and description churn.

## 10. Matching and application strength

`fit = w1·requirementCoverage + w2·seniorityFit + w3·compFit + w4·locationFit + w5·recency + w6·rerank` with knockouts as hard zeros; weights live in a versioned config and are tuned from outcomes (T-507). **Application strength** (shown per application) = fit × materials quality (provenance coverage, specificity, voice score) × timing (days since posting) × warm path (referral/contact available). Both are explainable: every component is stored on `matches`.

## 11. Inbox (D-04)

**D-04 accepted (2026-12-19): the primary path is OAuth `gmail.modify` from day one (T-504), with Google verification and CASA (T-513) before public launch.** The server-side worker uses Gmail push (Pub/Sub watch + history sync), classifies with T-502, stores no bodies, and only labels/archives with undo. The phased design below remains as the fallback for users who decline Gmail access (filter file) and for a stall in Google's approval (Apps Script, deferred).


Phase 1 generates `mailFilters.xml` from: the user's plus address, known ATS sender domains (`greenhouse-mail.io`, `hire.lever.co`, `ashbyhq.com`, …, maintained list), and a rejection phrase lexicon; rejection filter → label `Autopilot/Closed` + skip inbox; catch-all job filter → label `Autopilot` (stays in inbox). Phase 2 Apps Script runs in the user's account every 10 minutes over `label:Autopilot` mail: rules + optional consented classifier call with a minimized payload (sender domain, subject, first 500 chars with emails/phones redacted); label and archive only; undo log in a sheet the user owns; never touches verification codes. Phase 3 OAuth `gmail.modify` with the same classifier server-side, storing no bodies.

## 12. Insights and strategy

`outcome_facts` per application (lane, profile, title family, fit band, source, posting age at apply, resume variant, cover letter y/n, response, time to response, stage reached). Rates use beta-binomial posteriors with credible intervals so small samples don't produce confident advice. Recommendation rules (e.g. "One-tap applications in fit band 80+ get 3× the response of 60–70; raise threshold") are deterministic; the weekly narrative LLM may only restate computed numbers (validator checks every number appears in the stats payload).

## 13. Agents framework (W6)

`agents/runner` executes an agent plan as steps; every external effect is an `agent_action` in `pending_approval`; approval is per action by the user; budgets per run; kill switch per agent type; full action log in `audit_events`. Agents share the gateway, provenance validator and caps.

## 14. Performance budgets

| Path | Budget |
|---|---|
| API p95 read | < 150 ms |
| Job feed page (50 matches) | < 300 ms server time |
| Extension fill plan for a known form | < 1 s from page load to filled |
| Discovery refresh of 10k boards | < 30 min wall clock, ≤ 2 req/s per host |
| Tailoring per application | < 20 s, < $0.05 |
| Email classification (when rules can't decide) | < 3 s, < $0.005 |
