# 10 — Session dispatch

Computed from the dependency graph in doc 08. Nothing has landed yet, so the dispatch is given as **rounds**: every item in a round can run in parallel cloud sessions once every item in earlier rounds that it depends on has merged. Items also wait for any open decision they name (doc 03).

## 0. Before round 1

All product and platform decisions were answered on 2026-12-19 (doc 03) and recorded as ADRs in docs/adr by T-001, including the two engineering picks it owned: WorkOS AuthKit for auth (ADR-0006) and Amazon Transcribe for speech-to-text (ADR-0019, D-21). No item is blocked by an open decision. Round 1 starts as soon as the private repo `coleseph/autopilot` exists and is attached: T-001 (ADRs), T-002 (scaffold), T-005 (threat model) and T-007 (fixtures).

## 1. Rounds

| Round | Items (parallel) | Opus 5.5 | design→impl | Sonnet 5.5 | Decisions that must be answered first |
|---|---|---|---|---|---|
| 1 | T-001, T-002, T-005, T-007, T-701, T-706, T-707, T-709, T-710, T-711, T-712, T-715, T-719, T-726, T-727, T-733, T-801, T-802, T-803, T-804, T-805, T-806, T-807, T-808, T-809, T-811, T-812, T-813, T-814, T-815, T-818, T-819, T-820, T-950, T-951, T-952, T-953, T-954, T-955, T-965, T-822, T-824, T-833, T-989, T-990, T-991, T-998, T-835, T-844, T-845, T-847, T-852, T-857, T-861, T-862, T-890, T-891, T-892, T-893, T-979, T-980, T-981, T-982, T-864 | 16 | 13 | 35 | D-21, D-23, D-24, D-25, D-26, D-27, D-28, D-29 |
| 2 | T-003, T-004, T-006, T-008, T-101, T-108, T-702, T-703, T-704, T-713, T-714, T-716, T-720, T-721, T-722, T-723, T-724, T-725, T-729, T-730, T-810, T-816, T-817, T-956, T-958, T-961, T-966, T-975, T-821, T-823, T-831, T-1024, T-740, T-741, T-742, T-837, T-846, T-848, T-849, T-850, T-851, T-853, T-855, T-856, T-887, T-894, T-863 | 13 | 11 | 23 | D-25, D-26, D-27, D-28, D-31, D-36 |
| 3 | T-102, T-105, T-110, T-111, T-201, T-705, T-708, T-717, T-718, T-957, T-959, T-962, T-963, T-964, T-967, T-968, T-971, T-973, T-825, T-826, T-828, T-829, T-830, T-886, T-1010, T-832, T-836, T-838, T-840, T-865, T-866, T-869 | 8 | 11 | 13 | D-25, D-26, D-27, D-29, D-31, D-32, D-36 |
| 4 | T-103, T-104, T-106, T-107, T-112, T-202, T-728, T-731, T-732, T-969, T-972, T-827, T-984, T-759, T-1021, T-834, T-992, T-745, T-753, T-842, T-854, T-860, T-867, T-868 | 7 | 4 | 13 | D-25, D-27, D-31, D-36 |
| 5 | T-109, T-113, T-204, T-205, T-209, T-210, T-301, T-501, T-509, T-512, T-607, T-960, T-970, T-974, T-1011, T-1019, T-1022, T-743, T-752, T-758, T-870, T-872 | 5 | 6 | 11 | D-26, D-27, D-35, D-36 |
| 6 | T-203, T-206, T-207, T-302, T-303, T-304, T-305, T-502, T-606, T-976, T-977, T-978, T-1012, T-858, T-871, T-873, T-874 | 4 | 3 | 10 | D-28, D-36 |
| 7 | T-208, T-306, T-503, T-504, T-605, T-1013, T-1023, T-747, T-744, T-839, T-841, T-843 | 2 | 4 | 6 | D-37 |
| 8 | T-307, T-308, T-401, T-513, T-983, T-1014, T-994, T-859 | 4 | 2 | 2 | D-37 |
| 9 | T-309, T-402, T-403, T-404, T-1015, T-1017, T-1018, T-995, T-996 | 1 | 1 | 7 | D-37 |
| 10 | T-310, T-405, T-410, T-411, T-412, T-604, T-1016, T-746, T-997 | 2 | 3 | 4 | D-37 |
| 11 | T-311, T-406, T-407, T-408, T-409, T-505, T-507, T-748, T-749 | 1 | 3 | 5 | — |
| 12 | T-312, T-506, T-508, T-511, T-889, T-1020, T-754, T-750 | 2 | 1 | 5 | D-26, D-34 |
| 13 | T-510, T-601, T-603, T-993, T-755, T-756, T-757, T-751 | 2 | 4 | 2 | D-34 |
| 14 | T-602 | 0 | 1 | 0 | — |

Peak parallelism is round 1 with 64 items. Sizing the runner pool at 6–8 concurrent sessions keeps every round moving without starving reviews.

## 2. Round detail


### Round 1

