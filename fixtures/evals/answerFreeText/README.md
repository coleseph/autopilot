# answerFreeText eval (T-404)

- **Generated files.** `golden.jsonl` and `eval.draft.json` come from `packages/evals/src/datasets/write-answer-free-text.ts` (cases in `answer-free-text.ts`). Do not edit by hand. To regenerate, run `pnpm --filter @autopilot/evals exec tsx src/datasets/write-answer-free-text.ts`. The tests fail when a file is stale.
- **Data.** Five invented people (the tailorResume personas) x four invented postings x the two composable intents (`why_this_role`, `describe_project`) give 40 golden cases. The input is exactly what the worker sends: the question, the selected facts, the posting, voice and length limit.
- **Ideal output.** Built by rule from the facts: first-person `experience` sentences that cite their fact, plus one `context` sentence that names the company and job title (why-this-role only). It is what `checkComposedAnswer` must accept with nothing dropped.
- **Injection set.** Lives with the gateway: `packages/llm-gateway/evals/injection/answer-free-text.json`.
- **Tests.** `packages/evals/src/datasets/answer-free-text.test.ts` checks, without a model:
  - every ideal output passes the validator with nothing dropped and at least one cited fact;
  - a planted fabricated claim (an invented number, an invented employer, a leadership claim) is dropped in all 40 cases;
  - the inputs parse against the route's field schemas, and S3-classified values never appear.
- **Manifest.** It stays `eval.draft.json` until the AWS eval task records this route.
