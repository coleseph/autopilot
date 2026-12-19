# @autopilot/ats-adapters

Vendor adapters built on `@autopilot/ats-core`. Each supplies only the vendor-specific parts; planning, filling, verifying and submitting are shared.

## Greenhouse (T-405)

- `detect`: `https://boards.greenhouse.io/{token}/jobs/{id}` and `job-boards.*`, US and EU; the loopback fixture at `/greenhouse/{token}/jobs/{id}`. Plain http real hosts are rejected.
- `fetchSchema`: Job Board API `GET /v1/boards/{token}/jobs/{id}?questions=true`, Zod-validated; unknown question types become `unsupported` fields (needs-you). Returns null for a closed job (404).
- `parseForm`: DOM fallback over a snapshot, and how the live page is matched at fill time.
- Fixed vendor names (`first_name`, `resume`, `job_application[gender]`, `gdpr_*` ...) are keyed by name and map to intents exactly (`src/greenhouse/names.ts`); EEO answers can only reach EEO fields this way. Demographic questions differ per job, so they map by label and always go to needs-you.

Tests: `src/greenhouse/greenhouse.e2e.test.ts` runs every T-007 Greenhouse variant in Chromium (`pnpm test:e2e`): API and DOM schemas agree; every non-challenge variant fills and submits through the non-prod SubmitGate; every challenge aborts with zero page actions; the same FillPlan in the DOM driver (injected bundle, as the extension runs it) and the Playwright driver produces identical submissions; honeypots and duplicate fields are not filled; S3 values never appear in traces.

Fidelity: the fixture markup is unverified against live Greenhouse pages (fixtures/ats/README.md). Before the extension relies on `parseForm` for a real page, compare it with a saved real page. In particular, live pages may style the file input as visually hidden, which the executor currently refuses to fill.

**Expected behaviour, do not "fix":** hosted Greenhouse application forms commonly load reCAPTCHA. The challenge detector then sends the run to needs-you before anything is filled, so many real Greenhouse applications will be One-tap or manual. That is the rule (CLAUDE.md: never interact with a CAPTCHA), not a bug. Product follow-up for T-410: explain it in the needs-you item.

## Lever (T-406)

- `detect`: `https://jobs.lever.co/{site}/{postingId}[/apply]` and `jobs.eu.lever.co`; the loopback fixture at `/lever/{site}/{postingId}[/apply]`. The posting id must be a UUID; plain http real hosts are rejected.
- `fetchSchema` always returns null: Lever's Postings API lists postings and accepts submissions but does not describe the form, so the schema comes from `parseForm` over a page snapshot (which is also how the live page is matched at fill time). A closed posting is a 404 page with no form (empty schema).
- Fixed vendor names (`name`, `email`, `phone`, `org`, `location`, `urls[LinkedIn|GitHub|Portfolio]`, `resume`, `eeo[gender|race|veteran|disability]`, `consent[store|marketing]`) map to intents exactly (`src/lever/names.ts`); `eeo[orientation]` and `eeo[pronouns]` are demographic, keyed by label and always go to needs-you. Custom questions are `cards[<uuid>][field<n>]` and map by label.
- Lever's single "Full name" field uses the intent `full_name`. **Follow-up for the answer catalog (T-404/T-205):** `full_name` (derive from first + last name) and `current_employer`/`linkedin_url`/`github_url`/`portfolio_url` need to be resolvable intents.
- Lever pages load hCaptcha; as with Greenhouse, the challenge detector sends such runs to needs-you before anything is filled. That is the rule, not a bug.

Tests: `src/lever/lever.e2e.test.ts` runs every T-007 Lever variant in Chromium (`pnpm test:e2e`), covering the same checks as Greenhouse: every non-challenge variant fills and submits through the non-prod SubmitGate; every challenge aborts with zero page actions; the same FillPlan in the DOM driver and the Playwright driver produces identical submissions; honeypots and duplicate fields are not filled; S3 values never appear in traces. Fixture markup is unverified against live Lever pages (fixtures/ats/README.md).

## Ashby (T-407)

- `detect`: `https://jobs.ashbyhq.com/{org}/{uuid}` and `/{org}/{uuid}/application`; the loopback fixture at `/ashby/{org}/{uuid}[/application]`. Plain http real hosts are rejected.
- `fetchSchema`: always null and makes no request. Ashby's public Job Postings API lists jobs, not application questions, so the schema always comes from the hosted page (`parseForm`). A closed job shows no form, so its schema has no fields.
- System fields (`_systemfield_name`, `_email`, `_resume`, `_location`) are keyed by name and map to intents exactly (`src/ashby/names.ts`); the full-name field maps to `legal_name`. Every other Ashby field has a per-form UUID name and is keyed by label.
- Ashby's EEO and demographic questions are UUID-named too, so they are classed S3 by a label lexicon that over-matches on purpose: a false hit only sends a field to needs-you, while a miss would treat an S3 question as S1. They are never filled by a fuzzy or model match; only a human-reviewed field mapping and a self-ID answer can fill one. Labels mentioning consent are classed `consent`.

Tests: `src/ashby/ashby.e2e.test.ts` runs every T-007 Ashby variant in Chromium. Fillable variants fill and submit through the non-prod SubmitGate; challenges abort with zero page actions; the closed job has no form; the Playwright and DOM drivers submit identical values; honeypots and duplicate fields are not filled; S3 values never appear in traces.

Fidelity: like Greenhouse, the fixture markup is unverified against live Ashby pages. Live Ashby forms are a React app that may use custom controls (styled buttons for yes/no, a combobox for location) instead of native inputs; compare `parseForm` against a saved real page before the extension relies on it.