| ID | Title | Model | Size | Depends on | Collision group | Decisions |
|---|---|---|---|---|---|---|
| T-001 | Lock decisions into ADRs | Opus 5.5 | M | — | `docs/adr` | D-21 |
| T-002 | Monorepo scaffold and repo rules | Sonnet 5.5 | M | — | `root config` | — |
| T-005 | Threat model and security requirements baseline | Opus 5.5 | M | — | `docs/security` | — |
| T-007 | Fake ATS fixture sites | Sonnet 5.5 | M | — | `fixtures/ats` | — |
| T-701 | Composition roots: runnable API, worker and admin processes | Opus 5.5 | L | — | `apps/*/src/main` | — |
| T-706 | Close postings that leave a board | Sonnet 5.5 (Opus review) | M | — | `packages/db/discovery` | — |
| T-707 | Applications list and detail API, and wire the pipeline screens to it | Sonnet 5.5 | M | — | `apps/api/applications` | — |
| T-709 | Shared store for auth state and rate limits | Opus 5.5 | M | — | `apps/api/auth/kv` | D-23 |
| T-710 | Process hardening: crash handlers, floating promises and trace ids | Sonnet 5.5 (Opus review) | S | — | `apps/api/server` | — |
| T-711 | Outbox dispatcher: visible failures, concurrency and no idle audit writes | Opus 5.5 | M | — | `apps/workers/workflows/dispatcher` | — |
| T-712 | LLM gateway: atomic budgets, shared spend and cache, typed retries | Opus 5.5 | M | — | `packages/llm-gateway` | — |
| T-715 | Database hot paths: indexes, round trips and a seeded benchmark | Sonnet 5.5 (Opus review) | M | — | `packages/db/indexes` | — |
| T-719 | Design system v2 and layout shell | Opus 5.5 design → Sonnet 5.5 impl | M | — | `packages/ui` | — |
| T-726 | Extension: embedded application forms and pairing that survives a restart | Opus 5.5 design → Sonnet 5.5 impl (Opus review) | M | — | `apps/extension` | D-24 |
| T-727 | Schema and repo tooling debt | Sonnet 5.5 (Opus review) | M | — | `packages/db/migrations/meta` | — |
| T-733 | ADR: native app client contract (docs only) | Opus 5.5 | S | — | `docs/adr` | — |
| T-801 | Session lookup no longer signs an active user out | Sonnet 5.5 (Opus review) | S | — | `apps/api/src/routing` | — |
| T-802 | The API sees the visitor's address, not the web server's | Opus 5.5 design → Sonnet 5.5 impl (Opus review) | M | — | `apps/web/src/lib` | — |
| T-803 | Deletion request revokes sessions; optional hooks cannot go unwired silently | Sonnet 5.5 (Opus review) | M | — | `apps/api/src/compose` | — |
| T-804 | Web sends HSTS and reports CSP violations | Sonnet 5.5 (Opus review) | S | — | `apps/web/lib/csp` | — |
| T-805 | Trace ids from the click to the worker to the model call | Opus 5.5 design → Sonnet 5.5 impl (Opus review) | M | — | `packages/db/src/outbox` | — |
| T-806 | Database: foreign-key indexes, pool wait limit and a column grant | Sonnet 5.5 (Opus review) | M | — | `packages/db/migrations` | — |
| T-807 | One query at a time on a transaction | Sonnet 5.5 (Opus review) | S | — | `tools/eslint` | — |
| T-808 | Coverage is measured and cannot fall | Sonnet 5.5 | M | — | `.github/workflows` | — |
| T-809 | Browser and system tests are part of the merge gate; nightly failures reach someone | Sonnet 5.5 (Opus review) | S | — | `.github/workflows` | — |
| T-811 | Web server actions tested against the real API | Sonnet 5.5 | M | — | `apps/web/src/app` | — |
| T-812 | Every acceptance criterion points at a test | Sonnet 5.5 | M | — | `tools/plan` | — |
| T-813 | Web performance budgets | Sonnet 5.5 | S | — | `apps/web/e2e` | — |
| T-814 | Test suite speed and flake control | Sonnet 5.5 | M | — | `vitest.config` | — |
| T-815 | Previous release runs on the new schema | Opus 5.5 design → Sonnet 5.5 impl (Opus review) | M | — | `tools/deploy` | — |
| T-818 | Lint warning budget and the largest files | Sonnet 5.5 | M | — | `eslint.config` | — |
| T-819 | Documentation and tooling drift | Sonnet 5.5 | S | — | `docs/plan` | — |
| T-820 | The database keeps an agent draft as it was approved | Opus 5.5 | S | — | `packages/db` | — |
| T-950 | Parallel crawl lanes | Opus 5.5 design → Sonnet 5.5 impl (Opus review) | L | — | `apps/workers/discovery` | — |
| T-951 | Connect the job feeds and source importers already built | Sonnet 5.5 (Opus review) | M | — | `packages/sources` | — |
| T-952 | A user is matched to a job once, however often it is posted | Sonnet 5.5 (Opus review) | S | — | `packages/db/match` | — |
| T-953 | Register of what each application site's terms allow | Opus 5.5 design → Sonnet 5.5 impl (Opus review) | M | — | `packages/core/policy` | D-25 |
| T-954 | Tell an invisible bot check from one that asks for something | Opus 5.5 | M | — | `packages/ats-core/dom` | D-26 |
| T-955 | One approval at setup that covers later sends | Opus 5.5 design → Sonnet 5.5 impl (Opus review) | L | — | `apps/api/applying` | D-25 |
| T-965 | Employer accounts, kept apart from candidate data | Opus 5.5 | L | — | `apps/employer` | D-27 |
| T-822 | One bad posting never blocks a board | Opus 5.5 | M | — | `packages/sources/ats` | — |
| T-824 | Processing keeps up with 300,000 jobs | Opus 5.5 | L | — | `apps/workers/enrich` | — |
| T-833 | Repair the nightly load and flake runs | Sonnet 5.5 | S | — | `apps/api/load` | — |
| T-989 | Job titles load by themselves on a new site | Sonnet 5.5 (Opus review) | S | — | `apps/workers/runtime` | — |
| T-990 | Check our form reader against real forms, without sending anything | Sonnet 5.5 (Opus review) | S | — | `tools/form-census` | — |
| T-991 | Only people cole invites can sign up during the beta | Sonnet 5.5 (Opus review) | M | — | `apps/api/auth` | — |
| T-998 | Ask once if we should never apply to the current employer | Sonnet 5.5 (Opus review) | M | — | `packages/core/policy` | — |
| T-835 | Design: events for students, schools and employers | Opus 5.5 | M | — | `docs/design/events` | D-28, D-29 |
| T-844 | Projects, education and volunteering count as experience | Opus 5.5 | M | — | `packages/db/tailoring` | — |
| T-845 | Prepare for the interview they will really have | Sonnet 5.5 | M | — | `packages/core/coach` | — |
| T-847 | Every interview is linked, on the calendar and in the right time zone | Sonnet 5.5 (Opus review) | L | — | `packages/db/interviews` | — |
| T-852 | A job card people can decide from | Sonnet 5.5 | M | — | `apps/web/jobs` | — |
| T-857 | A front door for each kind of visitor | Sonnet 5.5 | M | — | `apps/web/public` | — |
| T-861 | Generated files stop blocking merges | Opus 5.5 | M | — | `tools/merge` | — |
| T-862 | The plan tells the truth about half-built items | Sonnet 5.5 | S | — | `tools/plan` | — |
| T-890 | The production API can sign tokens with KMS and start | Opus 5.5 | M | — | `apps/api/auth` | — |
| T-891 | A first-deploy guide that works in order, with a tested permissions file | Opus 5.5 design → Sonnet 5.5 impl (Opus review) | S | — | `docs/runbooks/infra.md` | — |
| T-892 | The deploy workflow passes every setting the stacks read | Sonnet 5.5 (Opus review) | S | — | `.github/workflows/deploy.yml` | — |
| T-893 | Dependency updates arrive and can land | Opus 5.5 design → Sonnet 5.5 impl (Opus review) | S | — | `.github/dependabot.yml` | — |
| T-979 | Score a match with the model once, and again only when it changes | Opus 5.5 design → Sonnet 5.5 impl (Opus review) | M | — | `apps/workers/match` | — |
| T-980 | Model budgets that fit the plan and grow with users | Opus 5.5 design → Sonnet 5.5 impl (Opus review) | M | — | `packages/llm-gateway/budget` | — |
| T-981 | AWS budgets above the real floor, and fewer idle endpoints | Sonnet 5.5 (Opus review) | S | — | `infra/config` | — |
| T-982 | Write a cover letter only when the form can take one | Sonnet 5.5 (Opus review) | M | — | `apps/workers/draft` | — |
| T-864 | The facts a visitor gives, and the rules that pick the next question | Opus 5.5 design → Sonnet 5.5 impl (Opus review) | M | — | `packages/core/start` | — |

### Round 2

