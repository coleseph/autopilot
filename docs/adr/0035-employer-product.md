# ADR-0035 — Employers link their jobs or create them in the app, in a separate product area

- **Status:** Accepted
- **Date:** 2026-12-25
- **Deciders:** cole
- **Source:** D-27

## Context

cole wants three products together: a job board across many sources, automated applying, and a network of candidates and employers with job fairs. Employers who post in the app give applications a route with no outside form. Nothing on the employer side exists today, and it puts a new kind of user next to very sensitive candidate data.

## Options

1. Employers link existing postings (or let us read them) and can create a job and its application in the app; a separate app, sign-in audience and database role.
2. The same features inside the candidate app, with roles on one account system.
3. Connections to hiring systems only, with no posting in the app.

## Decision

Option 1. cole decided what employers can do; the separation is the engineering recommendation, taken under D-22.

- A verified employer claims or links the jobs it has, with recorded permission, or builds a job and application form in the app.
- Linking gives us the job and not a way to deliver an application, so the employer also chooses delivery: in the app, by email notice, or into its hiring system. That choice is what makes the job zero-click.
- `apps/employer` has its own audience and a database role with no grant on candidate tables. An employer sees only a copy that the candidate's own action created.

## Consequences

- A new trust boundary: T-965 extends the threat model before any employer feature ships.
- Employers never see where else a candidate applied, results, inbox data, fit scores or self-ID answers by person.
- Candidate search and fairs come last and wait on D-28 (visibility off by default).
- Open for a lawyer: employment-agency licensing, the candidate-paid plan and hiring-algorithm laws (doc 17).

## Unblocks

T-965, T-966, T-967, T-968, T-969, T-970, T-974.
