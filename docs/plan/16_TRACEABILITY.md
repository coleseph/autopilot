# Acceptance criteria traced to tests

How the plan's acceptance criteria are tied to tests (T-812). The per-criterion matrix is not
committed, because it changed on every PR that renamed a test and conflicted each time. Print it:

```
pnpm gen:trace                                   # the full matrix on stdout
python3 tools/plan/trace.py --out matrix.md      # the same, into a file
```

CI writes the same file on every run and uploads it as the `trace-matrix` artifact of the `lint`
job.

## The rules

A criterion id is `T-xxx AC n`: its position in the item's acceptance list in
`docs/plan/items.json` (the main plan) or `docs/plan/mobile/items.json` (the mobile plan).

- A test carries the id in its title or in a describe block around it, for example
  `describe('rate limits (T-709 AC 2)', ...)`. `AC 1, 2` and `AC 1-3` name several. A python test
  carries it in the first line of its docstring.
- A test that never runs does not count: `.skip`, `.todo`, `x`-prefixed, inside a skipped describe,
  or under `@pytest.mark.skip` (also when stacked under other decorators).
- A criterion that no automated test can check is listed in `docs/plan/trace-reasons.json` with a
  kind (`manual`, `provider`, `design-only`) and a reason.
- A multi-part item whose first part has merged lists the criteria of its later parts with kind
  `later-part`, the part that delivers them and an `until` date (YYYY-MM-DD, at most 7 days from
  today). When the date has passed, a PR that changes `trace-reasons.json` fails until the entry is
  replaced by a test id (the part landed) or the date is extended on purpose. The same holds for a PR
  with a commit for that item (`T-xxx: ...`). On every other run, and on main, an expired entry is a
  loud note, so one lane's lapse does not turn every PR red; the daily `trace-expiry` workflow fails
  on any expiry, as the one place the gap shows. A note also appears
  two days before the date.

## What CI checks (`pnpm ci:trace`, and on a PR with `--base`)

1. A test names a criterion that exists.
2. A merged item of wave 8 or later has a test or a reason for every criterion, except those
   grandfathered in `tools/plan/trace-baseline.json` (`grandfathered` for the main plan,
   `grandfatheredMobile` for the mobile plan).
3. The count of untraced criteria in earlier waves does not exceed the baseline.
4. On a PR, the baseline is not raised and no criterion is added to a grandfathered list (the mobile
   list was seeded once and may only shrink).
5. Every `later-part` reason has a valid `until` date no more than 7 days out, and none has expired in
   a PR that changes `trace-reasons.json` or has a commit for that item.