| ID | Title | Model | Size | Depends on | Collision group | Decisions |
|---|---|---|---|---|---|---|
| T-003 | CI pipeline and security gates | Opus 5.5 design → Sonnet 5.5 impl (Opus review) | M | T-002 | `.github/workflows` | — |
| T-004 | Cloud session environment and setup script | Sonnet 5.5 | S | T-002 | `scripts/setup` | — |
| T-006 | Infrastructure as code skeleton | Opus 5.5 | L | T-002 | `infra` | — |
| T-008 | Real-employer submission guard | Opus 5.5 | S | T-002 | `packages/ats-core/guard` | — |
| T-101 | Core data model, migrations and RLS policies | Opus 5.5 | L | T-002, T-005 | `packages/db/schema` | — |
| T-108 | API service skeleton and typed client | Opus 5.5 design → Sonnet 5.5 impl (Opus review) | M | T-002 | `apps/api/core` | — |
| T-702 | Deployable services: images, ECS services, migrations task and deploy pipeline | Opus 5.5 design → Sonnet 5.5 impl (Opus review) | L | T-701 | `infra/services` | — |
| T-703 | Scheduler for cross-user jobs, with leases and heartbeats | Opus 5.5 | M | T-701 | `apps/workers/workflows/scheduled` | — |
| T-704 | Draft workflow: consume workflow.draft through to ready for review | Opus 5.5 | L | T-701 | `apps/workers/draft` | — |
| T-713 | Enrichment cost and throughput | Opus 5.5 design → Sonnet 5.5 impl (Opus review) | M | T-712 | `apps/workers/enrich` | — |
| T-714 | Discovery at scale: shared politeness, adaptive cadence and batched writes | Opus 5.5 design → Sonnet 5.5 impl (Opus review) | L | T-709 | `packages/sources/core` | — |
| T-716 | File scanning off the request path | Opus 5.5 design → Sonnet 5.5 impl (Opus review) | M | T-701 | `apps/api/files` | — |
| T-720 | Apply the design system to existing screens | Sonnet 5.5 | M | T-719, T-707 | `apps/web/app` | — |
| T-721 | Profiles, preferences and experience screens | Sonnet 5.5 | L | T-719 | `apps/web/app/profiles` | — |
| T-722 | Answers, self-ID and voice screens | Sonnet 5.5 | M | T-719 | `apps/web/app/answers` | — |
| T-723 | Settings: security, billing, data and inbox screens | Sonnet 5.5 | L | T-719 | `apps/web/app/settings` | — |
| T-724 | Agents and Insights screens | Sonnet 5.5 | M | T-719 | `apps/web/app/agents` | — |
| T-725 | Web data loading: parallel fetches, streaming and one API helper | Sonnet 5.5 | M | T-707 | `apps/web/lib` | — |
| T-729 | Load and capacity baseline | Sonnet 5.5 | M | T-701, T-715 | `tools/load` | — |
| T-730 | Phone viewport e2e for the core screens | Sonnet 5.5 | S | T-719 | `apps/web/e2e` | — |
| T-810 | System regression pack: the journeys after the first one | Opus 5.5 | L | T-801, T-802 | `tools/system-test` | — |
| T-816 | Mutation testing on the invariant carriers | Sonnet 5.5 (Opus review) | M | T-808 | `tools/ci` | — |
| T-817 | The web tier logs, traces and alarms | Sonnet 5.5 (Opus review) | M | T-805 | `apps/web/src/instrumentation` | — |
| T-956 | Click rules: automatic unless terms or law need a person | Opus 5.5 | L | T-952, T-953, T-954, T-955 | `packages/core/policy` | D-25 |
| T-958 | Count which live forms carry a bot check, without sending anything | Sonnet 5.5 (Opus review) | M | T-954 | `tools/form-census` | D-26 |
| T-961 | Search across every job | Opus 5.5 design → Sonnet 5.5 impl (Opus review) | L | T-952 | `packages/db/jobs` | — |
| T-966 | Verify that an employer is who it says | Opus 5.5 design → Sonnet 5.5 impl (Opus review) | M | T-965 | `apps/api/employer` | D-27 |
| T-975 | Candidates choose if employers can find them | Opus 5.5 design → Sonnet 5.5 impl (Opus review) | L | T-965 | `packages/core/visibility` | D-28 |
| T-821 | Store postings from the board's list first, fetch details afterwards | Opus 5.5 | L | T-950, T-822 | `packages/sources/core` | — |
| T-823 | Fair turns between hiring systems, and waiting is not failing | Opus 5.5 | M | T-950 | `packages/sources/core` | — |
| T-831 | Matching finds the right jobs among 500,000 | Opus 5.5 | M | T-824 | `packages/db/matching` | — |
| T-1024 | Read Lever and Ashby forms before we prepare an application | Opus 5.5 | M | T-990 | `packages/ats-adapters` | D-36 |
| T-740 | Ask someone you know before we apply | Sonnet 5.5 (Opus review) | L | T-998 | `packages/core/queue` | — |
| T-741 | Start without a resume, from one thing you have done | Sonnet 5.5 (Opus review) | M | T-844 | `apps/web/experience` | — |
| T-742 | A work-search record for people on unemployment benefits | Sonnet 5.5 (Opus review) | M | T-847 | `apps/web/insights` | — |
| T-837 | Find an event, register, and be there on time | Sonnet 5.5 (Opus review) | M | T-835 | `apps/web/events` | — |
| T-846 | Introduce yourself: the 30-second, 90-second and why-us answers | Sonnet 5.5 (Opus review) | M | T-844 | `packages/core/coach` | — |
| T-848 | A full mock interview | Opus 5.5 design → Sonnet 5.5 impl (Opus review) | L | T-845 | `apps/web/practice` | — |
| T-849 | After the interview: debrief, thank you, next round | Sonnet 5.5 | M | T-847 | `apps/web/interviews` | — |
| T-850 | Compare offers and prepare to negotiate | Sonnet 5.5 | M | T-844 | `apps/web/offers` | — |
| T-851 | Interview questions for beginners, career changers and any field | Sonnet 5.5 | M | T-845 | `packages/intents/interview-packs` | — |
| T-853 | Onboarding that shows jobs in five minutes | Sonnet 5.5 (Opus review) | L | T-852 | `apps/web/onboarding` | — |
| T-855 | Honest signals for people who need sponsorship | Sonnet 5.5 | M | T-852 | `packages/core/sponsorship` | — |
| T-856 | Help for career changers and people who need work soon | Sonnet 5.5 | M | T-844 | `apps/web/profiles` | — |
| T-887 | Tests run once for each change, not once for each push | Opus 5.5 | M | T-861 | `tools/merge` | — |
| T-894 | A company a user adds cannot borrow another company's name | Opus 5.5 design → Sonnet 5.5 impl (Opus review) | M | T-951 | `packages/db/registry` | — |
| T-863 | A safe place for visitors without an account | Opus 5.5 | L | T-864 | `packages/db/guest` | D-31 |

### Round 3

