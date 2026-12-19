# 01 — Executive summary

## The product in one paragraph
Autopilot is a personal digital recruiter. A user picks the titles they want, builds one or more **profiles** (personas with their own titles, resume variant, targets and autonomy), fills in a reusable application profile (standard questions, voluntary self-ID, title-specific question packs) and uploads a resume that becomes an **experience bank** of verifiable facts. Autopilot then hunts postings across company ATS boards and licensed feeds, scores each one with an explained fit score, sorts it into **Auto**, **One-tap** or **Manual**, tailors materials that cite the user's own facts, fills applications (in the user's browser, or unattended only where it is provably safe), keeps the inbox clean, tracks every application's outcome, recommends strategy changes from real results, queues interviews for scheduling, coaches the user for each interview, and runs approval-gated agents for follow-ups, outreach and personal marketing.

## Five research findings that change the brief
1. **Unattended cloud submission is riskier than the brief assumed.** Greenhouse forms carry invisible reCAPTCHA by default and Greenhouse "Real Talent" flags bots and mass applications. A cloud browser applying for a user risks silent spam-flagging. Recommendation: **extension-first** (the user's own browser, user clicks submit) with a narrow Auto lane that is off by default (D-02).
2. **Greenhouse's public API returns the full application form** (`questions=true`: every field, type, option, EEOC and demographic block, GDPR flags), so form understanding can be API-first and deterministic for the biggest ATS, with DOM parsing as fallback.
3. **Gmail's restricted-scope assessment (CASA) looks far cheaper than the brief's $15k–$75k**: current lab list prices are roughly $0.5k–$5.4k per year. Plus a zero-scope Phase 1 idea: apply with the user's own **plus address** (`you+jobs@gmail.com`) so a generated filter can scope all job mail exactly (D-04).
4. **The disability self-ID form (CC-305) was retired on 2026-09-21**, while veteran self-ID remains. Onboarding asks the user to choose every voluntary self-ID answer (decline is allowed); answers are encrypted and never shown to an AI.
5. **A ready seed exists for titles and companies.** O*NET 31.1 (CC BY 4.0) has 54,295 job titles; an open CC BY directory maps 9,935 companies to their Greenhouse, Lever and Ashby boards.

## How cole's design challenges are answered
| Challenge | Answer in the plan |
|---|---|
| Journey after first login (titles, application, targets) | Title catalog (T-201), profiles (T-202), resume → facts (T-203), Question Intent Library (T-205), universal answer bank with self-ID defaults (T-206), title-family question packs (T-207), targets (T-204), resumable onboarding (T-208); journey in doc 07 §1 |
| Gmail filtering | Full Gmail access from day one (D-04, accepted): OAuth `gmail.modify` with push sync, no email bodies stored, label/archive only with undo (T-504); Google verification + CASA before launch (T-513); conservative classifier with an eval gate (T-502); filter-file fallback for users who decline (T-501) |
| Overall UI, profiles, lanes | IA in doc 07 §2; lanes policy engine (T-310) with visible reasons; profiles with inheritance (T-202) |
| Always hunting, many channels | Connector framework + resolver (T-301), six ATS families, JSON-LD crawler, licensed aggregators, saved URLs (T-302–T-305) |
| Application strength and strategy | Explained fit + application strength (T-309), outcome analytics with honest confidence ranges and one-click recommendations (T-507) |
| Interview action queue | Inbox events → interview queue with scheduling links (T-506) |
| Agents | Approval-gated agent runner (T-607), follow-ups, outreach, portfolio site, content drafts (T-603–T-606) |
| Interview coach | Prep pack with likely questions and a STAR story bank built from real facts (T-601), voice practice with STAR rubric feedback from day one (T-602) |

## The plan at a glance
- **75 items in 7 waves** (W0 foundations → W6 coach and agents), 28 critical and 32 high priority.
- **Models:** 21 items pure Opus 5.5, 18 Opus 5.5 design → Sonnet 5.5 implementation, 36 pure Sonnet 5.5; Sonnet writes code for 54 of 75 items; 22 Sonnet items get a short Opus review because they touch security-critical code. Roughly 51 Opus sessions, 63 Sonnet sessions and 22 reviews [estimate].
- **Parallelism:** 14 dependency rounds; peak round has 9 parallel items; a pool of 6–8 concurrent cloud sessions keeps it moving (doc 10).
- **Security-forward:** ASVS 5.0 Level 2 target, Postgres RLS on every user table, per-user envelope encryption, model calls only through a budgeted gateway, provenance validation on every generated claim, real-employer submission guard, CI security gates from day one, launch gate with an external pen test (doc 05).
- **Public beta** after the W5 gate (T-510). W6 follows.

## What I need from cole
The decisions in doc 03 (★ D-02 submission surface first), confirmation that D:\ is the Crucial D9 (D-17), and approval to create the private repo `coleseph/autopilot` (D-18). Round 1 (ADRs, scaffold, threat model, fixtures) starts the moment those are answered.
