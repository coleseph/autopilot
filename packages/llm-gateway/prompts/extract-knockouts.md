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
