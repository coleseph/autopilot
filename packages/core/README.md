# @autopilot/core

Pure domain logic: state machine, lane policy, scoring, provenance validator. Imports only `@autopilot/contracts`.

## Application state machine (T-107)

- `src/state-machine/table.ts` is the single source of truth for legal edges (doc 04 §4). `transition(app, { event, actor, reason?, resumeTo? })` validates one edge and returns the target state and its outbox side effects; it throws `InvalidTransitionError` (`edge_not_allowed`, `lane_required`, `resume_state_invalid`, `reason_required`).
- The database half is `applyTransition` in `@autopilot/db`; nothing else writes `applications.state` (migration 0006 triggers).
- Additions to doc 04 §4, chosen so real signals have a home: the user can `withdraw` anything still open except mid-submit; `mark_submitted_manually` covers extension-first and Manual lane submits; outcomes (`assessment`, `interview_requested`, `rejected`, `offer`) can arrive straight from `submitted` as well as `acknowledged`; a late reply can move `ghosted` to `interview_requested` or `rejected`.
- Tests: `transition.test.ts` checks every state × event pair against the table, the doc 04 edges, needs_you resume for every pre-submit state, terminal/reachability properties, and that every effect payload validates.
