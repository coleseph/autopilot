# @autopilot/core

Pure domain logic: state machine, lane policy, scoring, provenance validator. Imports only `@autopilot/contracts`.

## Application state machine (T-107)

- `src/state-machine/table.ts` is the single source of truth for legal edges (doc 04 §4). `transition(app, { event, actor, reason?, resumeTo? })` validates one edge and returns the target state and its outbox side effects; it throws `InvalidTransitionError` (`edge_not_allowed`, `lane_required`, `resume_state_invalid`, `reason_required`).
- The database half is `applyTransition` in `@autopilot/db`; nothing else writes `applications.state` (migration 0006 triggers).
- Additions to doc 04 §4, chosen so real signals have a home: the user can `withdraw` anything still open except mid-submit; `mark_submitted_manually` covers extension-first and Manual lane submits; outcomes (`assessment`, `interview_requested`, `rejected`, `offer`) can arrive straight from `submitted` as well as `acknowledged`; a late reply can move `ghosted` to `interview_requested` or `rejected`.
- Tests: `transition.test.ts` checks every state × event pair against the table, the doc 04 edges, needs_you resume for every pre-submit state, terminal/reachability properties, and that every effect payload validates.

## Provenance validator (T-401)

- `src/provenance/validate.ts`: `validateTailoredResume(doc, ctx)` returns `{ ok, issues, coverage }`. A document may select, reorder and rephrase verified facts, never add to them. Block issues: a claim with no citation or citing a fact outside the citable set (`user_verified_at` set, not never-use) or another role; a number not in the cited facts or their metric; a posting term no cited fact supports; a scope or outcome word (led, managed, owned, drove, grew, cut, saved, first, only, revenue …) with no same-kind word in the cited facts; a capitalised name, acronym or dotted product or domain name the cited facts do not contain; heavy wording drift; a banned phrase; a header whose title, employer or dates differ from the stored role; a skill that is neither the user's nor a tool a fact names. Warnings: mild drift, voice rules, a supported posting term repeated in more than 3 claims.
- `dropFailingBullets` removes only failing claims so one bad bullet does not discard a document; header and skill issues are not repaired, the caller renders from stored data instead.
- `src/provenance/select.ts`: `selectFacts` decides deterministically which facts the model may cite (roles newest first, facts by posting-term support).
- Part 2 adds three more pieces:
  - `postingTermsFrom` derives the posting terms from the T-306 requirements.
  - `looksLikeInstruction` keeps instruction-shaped facts and tools away from the model (AB-05, AB-10).
  - `assembleTailoredResume` turns the `tailorResume` draft into a document. It copies headers from stored roles, keeps only offered roles, filters skills and drops failing bullets. A role left with no passing bullet falls back to its facts' own words.
- `toTailorRouteInput` builds the route input. Only selected facts are sent.
- Issue `detail` carries only codes, numbers, terms and ids, never fact or claim text.
- Tests: `provenance.test.ts`, including a planted fabricated bullet (AC 2), changed and written-out numbers, unsupported scope words and instructions planted in a fact.
