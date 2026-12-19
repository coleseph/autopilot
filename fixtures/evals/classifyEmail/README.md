# classifyEmail eval (T-502)

- `golden.jsonl` is derived from `../email/labelled.jsonl` by `packages/inbox/src/classifier/derive-golden.ts`. It holds the messages the rules leave to the model, in the exact minimized form the route receives. Re-derive it after any change to the rules or the labelled set (`--check` is part of the inbox tests).
- `injection.jsonl` (TM-INB-04) and `abuse.jsonl` (AB-12) are hand-written.
- The manifest is `eval.draft.json` until the first recordings exist. Recordings can only come from the AWS eval task (T-113 design section 6), and the PR replay job would fail without them. Once the task records this route, rename the manifest to `eval.json` and remove `classifyEmail` from `NO_MANIFEST_YET`. The draft is already parsed and validated in `packages/evals` coverage tests.
- `match` grades the `category` key only (`keys`), because the confidence is not labelled.
- The classifier-level gate (rules, guards and adversarial models over the whole labelled set) runs in CI today: `packages/inbox/src/classifier/classifier.eval.test.ts`.
