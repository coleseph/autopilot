# @autopilot/evals

Offline LLM evaluation harness (T-113). Design: `docs/design/T-113.md`.

- `parseManifest` / `parseCases` / `validateAgainstRoute`: manifests and JSONL datasets are validated against the route's own input and output schemas. Hard graders (`schema`, `banned`, `provenance`, `injection`) cannot be gated below 1.0.
- Graders return scores and closed codes, never model output: `schema`, `match` (exact, normalized text, set F1), `banned`, `provenance` (stand-in for core/provenance), `injection` (canary, forbidden strings, foreign links, side effects) and `rubric` (model judge behind the `RubricJudge` seam, with `calibrate`).
- `runRoute` runs cases through the gateway (no response cache), grades each outcome once per grader, and `scoreRoute` applies `min`, `maxDrop` against a baseline, and void states (`budget_exhausted`, `calibration_failed`) which count as failures.
- `assertWithinBudget` / `createCostMeter`: pre-run estimate and in-run cap. `summarize` / `writeSummary` / `assertNoContent`: score history without case content. `thresholdsLowered` reports relaxed manifests.
- `pnpm evals` runs every manifest in `fixtures/evals/` in replay mode (the gateway's `resolveMode` refuses live and record under `CI`). Live and record runs are for the AWS eval task.

Not here yet: the `gradeRubric` gateway route, the ECS task and S3 history (T-006 follow-up), `recordedBy` on recordings, and datasets for each route (owned by the item that adds the route; see `coverage.test.ts`).