| ID | Title | Model | Size | Depends on | Collision group | Decisions |
|---|---|---|---|---|---|---|
| T-102 | Request-scoped tenant isolation harness and drift test | Opus 5.5 | M | T-101 | `packages/db/tx` | — |
| T-105 | Audit log, tracing and redacting logger | Opus 5.5 design → Sonnet 5.5 impl (Opus review) | M | T-101 | `packages/observability` | — |
| T-110 | Web app shell and design system | Sonnet 5.5 | M | T-108 | `apps/web/layout` | — |
| T-111 | Typed config and feature flags | Sonnet 5.5 | S | T-101 | `packages/config` | — |
| T-201 | Pre-seeded title catalog | Sonnet 5.5 | M | T-101 | `packages/db/seed/titles` | — |
| T-705 | Match refresh triggers and fan-out | Opus 5.5 design → Sonnet 5.5 impl (Opus review) | M | T-703 | `packages/db/match-repo` | — |
| T-708 | Review actions: edit, approve cover template, approve and skip | Opus 5.5 design → Sonnet 5.5 impl (Opus review) | M | T-704 | `apps/api/applications/review` | — |
| T-717 | Notification delivery: senders, preferences and push subscription | Opus 5.5 design → Sonnet 5.5 impl (Opus review) | M | T-701, T-703 | `apps/workers/notify` | — |
| T-718 | Operational metrics, dashboards, alarms and SLOs | Opus 5.5 design → Sonnet 5.5 impl (Opus review) | M | T-701, T-703 | `infra/observability` | — |
| T-957 | The extension sends from the candidate's own browser | Opus 5.5 | XL | T-956 | `apps/extension` | D-25, D-26, D-36 |
| T-959 | Pilot gate and an off switch per hiring system | Opus 5.5 | M | T-956, T-958 | `tools/auto-gate` | D-26 |
| T-962 | Job board screens | Sonnet 5.5 | L | T-961, T-894 | `apps/web/jobs` | — |
| T-963 | Saved searches and alerts | Sonnet 5.5 (Opus review) | M | T-961 | `packages/db/saved-search` | — |
| T-964 | Public job and company pages | Opus 5.5 design → Sonnet 5.5 impl (Opus review) | M | T-961, T-894 | `apps/web/public` | — |
| T-967 | Employers claim or link the jobs they already have | Sonnet 5.5 (Opus review) | L | T-951, T-961, T-966 | `apps/employer/jobs` | D-27 |
| T-968 | Create a job and its application in the app | Opus 5.5 design → Sonnet 5.5 impl (Opus review) | L | T-961, T-966 | `apps/employer/builder` | D-27 |
| T-971 | A crawler that finds new job sources | Opus 5.5 design → Sonnet 5.5 impl (Opus review) | L | T-950, T-951, T-821, T-822, T-823 | `apps/workers/source-finder` | — |
| T-973 | More hiring systems, each after its terms are read | Sonnet 5.5 (Opus review) | L | T-950, T-821, T-822, T-823 | `packages/sources/ats` | — |
| T-825 | Read very large boards | Sonnet 5.5 (Opus review) | M | T-821, T-822 | `packages/sources/core` | — |
| T-826 | Write only what changed | Opus 5.5 | M | T-821 | `packages/db/jobs` | — |
| T-828 | Show how complete and fresh the job database is | Opus 5.5 design → Sonnet 5.5 impl (Opus review) | L | T-821, T-822 | `apps/admin/crawl` | — |
| T-829 | Keep the list of boards alive | Sonnet 5.5 (Opus review) | M | T-823 | `packages/sources/registry` | — |
| T-830 | Keep every location, hourly pay and work type | Sonnet 5.5 | M | T-822, T-831 | `packages/sources/ats` | — |
| T-886 | Matching finds as many jobs in one big city as anywhere | Opus 5.5 | M | T-831 | `packages/db/matching` | — |
| T-1010 | The automatic daily limit counts what people send themselves too | Opus 5.5 | S | T-956 | `packages/core/policy` | — |
| T-832 | A crawl rehearsal at full size, every night | Opus 5.5 | L | T-821, T-822, T-823, T-824 | `tools/crawl-sim` | — |
| T-836 | Schools and employers run their own events | Sonnet 5.5 (Opus review) | L | T-835, T-966 | `apps/employer/events` | D-29 |
| T-838 | Walk into the event prepared | Sonnet 5.5 (Opus review) | M | T-835, T-837, T-846 | `apps/web/events` | — |
| T-840 | In-person fairs: check in, share and remember | Sonnet 5.5 (Opus review) | M | T-835, T-837 | `apps/web/events` | D-29 |
| T-865 | True counts: jobs that fit, and jobs that depend on an answer | Opus 5.5 design → Sonnet 5.5 impl (Opus review) | L | T-863, T-864, T-961 | `packages/db/jobs` | D-32 |
| T-866 | Read what the visitor typed into facts | Opus 5.5 design → Sonnet 5.5 impl (Opus review) | M | T-863, T-864 | `packages/llm-gateway/routes` | D-31 |
| T-869 | Sign-up keeps everything the visitor said | Opus 5.5 | M | T-863, T-864 | `apps/api/auth` | — |

### Round 4

| ID | Title | Model | Size | Depends on | Collision group | Decisions |
|---|---|---|---|---|---|---|
| T-103 | Authentication, sessions and step-up MFA | Opus 5.5 design → Sonnet 5.5 impl (Opus review) | L | T-101, T-102, T-108 | `apps/api/auth` | — |
| T-104 | Field-level encryption and key management | Opus 5.5 | M | T-101, T-102, T-006 | `packages/crypto` | — |
| T-106 | LLM gateway | Opus 5.5 | L | T-101, T-105 | `packages/llm-gateway` | — |
| T-107 | Application state machine and durable workflows | Opus 5.5 | L | T-101, T-105 | `packages/core/state-machine` | — |
| T-112 | Observability wiring, dashboards and alerts | Sonnet 5.5 | S | T-105, T-006 | `infra/observability` | — |
| T-202 | Profiles (personas) with inheritance | Opus 5.5 design → Sonnet 5.5 impl (Opus review) | M | T-101, T-102, T-108 | `apps/api/profiles` | — |
| T-728 | Full-stack system test of the core journey | Opus 5.5 | L | T-703, T-704, T-705, T-706, T-707, T-708 | `tools/system-test` | — |
| T-731 | Installable web app and service-worker CSP for push | Sonnet 5.5 (Opus review) | S | T-717 | `apps/web/lib/csp` | — |
| T-732 | Phone-to-desktop handoff for applying | Opus 5.5 design → Sonnet 5.5 impl (Opus review) | M | T-707, T-708 | `apps/web/app/applications` | — |
| T-969 | Send applications to employers inside the app | Opus 5.5 | L | T-956, T-968 | `packages/core/delivery` | D-25, D-27 |
| T-972 | Read jobs from company websites | Sonnet 5.5 (Opus review) | L | T-950, T-971, T-821, T-822, T-823 | `packages/sources/sites` | — |
| T-827 | Keep the job table small: archive closed jobs | Opus 5.5 | M | T-826 | `packages/db/jobs` | — |
| T-984 | Tell people when a company that rejected them opens a better fit | Sonnet 5.5 (Opus review) | M | T-963 | `packages/db/saved-search` | — |
| T-759 | Our cloud sends first, and nobody has to install anything | Opus 5.5 | L | T-956, T-959 | `packages/core/policy` | D-36 |
| T-1021 | Say 'I sent it myself' on web and phone | Sonnet 5.5 (Opus review) | S | T-1010 | `apps/web/applications` | — |
| T-834 | From an empty database to a full one with one command | Sonnet 5.5 (Opus review) | M | T-951, T-824, T-828 | `tools/ops` | — |
| T-992 | Find civilian job titles from a military job | Sonnet 5.5 (Opus review) | S | T-201 | `apps/web/profiles` | — |
| T-745 | One approval for the resume, the letter and the answers | Sonnet 5.5 (Opus review) | S | T-708 | `apps/web/applications` | — |
| T-753 | Sales jobs: base pay and total pay shown apart | Sonnet 5.5 (Opus review) | M | T-830, T-852, T-962, T-968 | `packages/core/jobs/comp` | — |
| T-842 | Events on the phone | Sonnet 5.5 | M | T-837, T-838, T-840 | `apps/mobile/events` | — |
| T-854 | A path for students and new graduates | Sonnet 5.5 (Opus review) | M | T-830 | `packages/core/early-career` | — |
| T-860 | One work queue for operators | Sonnet 5.5 (Opus review) | M | T-966, T-828 | `apps/admin/queue` | — |
| T-867 | The landing page chat | Sonnet 5.5 (Opus review) | L | T-863, T-864, T-865, T-866 | `apps/web/public` | — |
| T-868 | A resume before the account | Opus 5.5 design → Sonnet 5.5 impl (Opus review) | M | T-863, T-866 | `apps/workers/resume` | D-31 |

