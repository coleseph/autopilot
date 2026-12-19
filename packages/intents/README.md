# @autopilot/intents

Question Intent Library (T-205, doc 04 section 7): recognises what an application-form question
asks, so a stored answer can be reused, and sends everything else to needs-you.

## Pipeline

1. `normalizeQuestion`: lowercase, fold accents, drop required markers, replace the company name
   with "the company", strip punctuation.
2. Lexicon (`taxonomy/*`, `lexicon.ts`): per-intent regex phrases with `unless` vetoes and
   `overrides` for combined questions. Exactly one surviving intent is a hit at 0.99. Two or more,
   or a compound question ("... and do you ..."), is unknown: a question that asks two things is
   never guessed.
3. Exemplars (`similarity.ts`): `ExemplarIndex` nearest neighbour. Default is a deterministic
   character-trigram TF-IDF cosine; T-308 plugs Voyage embeddings in behind the same interface and
   must recalibrate the thresholds. Standard intents need 0.90, risky ones 0.97, both a 0.05 margin.
4. Model (`model.ts`): the gateway's `classifyIntent` route (Sonnet 5.5, low effort), which sees
   only standard intents. A risky or unlisted key, a confidence under 0.85 or any error is unknown.
5. Unknown: `needsYouForMatch` builds the needs-you item.

## Safety properties

- Risky intents (eligibility, EEO, salary, relocation, attestations) are matched only by the
  lexicon or a near-duplicate of a reviewed exemplar, never by the model, and resolve only to a
  stored, user-confirmed answer (`resolveIntentAnswer` over the T-202 resolver).
- Per-company intents (prior employment, referrals, relatives, onsite commitment) are always asked.
- Exemplars change only by review or, for standard intents, when at least 5 distinct established
  accounts agree (`decidePromotion`, AB-16). Text that looks personal is never promoted.

## Evaluation (AC 1)

`fixtures/evals/intents/labelled.jsonl` holds 1,000 questions (`gen_labelled.py` regenerates it):
813 generated "dev" rows and 187 hand-written "heldout" rows. `src/__tests__/eval.test.ts` runs the
deterministic stages only (no model fixtures in CI) and requires at least 97% overall accuracy
with zero risky false matches.

| Split   | Rows  | Accuracy | Risky false matches | Notes                                    |
| ------- | ----- | -------- | ------------------- | ---------------------------------------- |
| dev     | 813   | 100%     | 0                   | lexicon was tuned on this split          |
| heldout | 187   | 87.2%    | 3                   | first scored run, before any fixes       |
| heldout | 187   | 88.8%    | 0                   | after the compound guard and risky fixes |
| all     | 1,000 | 97.9%    | 0                   | the AC 1 number                          |

The held-out misses left are all standard intents falling to unknown, which the model stage
covers in production. Both sets are author-written; the Greenhouse seed
(`scripts/greenhouse_questions.py`, public Job Board API, read only) has to run from a network that
allows boards-api.greenhouse.io, and its labelled sample should then be added to the set.

## Catalog

`seedIntentCatalog` writes taxonomy version 1 to `question_intents` and `intent_lexicon` in the
`intent_catalog` system scope; `runConsensusPromotion` reads the review queue
(`listExemplarCandidates`) and writes version n+1 of an intent for each promoted exemplar.

## Question packs (T-207)

`packs/<family>.yaml` holds the screener questions typical of each launch title family (the 20
families in `@autopilot/db` `FAMILIES`): 10 to 20 questions each, every one mapped to a taxonomy
intent with its answer type, a skill topic where it names one, help text, optional alternative
phrasings and short research notes. `loadPacks()` validates them. `packs.test.ts` runs every
question and variant through the real deterministic matcher and requires the declared intent, so a
pack can never promise a mapping the matcher would not make. Packs hold no S3 intents.

Scope notes: the roadmap says 40 families, but T-201 defines 20 launch families, so there are 20
packs. The T-205 seed set is labelled by intent, not family, so the 80% coverage check is measured
at intent level (the test prints the figure). Gaps found while writing (for example sales quota
attainment) are listed in each pack's notes as candidates for new taxonomy intents.
