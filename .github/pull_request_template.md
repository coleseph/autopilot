## Item

T-xxx: <title> (docs/plan/08_IMPLEMENTATION_ROADMAP.md)

## Summary

## Acceptance criteria

<!-- Copy from the item block and tick each. Name the criterion id and the test that checks it,
     for example `T-812 AC 2: tools/plan/test_trace.py`. A test carries its id in its title
     (`describe('rate limits (T-709 AC 2)', ...)`); CI fails a merged wave 8 criterion with no test.
     A criterion no test can check goes in docs/plan/trace-reasons.json. -->

- [ ]

## Tests

<!-- Tests named in the item block. -->

- [ ]

## Test changes

<!-- Only when an existing test, limit or gate changed (`pnpm merge:lock` lists them): what changed
     and why the old check was wrong or no longer applies. The watchdog approves this section. -->

## Definition of done (doc 06 section 6)

- [ ] `pnpm verify` green
- [ ] Traces and audit events for new sensitive actions
- [ ] ADR / README / runbook updated where needed
- [ ] Opus review requested if an invariant carrier was touched
- [ ] Reachable from a UI, API or worker path

## Safety

- [ ] No real-employer submission, no CAPTCHA handling, no direct model SDK use, no S3-class data logged
