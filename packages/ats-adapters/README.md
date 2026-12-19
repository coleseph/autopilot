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

## Ashby (T-407)

- `detect`: `https://jobs.ashbyhq.com/{org}/{job-uuid}[/application]`; the loopback fixture at `/ashby/{org}/{uuid}[/application]`. Plain http and look-alike hosts are rejected.
- `fetchSchema` is always null: Ashby's public API lists jobs only, with no question schema. The plan is built from the form on the page the user opened (`parseForm`, DOM only), so the extension is the only path that applies to Ashby.
- Only four fields have stable names (`_systemfield_name`, `_systemfield_email`, `_systemfield_resume`, `_systemfield_location`, `src/ashby/names.ts`) and map to intents exactly. Every other field id is a per-job UUID, so everything else maps by label and is never exact. EEO and demographic questions are classified S3 by label (gender, race, veteran, disability, orientation, pronouns, ...), so none is ever filled: each goes to needs-you (`s3_not_exact`).
- Phone is a custom question on Ashby, not a system field.

Tests: `src/ashby/ashby.e2e.test.ts` mirrors the Greenhouse suite over every T-007 Ashby variant: every non-challenge variant fills and submits through the non-prod SubmitGate; captcha, login and email-code variants abort without interacting; the DOM driver and the Playwright driver produce identical submissions; honeypot and duplicate fields are skipped; no typed or S3 value appears in a snapshot, DOM schema or trace.

Fidelity: fixture markup is unverified against live Ashby pages. Compare `parseForm` with a saved real page before the extension relies on it.