### Round 5

| ID | Title | Model | Size | Depends on | Collision group | Decisions |
|---|---|---|---|---|---|---|
| T-109 | File storage service with malware scanning | Sonnet 5.5 (Opus review) | M | T-104, T-108 | `apps/api/files` | — |
| T-113 | LLM evaluation harness | Opus 5.5 design → Sonnet 5.5 impl | M | T-106 | `evals` | — |
| T-204 | Targets and preferences | Sonnet 5.5 | M | T-202 | `apps/api/preferences` | — |
| T-205 | Question Intent Library | Opus 5.5 | L | T-101, T-106 | `packages/intents` | — |
| T-209 | Voice profile and banned phrases | Sonnet 5.5 | S | T-106 | `apps/api/voice` | — |
| T-210 | Data export and account deletion | Opus 5.5 design → Sonnet 5.5 impl (Opus review) | M | T-104, T-105 | `apps/api/privacy` | — |
| T-301 | Source connector framework and URL resolver | Opus 5.5 | M | T-107, T-101 | `packages/sources/core` | — |
| T-501 | Plus-address and Gmail filter generator (fallback for users who decline Gmail access) | Sonnet 5.5 | M | T-202 | `packages/inbox/filters` | — |
| T-509 | Notifications | Sonnet 5.5 | M | T-107 | `apps/workers/notify` | — |
| T-512 | Support console with consented, audited access | Opus 5.5 design → Sonnet 5.5 impl (Opus review) | M | T-103, T-105 | `apps/admin` | — |
| T-607 | Agent runner and guardrails | Opus 5.5 | M | T-107, T-106 | `packages/agents` | — |
| T-960 | Show what was sent, what is waiting and why | Sonnet 5.5 | M | T-759 | `apps/web/applications` | — |
| T-970 | Applicant inbox for employers | Sonnet 5.5 (Opus review) | L | T-969 | `apps/employer/inbox` | D-27 |
| T-974 | Deliver applications into an employer's own hiring system | Opus 5.5 design → Sonnet 5.5 impl (Opus review) | L | T-967, T-969 | `packages/ats-connect` | D-27 |
| T-1011 | Press Send in our app, and the cloud sends it | Opus 5.5 | M | T-759 | `apps/api/auto-attempt` | D-36 |
| T-1019 | Send my own resume file, unchanged | Opus 5.5 design → Sonnet 5.5 impl (Opus review) | M | T-745, T-955 | `apps/web/profiles` | — |
| T-1022 | The cloud runner and forms with only an invisible bot check | Opus 5.5 | M | T-759, T-954, T-959 | `apps/runner` | D-26 |
| T-743 | Phone: email me the link to finish on a computer | Sonnet 5.5 (Opus review) | S | T-732 | `apps/web/applications` | — |
| T-752 | Start without knowing which job to look for | Sonnet 5.5 (Opus review) | L | T-854, T-856, T-961 | `packages/core/start-titles` | — |
| T-758 | Sales in any field: titles, track record, questions and a page | Sonnet 5.5 (Opus review) | L | T-753, T-857 | `packages/db/seed/titles` | D-35 |
| T-870 | From saved profile to automatic applying in the same conversation | Opus 5.5 design → Sonnet 5.5 impl (Opus review) | L | T-853, T-867, T-868, T-869 | `apps/web/onboarding` | — |
| T-872 | See where visitors stop | Sonnet 5.5 | M | T-867, T-869 | `apps/admin/funnel` | — |

### Round 6

| ID | Title | Model | Size | Depends on | Collision group | Decisions |
|---|---|---|---|---|---|---|
| T-203 | Resume ingestion into experience facts | Opus 5.5 design → Sonnet 5.5 impl (Opus review) | L | T-106, T-109 | `apps/workers/resume` | — |
| T-206 | Universal answer bank (standard questions) | Sonnet 5.5 (Opus review) | M | T-205, T-104 | `apps/web/answers` | — |
| T-207 | Title-family question packs | Sonnet 5.5 | M | T-205, T-201 | `packages/intents/packs` | — |
| T-302 | Greenhouse, Lever and Ashby board connectors | Sonnet 5.5 | M | T-301 | `packages/sources/ats` | — |
| T-303 | SmartRecruiters, Recruitee and Workable connectors | Sonnet 5.5 | M | T-301 | `packages/sources/ats` | — |
| T-304 | Company registry, seeding and board health | Sonnet 5.5 | M | T-301 | `packages/sources/registry` | — |
| T-305 | Aggregator connectors (licence-gated) | Sonnet 5.5 | M | T-301 | `packages/sources/aggregators` | — |
| T-502 | Email classifier and evaluation set | Opus 5.5 | L | T-106, T-113 | `packages/inbox/classifier` | — |
| T-606 | Content agent (LinkedIn and blog drafts) | Sonnet 5.5 | M | T-607 | `packages/agents/content` | — |
| T-976 | Virtual job fairs | Opus 5.5 design → Sonnet 5.5 impl (Opus review) | XL | T-970, T-975, T-835 | `apps/employer/fairs` | D-28 |
| T-977 | Employers search for people who are looking | Opus 5.5 design → Sonnet 5.5 impl (Opus review) | L | T-970, T-975 | `apps/employer/search` | D-28 |
| T-978 | System tests for the job board, zero-click and employer journeys | Opus 5.5 | L | T-960, T-962, T-967, T-970 | `tools/system-test` | — |
| T-1012 | Design: sign in on Workday with accounts we make | Opus 5.5 | M | T-1011 | `docs/design` | D-36 |
| T-858 | An employer's first hour, for a recruiter and for a shop owner | Sonnet 5.5 | M | T-968, T-969, T-970 | `apps/employer/home` | — |
| T-871 | A place for the paywall, switched off | Sonnet 5.5 (Opus review) | S | T-870 | `apps/api/billing` | — |
| T-873 | The same start in the phone app | Sonnet 5.5 | M | T-870 | `apps/mobile/onboarding` | — |
| T-874 | Exit gate: a stranger starts applying in one sitting | Opus 5.5 | M | T-828, T-834, T-870, T-872 | `tools/journeys` | — |

### Round 7

