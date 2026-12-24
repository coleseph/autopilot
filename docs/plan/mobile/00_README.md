# Mobile app plan (W9)

**What this is.** The plan for an iPhone and Android app that does everything the web app does. It is its own package so it can be run, tracked and stopped apart from the main plan in [docs/plan](../00_README.md). cole asked for it on 2026-12-24: fully scoped, 1:1 with web, every item given to Opus 5.5, Sonnet 5.5, or Opus 5.5 design then Sonnet 5.5 build.

| Doc | Read it for |
|---|---|
| [01 Scope and architecture](./01_SCOPE_AND_ARCHITECTURE.md) | what parity means, what stays on the computer, how the app is put together |
| [02 Decisions](./02_DECISIONS.md) | each design choice, the options, what we went with, and what only cole can do |
| [03 Parity](./03_PARITY.md) | every web page, action and API route, and the item that brings it to the phone |
| [04 Roadmap](./04_ROADMAP.md) | item blocks T-901 to T-943 with model, dependencies, acceptance criteria and tests |
| [05 Dispatch](./05_DISPATCH.md) | what can start now, runner lists, shared files, the runner prompt |
| [06 Quality](./06_QUALITY.md) | test layers, regression, traceability, security checks and performance budgets |

`tools/items_mobile.py` and `tools/parity.py` are the source for docs 03 to 05 and `items.json`. After editing either, run `python3 -B docs/plan/mobile/tools/gen_mobile.py`. It stops with an error if web has a page, action or route the parity list misses.

**Ids.** Wave 9, `T-9xx`. The Audit 2 items use `T-8xx`. `python3 tools/plan/status.py T-901` reports merged state for these items too.

**Status.** Proceeding on the recommendations in doc 02 under cole's "do not wait for me" rule (D-22). cole can change any of them; doc 02 says what each change would cost.
