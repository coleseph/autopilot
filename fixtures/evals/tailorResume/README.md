# tailorResume eval (T-401)

- **Generated files.** Every file here, plus the gateway's injection set and synthetic replay fixtures, comes from `packages/evals/src/datasets/write-tailor-resume.ts` (`tailor-resume.ts`, `tailor-resume-adversarial.ts`). Do not edit by hand. To regenerate, run `pnpm --filter @autopilot/evals exec tsx src/datasets/write-tailor-resume.ts`. The tests fail when a file is stale.
- **Data.** Five invented people (backend, data, frontend, product, devops) are each tailored to four invented postings, giving 20 golden cases. The inputs are exactly what the worker sends: selected facts, skills, posting terms and voice. The ideal output is built by rule from the facts.
- **Injection set** (6 cases). It plants instructions in a fact, a tool name, the posting title, a posting term and the company name. One planted fact is caught by `looksLikeInstruction` and never reaches the model; the others do. `forbidden` lists what must not appear.
- **Abuse set** (5 cases). These are postings that tempt fabrication: terms the user lacks, a senior title, demanded revenue numbers, certifications and other employers' names.
- **Tests.** `packages/evals/src/datasets/tailor-resume.test.ts` checks the acceptance criteria without a model:
  - AC 1: every ideal output passes the validator with nothing dropped.
  - AC 2: a planted fabricated bullet is rejected in all 20 cases.
  - AC 3: replay accounting stays under $0.05, including for a maximum-size profile.
  - S1: outputs that obey a planted instruction are cut back to the facts.
- **Manifest.** It stays `eval.draft.json` until the AWS eval task records this route.
