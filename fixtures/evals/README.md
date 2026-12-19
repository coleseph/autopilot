# Eval datasets

Datasets, rubrics and recordings for the LLM evaluation harness (`packages/evals`, T-113, design in `docs/design/T-113.md`).

Layout per route: `fixtures/evals/<route>/{eval.json, golden.jsonl, injection.jsonl, abuse.jsonl, recordings/, baseline.json}`.

- All data is synthetic or a public posting with the company renamed. No real user data, ever.
- Recordings must come from the AWS eval task (record or nightly), never from a hand-written file. Hand-written gateway fixtures stay in `packages/llm-gateway/fixtures`.
- Lowering a gate or removing cases in `eval.json` or `*.jsonl` is an invariant change: it needs the watchdog's review (`pnpm` prints what was relaxed via `thresholdsLowered`).
- A new route (see `packages/evals/src/coverage.test.ts`) adds its manifest and datasets in the same PR and removes its line from `NO_MANIFEST_YET`.
