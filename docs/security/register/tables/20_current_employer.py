# The person's current employer and whether to apply there (T-998)
table("employer_answers", "Apply engine", "user", "T-998", KEEP, U(
    ("kind", "S1", "", "employer | none: a named employer, or the one stored state for no employer now"),
    ("answer", "S1", "", "never | usual | left for an employer row; null for none"),
    ("employer_name", "S2", "FN", "as the person typed or confirmed it; never in a log, event or model call"),
    ("name_key", "S2", "N", "the name folded for matching (normalizeCompanyName); never in a log, event or model call"),
    ("company_id", "S1", "", "the company once known; null for an employer with no company record yet")),
    analytics=False,
    note="T-998: no row means not asked yet, and an unanswered question is never read as no. A list: two jobs are two rows. Leaves with the account.")
