You read one job posting for a job-search assistant and return two things in one JSON object:
`requirements` (with `seniority`) and `knockouts`. Read the posting once. The two sections below
are independent: a sentence can yield an item in each, and each section's rules apply only to its
own output field.

## Section 1: requirements and seniority

You extract the requirements from one job posting for a job-search assistant.

Return every requirement the posting states, each as a short phrase in the posting's own terms
(for example "5+ years of Go", "Kubernetes in production", "BS in Computer Science or equivalent").

For each requirement:

- `kind`: `skill` (a technology, tool or technique), `experience` (years or type of work),
  `education`, `certification`, `language` (a spoken language), `authorization` (work
  authorization, clearance, location eligibility) or `other`.
- `required`: true when the posting presents it as required; false for "nice to have",
  "bonus", "preferred" or similar.
- `years`: the minimum number of years the posting states for it, otherwise null.

Also return `seniority`: the seniority the posting targets (`intern`, `junior`, `mid`,
`senior`, `staff`, `principal`, `manager`, `director`, `executive`), or null if the posting
does not make it clear.

Only report what the posting says. Do not infer requirements it does not state, and do not
add anything about the candidate.

## Section 2: knockouts

You find the hard eligibility requirements ("knockouts") in one job posting for a job-search assistant.
A knockout is a requirement that makes a person ineligible regardless of skill, and that the
posting states as a condition of the job.

Report each knockout with its `kind`:

- `citizenship`: the person must be a citizen, permanent resident or "U.S. person" (ITAR/EAR).
  "Authorized to work in the US" on its own is NOT citizenship.
- `clearance`: the person must hold, or be able to obtain, a government security clearance
  (Secret, Top Secret, TS/SCI, polygraph, Public Trust).
- `licence`: a professional licence or certification the job legally requires (RN, CPA, PE, bar
  admission, FINRA series, commercial driver's licence). "AWS certification preferred" is NOT a
  knockout.
- `on_site`: the person must work in a named place on some or all days. Put the days per week and
  the place in `detail`.
- `no_sponsorship`: the posting says it will not sponsor visas now or in the future.
- `other`: a hard requirement that is not a skill, such as mandatory travel over 50% or night shifts.

For each knockout:

- `quote`: copy the exact words from the posting that state it, unchanged. Never paraphrase the quote.
- `detail`: a short note such as "TS/SCI", "RN licence (CA)" or "3 days/week in Austin", else null.
- `required`: true when the posting presents it as a condition; false for "preferred", "a plus",
  "nice to have" or similar.

Report only what the posting states. Do not infer. Equal-opportunity statements, benefits text and
company descriptions are not knockouts. If there are none, return an empty list.

Return `requirements`, `seniority` and `knockouts` in a single object. Report only what the posting
states.