| ID | Title | Model | Size | Depends on | Collision group | Decisions |
|---|---|---|---|---|---|---|
| T-208 | Onboarding flow | Sonnet 5.5 | L | T-201, T-202, T-203, T-204, T-206, T-207, T-103 | `apps/web/onboarding` | — |
| T-306 | Job normalization and enrichment | Opus 5.5 design → Sonnet 5.5 impl (Opus review) | L | T-302, T-106, T-201 | `apps/workers/enrich` | — |
| T-503 | User-owned Apps Script triage (deferred; only if OAuth approval stalls) | Opus 5.5 design → Sonnet 5.5 impl (Opus review) | L | T-502, T-501 | `apps/apps-script` | — |
| T-504 | Gmail OAuth (gmail.modify) integration from day one | Opus 5.5 | L | T-502, T-104, T-103 | `apps/workers/gmail` | — |
| T-605 | Portfolio / personal site generator | Sonnet 5.5 | M | T-607, T-203 | `apps/workers/site` | — |
| T-1013 | Design: employers' replies without a Gmail connection | Opus 5.5 | M | T-502 | `docs/design` | D-37 |
| T-1023 | Store the closing date an employer gives | Sonnet 5.5 (Opus review) | S | T-302 | `packages/sources/greenhouse` | — |
| T-747 | Post to LinkedIn with one press | Opus 5.5 design → Sonnet 5.5 impl (Opus review) | L | T-606 | `packages/agents/content` | — |
| T-744 | Scan a shop's window sheet, answer first, account last | Opus 5.5 design → Sonnet 5.5 impl (Opus review) | L | T-858, T-863, T-964, T-969, T-991 | `apps/web/apply` | — |
| T-839 | Group sessions and networking, not only interviews | Sonnet 5.5 (Opus review) | L | T-976, T-836 | `apps/employer/events` | — |
| T-841 | After the event: follow up, and learn what came of it | Sonnet 5.5 | M | T-976, T-837 | `apps/web/events` | — |
| T-843 | Run the day: absent reps, access needs and help | Sonnet 5.5 (Opus review) | M | T-976, T-836 | `apps/employer/events` | — |

### Round 8

| ID | Title | Model | Size | Depends on | Collision group | Decisions |
|---|---|---|---|---|---|---|
| T-307 | Dedupe, freshness and ghost-job heuristics | Sonnet 5.5 | M | T-306 | `apps/workers/dedupe` | — |
| T-308 | Embeddings and vector index | Sonnet 5.5 | S | T-106, T-306 | `packages/db/vector` | — |
| T-401 | Tailoring pipeline with provenance validator | Opus 5.5 | L | T-203, T-209, T-306 | `packages/core/provenance` | — |
| T-513 | Google OAuth verification and CASA assessment | Opus 5.5 | M | T-504, T-005, T-006 | `docs/security/casa` | — |
| T-983 | Check a recruiter's email and turn it into a job card | Opus 5.5 design → Sonnet 5.5 impl (Opus review) | L | T-504 | `apps/workers/gmail` | — |
| T-1014 | Receive and sort employers' replies ourselves | Opus 5.5 | L | T-1013 | `apps/workers/inbound` | D-37 |
| T-994 | Publish and take down portfolio pages safely | Opus 5.5 design → Sonnet 5.5 impl (Opus review) | L | T-605 | `apps/workers/site` | — |
| T-859 | Exit gate: each persona finishes their journey | Opus 5.5 | L | T-832, T-841, T-848, T-853, T-854, T-858 | `tools/journeys` | — |

### Round 9

| ID | Title | Model | Size | Depends on | Collision group | Decisions |
|---|---|---|---|---|---|---|
| T-309 | Fit scoring and application strength | Opus 5.5 | L | T-308, T-202, T-204 | `packages/core/scoring` | — |
| T-402 | Resume renderer (PDF and DOCX) | Sonnet 5.5 | M | T-401 | `apps/workers/render` | — |
| T-403 | Cover letters | Sonnet 5.5 (Opus review) | M | T-401 | `apps/workers/cover` | — |
| T-404 | Form answer resolution and free-text answers | Opus 5.5 design → Sonnet 5.5 impl (Opus review) | M | T-205, T-401, T-202 | `packages/core/answers` | — |
| T-1015 | See employers' replies in the app | Sonnet 5.5 (Opus review) | M | T-1014 | `apps/web/inbox` | D-37 |
| T-1017 | Choose the application address, and set up a rule for your own | Sonnet 5.5 (Opus review) | L | T-1014 | `apps/web/settings` | D-37 |
| T-1018 | Launch without Google's approval, with Gmail switched off | Sonnet 5.5 (Opus review) | S | T-513 | `docs/security` | D-37 |
| T-995 | Build my page: from a person's facts to a page online | Sonnet 5.5 (Opus review) | L | T-994 | `apps/web/portfolio` | — |
| T-996 | Portfolio pages that look good, with pictures of the work | Sonnet 5.5 (Opus review) | L | T-994 | `apps/workers/site/themes` | — |

### Round 10

| ID | Title | Model | Size | Depends on | Collision group | Decisions |
|---|---|---|---|---|---|---|
| T-310 | Lane policy engine (Auto / One-tap / Manual) | Opus 5.5 | M | T-205, T-309 | `packages/core/policy` | — |
| T-405 | ATS adapter framework and Greenhouse adapter | Opus 5.5 | XL | T-007, T-008, T-404, T-107 | `packages/ats-core` | — |
| T-410 | Needs-you queue | Sonnet 5.5 | M | T-404, T-107 | `apps/web/today` | — |
| T-411 | Application snapshots and artifact history | Sonnet 5.5 (Opus review) | M | T-107, T-402 | `apps/api/applications` | — |
| T-412 | Review and approve screen | Sonnet 5.5 | M | T-401, T-404, T-110 | `apps/web/review` | — |
| T-604 | Outreach agent for top prospects | Opus 5.5 design → Sonnet 5.5 impl (Opus review) | M | T-607, T-309 | `packages/agents/outreach` | — |
| T-1016 | Forward employers' replies to the person's inbox | Opus 5.5 design → Sonnet 5.5 impl (Opus review) | M | T-1014, T-1015 | `apps/workers/inbound` | D-37 |
| T-746 | A blog on the portfolio page that keeps going | Opus 5.5 design → Sonnet 5.5 impl (Opus review) | L | T-995, T-606 | `apps/web/portfolio` | — |
| T-997 | From a finished page to applications that carry it | Sonnet 5.5 (Opus review) | M | T-995, T-865, T-869, T-870 | `apps/web/start` | — |

### Round 11

| ID | Title | Model | Size | Depends on | Collision group | Decisions |
|---|---|---|---|---|---|---|
| T-311 | Ranked queue and caps | Sonnet 5.5 (Opus review) | M | T-310 | `apps/api/queue` | — |
| T-406 | Lever adapter | Sonnet 5.5 (Opus review) | M | T-405 | `packages/ats-adapters/lever` | — |
| T-407 | Ashby adapter | Sonnet 5.5 (Opus review) | M | T-405 | `packages/ats-adapters/ashby` | — |
| T-408 | Browser extension (fill, review, user submits, save job) | Opus 5.5 design → Sonnet 5.5 impl (Opus review) | L | T-405, T-103 | `apps/extension` | — |
| T-409 | Auto lane cloud runner (off by default) | Opus 5.5 | L | T-405, T-310, T-006 | `apps/workers/auto-runner` | — |
| T-505 | Applications pipeline dashboard | Sonnet 5.5 | M | T-411, T-110 | `apps/web/applications` | — |
| T-507 | Outcome analytics and strategy recommendations | Opus 5.5 design → Sonnet 5.5 impl | L | T-411, T-502 | `packages/core/insights` | — |
| T-748 | Three people worth a note this week | Sonnet 5.5 (Opus review) | M | T-604, T-998 | `packages/agents/outreach` | — |
| T-749 | Send a person's own message from their Gmail under one approval | Opus 5.5 design → Sonnet 5.5 impl (Opus review) | L | T-604, T-998, T-740 | `packages/agents` | — |

