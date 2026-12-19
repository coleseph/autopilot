# Autopilot planning package (Plan 1)

**What this is.** The implementation plan for Autopilot, built the same way as the BF Xcape audit package: research first, then design decisions, a target architecture and security model, a wave-ordered roadmap with `T-xxx` item blocks, a model execution plan (Opus 5.5 vs Sonnet 5.5), and a session dispatch list so parallel cloud sessions can pick up work without colliding.

**Inputs.** `/mnt/project-files/auto-apply-project-brief.md` (the brief), cole's kickoff message of 2026-12-18 (the expanded vision: title selection, full application profile, profiles/personas, three job lanes, digital-recruiter loop, strategy recommendations, interview action queue, agents, interview coach), and web research done 2026-12-18 (sources inline in doc 02).

**Status.** Draft for cole's review. Nothing in the repo yet (no repository exists). Decisions in doc 03 are marked `PROPOSED` until cole answers; items that depend on an open decision are `BLOCKED` in doc 09.

## Reading order

| Doc | Title | Read it for |
|---|---|---|
| [01](./01_EXECUTIVE_SUMMARY.md) | Executive summary | the shape of the product, the research findings that change the brief, the wave plan at a glance |
| [02](./02_FEATURE_RESEARCH.md) | Feature research | per-feature findings (table stakes + cole's expansions), with sources and what each means for the build |
| [03](./03_DESIGN_DECISIONS.md) | Design decisions | every decision cole needs to make, options, recommendation, what it blocks |
| [04](./04_ARCHITECTURE.md) | Target architecture | modules, data model, state machine, job lanes, ATS adapters, LLM gateway, runtime model routing |
| [05](./05_SECURITY_MODEL.md) | Security model | data classification, threat model, controls, ASVS mapping, CI security gates |
| [06](./06_ENGINEERING_STANDARDS.md) | Engineering standards | testable/traceable/secure/fast rules, definition of done, repo CLAUDE.md draft |
| [07](./07_UX_SPEC.md) | UX spec | first-login journey, information architecture, every screen and what it owns |
| [08](./08_IMPLEMENTATION_ROADMAP.md) | Roadmap | waves W0–W6, item blocks with model/size/depends/acceptance/tests/files |
| [09](./09_MODEL_EXECUTION_PLAN.md) | Model execution plan | Opus 5.5 vs Sonnet 5.5 per item, review checkpoints, token budget rules |
| [10](./10_SESSION_DISPATCH.md) | Session dispatch | parallel rounds, collision groups, per-item protocol, paste-ready session prompt |
| [11](./11_RUNNER_HIT_LISTS.md) | Runner hit lists | nine-runner parallel execution: per-runner ordered task lists, runner protocol, merge rule, watchdog routine, start prompts |
| items.json, tools/ | Machine-readable items | `tools/items.py` is the source of truth for docs 08–10; edit it and run `python3 tools/gen.py` to regenerate |

## ID conventions

- Decisions: `D-01` … `D-20` (doc 03). ADRs written from them: `ADR-0xx` in the repo's `docs/adr/`.
- Roadmap items: `T-0xx` (W0), `T-1xx` (W1) … `T-6xx` (W6). The hundreds digit is the filing wave. Refer to items only by ID; do not renumber.
- Lanes (parallel work streams): `P` platform, `S` security, `D` data and discovery, `A` apply engine, `U` user-facing UI, `I` inbox and insights, `C` coach and agents.
- Status tags in doc 02: **[Verified]** read from a primary source on 2026-12-18; **[Vendor]** a vendor or third-party claim; **[Estimate]** my own estimate.

## Where things live (cole's storage rule)

- Anything that must be in the cloud is in the cloud: this package lives in the project's shared files; code will live in a private GitHub repo; runtime data in the chosen cloud (D-01).
- Anything local goes on the Crucial D9 drive, never the laptop's internal disk. D:\ appears to be that drive (it already holds `DockerData`, `WSL` and `BF Xcape`); see D-17 to confirm. Nothing from this plan has been written to the laptop.
- The laptop's own Linux workspace for Claude refused to start because the internal disk is nearly full (it needs up to 17 GB), which is another reason all build and test work runs in cloud sessions.
