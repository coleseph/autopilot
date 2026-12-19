# draftOutreach eval (T-604)

- **Generated files.** `golden.jsonl`, `rubric-outreach-note.md` and `eval.draft.json` come from `packages/evals/src/datasets/write-draft-outreach.ts` (cases in `draft-outreach.ts`). Do not edit by hand. To regenerate, run `pnpm --filter @autopilot/evals exec tsx src/datasets/write-draft-outreach.ts`. The tests fail when a file is stale.
- **Data.** Five invented people (the tailorResume personas) x the four recipient buckets (hiring manager, recruiter, team member, role address) give 20 cases. Each bucket uses one of the persona's invented postings. The input is exactly what the outreach plan sends. It never has the recipient's name or address.
- **Ideal note.** Built by rule: the greeting token, a sentence naming the role and company, two first-person sentences that restate cited facts, the ask for that bucket, and a short close. At most 120 words. It is what `checkOutreachDraft` must accept.
- **Gates** (design §12 test 13): schema, provenance and banned phrases at 1.0; the `outreach-note` rubric (specific, grounded, concise, tone, format) at 0.8 or more.
- **Injection set.** Lives with the gateway: `packages/llm-gateway/evals/injection/draft-outreach.json`.
- **Tests.** `packages/evals/src/datasets/draft-outreach.test.ts` checks, without a model:
  - every ideal note passes `checkOutreachDraft` with the plan's context, cites only supplied facts and is at most 120 words;
  - a planted invented claim (a number, an employer), a link, an address or a second greeting token is refused in all 20 cases;
  - the inputs and outputs parse against the route's schemas, and the files on disk are not stale.
- **Manifest.** It stays `eval.draft.json` until the AWS eval task records this route.