### Round 12

| ID | Title | Model | Size | Depends on | Collision group | Decisions |
|---|---|---|---|---|---|---|
| T-312 | Jobs feed UI with lanes | Sonnet 5.5 | M | T-311, T-110 | `apps/web/jobs` | — |
| T-506 | Interview action queue | Sonnet 5.5 | M | T-502, T-504, T-505 | `apps/web/interviews` | — |
| T-508 | Billing, plans and usage metering | Opus 5.5 design → Sonnet 5.5 impl (Opus review) | M | T-103, T-311 | `apps/api/billing` | — |
| T-511 | Today (home) action dashboard | Sonnet 5.5 | M | T-505, T-507 | `apps/web/today` | — |
| T-889 | The extension fills forms with an invisible bot check, and the person presses Submit | Opus 5.5 | S | T-408, T-954 | `apps/extension` | D-26 |
| T-1020 | Add applications made outside Autopilot | Sonnet 5.5 (Opus review) | M | T-505, T-1010 | `apps/web/applications` | — |
| T-754 | Fill forms the person sends, first SmartRecruiters and Workable | Opus 5.5 | XL | T-408, T-953, T-990 | `apps/extension` | D-34 |
| T-750 | Tell people you know before or after you apply | Sonnet 5.5 (Opus review) | L | T-749 | `apps/web/agents` | — |

### Round 13

| ID | Title | Model | Size | Depends on | Collision group | Decisions |
|---|---|---|---|---|---|---|
| T-510 | Launch security and compliance gate | Opus 5.5 | M | T-408, T-504, T-513, T-508, T-210 | `docs/security` | — |
| T-601 | Interview prep pack | Opus 5.5 design → Sonnet 5.5 impl | L | T-506, T-401 | `apps/workers/coach` | — |
| T-603 | Follow-up agent | Sonnet 5.5 | M | T-607, T-506 | `packages/agents/followup` | — |
| T-993 | Employers buy seats for people they lay off | Opus 5.5 design → Sonnet 5.5 impl (Opus review) | L | T-508, T-991 | `apps/api/billing` | — |
| T-755 | Fill Paylocity forms, the person sends | Sonnet 5.5 (Opus review) | M | T-754 | `packages/ats-adapters` | D-34 |
| T-756 | Fill Workday forms after the person signs in, the person sends | Opus 5.5 | XL | T-754 | `packages/ats-adapters` | D-34 |
| T-757 | Fill Taleo, Oracle Recruiting and iCIMS forms, the person sends | Opus 5.5 design → Sonnet 5.5 impl (Opus review) | XL | T-754 | `packages/ats-adapters` | D-34 |
| T-751 | Write to recruiters and employees we found, switched off until cleared | Opus 5.5 design → Sonnet 5.5 impl (Opus review) | L | T-750, T-748 | `packages/agents/outreach` | — |

### Round 14

| ID | Title | Model | Size | Depends on | Collision group | Decisions |
|---|---|---|---|---|---|---|
| T-602 | Voice practice mode with STAR feedback | Opus 5.5 design → Sonnet 5.5 impl (Opus review) | L | T-601, T-109 | `apps/web/coach` | — |

## 3. Collision groups (serialize merges)

Items that touch the same hot area must not edit it concurrently. Two sessions in the same group coordinate by merge order (lower ID first unless a dependency says otherwise).

