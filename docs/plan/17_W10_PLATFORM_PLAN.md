# 17 — W10 plan: job board, zero-click applying and employers

Filed 2026-12-25 from cole's direction the same day: build a job board across many sources, automated applying, and a network of candidates and employers together. Items T-950 to T-978 are in doc 08; runner lists are in doc 18. The research behind it is in the project's document "Job board, auto-apply and employer network plan".

Ids start at T-950 because several tests and the ADR lint expect three-digit ids and W9 (mobile) ends at T-943.

## What the code does today

| Area | Finding | Item |
|---|---|---|
| Crawling | one leased job for the fleet, 50 boards per 5 minutes; about 600 boards an hour against 1,980 needed for 9,000 boards | T-950 |
| Other feeds | three aggregator readers, the directory import, page discovery and user-added boards have no caller | T-951 |
| Matching | ignores `jobs.duplicate_of` | T-952 |
| Applying | One-tap by default; the extension may not submit; any bot-check marker stops an attempt | T-953 to T-960 |
| Job board | no search or browse | T-961 to T-964 |
| Employers | nothing | T-965 to T-970, T-974 |
| New sources | nothing looks for them | T-971 to T-973 |
| Network and fairs | nothing | T-975 to T-977 |

## Order

1. **Run what exists:** T-950, T-951, T-952. The AWS deploy is cole's step (docs/runbooks/infra.md).
2. **Zero-click:** T-953, T-954, T-955, then T-956, then T-957; T-958 after T-954; then T-959 and T-960.
3. **Job board:** T-961, then T-962, T-963, T-964.
4. **Employer posting:** T-965, T-966, then T-967 and T-968, then T-969 and T-970.
5. **Coverage:** T-971, T-972, T-973.
6. **Hiring system connections:** T-974.
7. **Network:** T-975, then T-976 (fairs) and T-977 (candidate search).

Steps 2 to 5 can run side by side. T-978 is the wave's exit gate.

## What the terms say (read 2026-12-25)

Readings of page extracts, not legal advice; employers can add their own terms. This seeds the register in T-953.

| System | Finding | Zero-click |
|---|---|---|
| Greenhouse | the [MyGreenhouse agreement](https://my.greenhouse.io/users/agreement) bans automated means for people using that account; nothing found for applying without one | yes, never through a MyGreenhouse login |
| Lever | [terms](https://www.lever.co/legal/terms-of-service) cover employer customers; no automation clause found | yes |
| Ashby | [terms](https://www.ashbyhq.com/terms) bind employer customers; no candidate terms found | yes |
| SmartRecruiters | [terms](https://www.smartrecruiters.com/legal/terms-of-use/) ban automatic access to other users' data; nothing on sending your own application | after a lawyer's check |
| Workable | [job board terms](https://jobs.workable.com/terms) ban putting "any form of software or scripts onto the Website" | after a lawyer's check |
| Workday | [site terms](https://workday.com/en-us/legal/site-terms.html) ban apps that interact with its sites without consent, where they apply; needs an account | no, one click |
| All others | not read | no, until read |

## The pilot (T-958, T-959)

1. Open about 200 live forms per system, send nothing, and record which checks load.
2. Send 20 watched applications per system from cole's own account.
3. Count employer confirmations as success, compared with applications sent by hand.
4. Open the system to others only when its record is complete; turn it off if confirmations fall.

No published, audited success rate for zero-click sending on employers' public forms was found, so this pilot is the evidence.

## Open choices, proceeding on the recommendation (D-22)

| Choice | Recommendation |
|---|---|
| Candidate visibility (D-28) | off by default, anonymous until the candidate accepts |
| Model for reading every job | keep reading only jobs that match a user (T-713); ADR-0008 stands |
| Who pays | candidates for tools, employers for access; a candidate never pays to be seen |
| Ranking candidates for employers | filters only, no scores |

## For a lawyer, before the related item opens to the public

- California Civil Code 1812.500 on job listing services, and the candidate-paid plan (2010 text read; check the current one).
- Employment-agency licensing for the employer side, for example New York General Business Law 171.
- Hiring-algorithm laws in Colorado, New York City, California and Illinois (T-977).
- Showing full crawled job descriptions (T-964), the blocked-question list (T-968) and how long an employer keeps a withdrawn application (T-969).
