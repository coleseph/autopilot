# Autopilot — rules for every session

Read docs/plan/00_README.md, then your item's block in docs/plan/08_IMPLEMENTATION_ROADMAP.md.

Never:

- submit to a real employer from tests, dev or staging; adapters submit only when ENV=prod and the SubmitGate passes
- solve, bypass or interact with any CAPTCHA, bot challenge, email code or login wall; abort to needs_you. A form whose only check is invisible may be submitted undisguised, and only through SubmitGate once T-954 is merged and the system's T-959 pilot switch is on (ADR-0034). The extension may fill a form whose only check is invisible, without touching the check, when a person presses Submit (T-889, ADR-0034). One email code may be shown: Gmail's own confirmation of a forwarding address, once, to the signed-in person who started that set-up, when DKIM passes for google.com and it names their own account; it is never entered, opened, logged or sent to a model by us (ADR-0043)
- automate LinkedIn, Indeed or Glassdoor
- invent experience: every generated claim carries fact IDs and passes the provenance validator
- auto-delete user email; label/archive only, with undo
- call a model SDK directly; use packages/llm-gateway
- write applications.state except via core/state-machine.transition
- log or send to a model any field classified S3 (EEO, disability, veteran, criminal, DOB, IDs)
- add a user-owned table without an RLS policy in the same migration

Always:

- Zod-validate every boundary; default-deny authorization
- emit trace ids and audit events for sensitive actions
- prefer deterministic code over LLM calls where the structure is known
- write the failing test first for bug fixes
- stage files by explicit path; commit as `T-xxx: summary`
- use expand/contract migrations; never edit a merged migration
- land a PR with `pnpm merge:prep --queue`; never renumber migrations or merge by hand (docs/runbooks/merge-queue.md)
- every web page, server action and API route has a row in docs/plan/mobile/tools/parity.py (`python3 tools/plan/parity.py` prints parity and fails on drift); a `done` row is one file docs/plan/mobile/parity-status/<slug>.json (feature, screen, test) naming an existing screen and test
- when an existing test, limit or gate has to change, say why under `## Test changes` in the PR

## Commands

- `pnpm verify` runs typecheck, lint, format check, unit tests and boundary checks. It must pass before every PR.
- `pnpm boundaries` runs dependency-cruiser (rules in `.dependency-cruiser.cjs`, self-test in `tools/boundaries`).

## Layout and boundaries

See docs/plan/04_ARCHITECTURE.md section 2. `apps/*` may import `packages/*`; packages never import apps; `packages/core` imports only `packages/contracts`; `apps/mobile` imports only `packages/contracts`, `packages/core` and `packages/app-client`, its dependencies sit on `apps/mobile/deps-allowlist.json`, and it runs jest-expo (`pnpm test:mobile`), never Vitest; llm-gateway is imported only through its `src/index.ts`.

## Definition of done

docs/plan/06_ENGINEERING_STANDARDS.md section 6. Security rules in docs/plan/05_SECURITY_MODEL.md are binding.