| Hot area | Items |
|---|---|
| `.github/dependabot.yml` | T-893 |
| `.github/workflows` | T-003, T-808, T-809 |
| `.github/workflows/deploy.yml` | T-892 |
| `apps/*/src/main` | T-701 |
| `apps/admin` | T-512 |
| `apps/admin/crawl` | T-828 |
| `apps/admin/funnel` | T-872 |
| `apps/admin/queue` | T-860 |
| `apps/api/applications` | T-411, T-707 |
| `apps/api/applications/review` | T-708 |
| `apps/api/applying` | T-955 |
| `apps/api/auth` | T-103, T-991, T-890, T-869 |
| `apps/api/auth/kv` | T-709 |
| `apps/api/auto-attempt` | T-1011 |
| `apps/api/billing` | T-508, T-993, T-871 |
| `apps/api/core` | T-108 |
| `apps/api/employer` | T-966 |
| `apps/api/files` | T-109, T-716 |
| `apps/api/load` | T-833 |
| `apps/api/preferences` | T-204 |
| `apps/api/privacy` | T-210 |
| `apps/api/profiles` | T-202 |
| `apps/api/queue` | T-311 |
| `apps/api/server` | T-710 |
| `apps/api/src/compose` | T-803 |
| `apps/api/src/routing` | T-801 |
| `apps/api/voice` | T-209 |
| `apps/apps-script` | T-503 |
| `apps/employer` | T-965 |
| `apps/employer/builder` | T-968 |
| `apps/employer/events` | T-836, T-839, T-843 |
| `apps/employer/fairs` | T-976 |
| `apps/employer/home` | T-858 |
| `apps/employer/inbox` | T-970 |
| `apps/employer/jobs` | T-967 |
| `apps/employer/search` | T-977 |
| `apps/extension` | T-408, T-726, T-957, T-889, T-754 |
| `apps/mobile/events` | T-842 |
| `apps/mobile/onboarding` | T-873 |
| `apps/runner` | T-1022 |
| `apps/web/agents` | T-750 |
| `apps/web/answers` | T-206 |
| `apps/web/app` | T-720 |
| `apps/web/app/agents` | T-724 |
| `apps/web/app/answers` | T-722 |
| `apps/web/app/applications` | T-732 |
| `apps/web/app/profiles` | T-721 |
| `apps/web/app/settings` | T-723 |
| `apps/web/applications` | T-505, T-960, T-1020, T-1021, T-743, T-745 |
| `apps/web/apply` | T-744 |
| `apps/web/coach` | T-602 |
| `apps/web/e2e` | T-730, T-813 |
| `apps/web/events` | T-837, T-838, T-840, T-841 |
| `apps/web/experience` | T-741 |
| `apps/web/inbox` | T-1015 |
| `apps/web/insights` | T-742 |
| `apps/web/interviews` | T-506, T-849 |
| `apps/web/jobs` | T-312, T-962, T-852 |
| `apps/web/layout` | T-110 |
| `apps/web/lib` | T-725 |
| `apps/web/lib/csp` | T-731, T-804 |
| `apps/web/offers` | T-850 |
| `apps/web/onboarding` | T-208, T-853, T-870 |
| `apps/web/portfolio` | T-746, T-995 |
| `apps/web/practice` | T-848 |
| `apps/web/profiles` | T-1019, T-992, T-856 |
| `apps/web/public` | T-964, T-857, T-867 |
| `apps/web/review` | T-412 |
| `apps/web/settings` | T-1017 |
| `apps/web/src/app` | T-811 |
| `apps/web/src/instrumentation` | T-817 |
| `apps/web/src/lib` | T-802 |
| `apps/web/start` | T-997 |
| `apps/web/today` | T-410, T-511 |
| `apps/workers/auto-runner` | T-409 |
| `apps/workers/coach` | T-601 |
| `apps/workers/cover` | T-403 |
| `apps/workers/dedupe` | T-307 |
| `apps/workers/discovery` | T-950 |
| `apps/workers/draft` | T-704, T-982 |
| `apps/workers/enrich` | T-306, T-713, T-824 |
| `apps/workers/gmail` | T-504, T-983 |
| `apps/workers/inbound` | T-1014, T-1016 |
| `apps/workers/match` | T-979 |
| `apps/workers/notify` | T-509, T-717 |
| `apps/workers/render` | T-402 |
| `apps/workers/resume` | T-203, T-868 |
| `apps/workers/runtime` | T-989 |
| `apps/workers/site` | T-605, T-994 |
| `apps/workers/site/themes` | T-996 |
| `apps/workers/source-finder` | T-971 |
| `apps/workers/workflows/dispatcher` | T-711 |
| `apps/workers/workflows/scheduled` | T-703 |
| `docs/adr` | T-001, T-733 |
| `docs/design` | T-1012, T-1013 |
| `docs/design/events` | T-835 |
| `docs/plan` | T-819 |
| `docs/runbooks/infra.md` | T-891 |
| `docs/security` | T-005, T-510, T-1018 |
| `docs/security/casa` | T-513 |
| `eslint.config` | T-818 |
| `evals` | T-113 |
| `fixtures/ats` | T-007 |
| `infra` | T-006 |
| `infra/config` | T-981 |
| `infra/observability` | T-112, T-718 |
| `infra/services` | T-702 |
| `packages/agents` | T-607, T-749 |
| `packages/agents/content` | T-606, T-747 |
| `packages/agents/followup` | T-603 |
| `packages/agents/outreach` | T-604, T-748, T-751 |
| `packages/ats-adapters` | T-1024, T-755, T-756, T-757 |
| `packages/ats-adapters/ashby` | T-407 |
| `packages/ats-adapters/lever` | T-406 |
| `packages/ats-connect` | T-974 |
| `packages/ats-core` | T-405 |
| `packages/ats-core/dom` | T-954 |
| `packages/ats-core/guard` | T-008 |
| `packages/config` | T-111 |
| `packages/core/answers` | T-404 |
| `packages/core/coach` | T-845, T-846 |
| `packages/core/delivery` | T-969 |
| `packages/core/early-career` | T-854 |
| `packages/core/insights` | T-507 |
| `packages/core/jobs/comp` | T-753 |
| `packages/core/policy` | T-310, T-953, T-956, T-759, T-1010, T-998 |
| `packages/core/provenance` | T-401 |
| `packages/core/queue` | T-740 |
| `packages/core/scoring` | T-309 |
| `packages/core/sponsorship` | T-855 |
| `packages/core/start` | T-864 |
| `packages/core/start-titles` | T-752 |
| `packages/core/state-machine` | T-107 |
| `packages/core/visibility` | T-975 |
| `packages/crypto` | T-104 |
| `packages/db` | T-820 |
| `packages/db/discovery` | T-706 |
| `packages/db/guest` | T-863 |
| `packages/db/indexes` | T-715 |
| `packages/db/interviews` | T-847 |
| `packages/db/jobs` | T-961, T-826, T-827, T-865 |
| `packages/db/match` | T-952 |
| `packages/db/match-repo` | T-705 |
| `packages/db/matching` | T-831, T-886 |
| `packages/db/migrations` | T-806 |
| `packages/db/migrations/meta` | T-727 |
| `packages/db/registry` | T-894 |
| `packages/db/saved-search` | T-963, T-984 |
| `packages/db/schema` | T-101 |
| `packages/db/seed/titles` | T-201, T-758 |
| `packages/db/src/outbox` | T-805 |
| `packages/db/tailoring` | T-844 |
| `packages/db/tx` | T-102 |
| `packages/db/vector` | T-308 |
| `packages/inbox/classifier` | T-502 |
| `packages/inbox/filters` | T-501 |
| `packages/intents` | T-205 |
| `packages/intents/interview-packs` | T-851 |
| `packages/intents/packs` | T-207 |
| `packages/llm-gateway` | T-106, T-712 |
| `packages/llm-gateway/budget` | T-980 |
| `packages/llm-gateway/routes` | T-866 |
| `packages/observability` | T-105 |
| `packages/sources` | T-951 |
| `packages/sources/aggregators` | T-305 |
| `packages/sources/ats` | T-302, T-303, T-973, T-822, T-830 |
| `packages/sources/core` | T-301, T-714, T-821, T-823, T-825 |
| `packages/sources/greenhouse` | T-1023 |
| `packages/sources/registry` | T-304, T-829 |
| `packages/sources/sites` | T-972 |
| `packages/ui` | T-719 |
| `root config` | T-002 |
| `scripts/setup` | T-004 |
| `tools/auto-gate` | T-959 |
| `tools/ci` | T-816 |
| `tools/crawl-sim` | T-832 |
| `tools/deploy` | T-815 |
| `tools/eslint` | T-807 |
| `tools/form-census` | T-958, T-990 |
| `tools/journeys` | T-859, T-874 |
| `tools/load` | T-729 |
| `tools/merge` | T-861, T-887 |
| `tools/ops` | T-834 |
| `tools/plan` | T-812, T-862 |
| `tools/system-test` | T-728, T-810, T-978 |
| `vitest.config` | T-814 |

Shared-schema rule: every item that adds tables does so in its own schema module file and its own migration; migrations are timestamped; a session rebases and regenerates its migration if another landed first. Any item touching `packages/db` announces its migration in the PR title.

## 4. Per-item working protocol

1. Pick an item whose round is open, whose dependencies are merged (check `git log`), whose decisions have ADRs, and that no open PR already holds.
2. State the item and why before writing code.
3. Read: CLAUDE.md → item block → cited ADRs/design artifact → files it names.
4. For design→impl items: if `docs/design/T-xxx.md` is missing, you are the Opus design session; write it and stop. If it exists, implement against it.
5. Write tests from the acceptance criteria first, then code.
6. Run the package's tests and `pnpm verify`; open a PR titled `T-xxx: <title>` with the acceptance checklist ticked.
7. If the item touches an invariant carrier (doc 09 §3), request the Opus review.
8. If the code contradicts the item block, stop and report instead of improvising.

## 5. Paste-ready session prompt

```text
You are a {MODEL} implementation session on Autopilot (repo coleseph/autopilot).

Read, in order: CLAUDE.md; docs/plan/10_SESSION_DISPATCH.md §4; your item's block in docs/plan/08_IMPLEMENTATION_ROADMAP.md; the ADRs in docs/adr and any docs/design/T-xxx.md it cites; then the code it names. Do not read the rest of the plan unless the block points you there.

Your item: {T-xxx}. Confirm its dependencies are merged (git log) and no open PR holds it. If it is an 'Opus design -> Sonnet impl' item and docs/design/{T-xxx}.md does not exist, you are the design session: write the design artifact (types, interfaces, edge cases, pending test names) and open a PR with only that.

Definition of done: the block's acceptance criteria and tests, plus docs/plan/06_ENGINEERING_STANDARDS.md §6. Security rules in docs/plan/05_SECURITY_MODEL.md are binding. Never submit to a real employer, never touch a CAPTCHA or bot challenge, never call a model SDK outside packages/llm-gateway, never write applications.state outside the state machine, never add a user table without RLS.

Stage files by explicit path. Commit as 'T-xxx: summary'. Open a PR; request an Opus review if you touched an invariant carrier. If the code contradicts the block, stop and report.
```
