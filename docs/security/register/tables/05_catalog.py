# Catalog (public reference data)
table("title_catalog", "Catalog", "global", "T-201", "versioned", G(
    ("title", "S0"), ("normalized", "S0"), ("onet_code", "S0"), ("family_id", "S0"), ("synonyms", "S0"),
    ("source", "S0"), ("attribution", "S0")))
table("title_families", "Catalog", "global", "T-201", "versioned", G(("name", "S0"), ("track", "S0")))
table("title_family_question_packs", "Catalog", "global", "T-207", "versioned", G(
    ("family_id", "S0"), ("intent_id", "S0"), ("prompt_text", "S0"), ("help_text", "S0"),
    ("answer_type", "S0"), ("position", "S0"), ("version", "S0")))
table("seniority_levels", "Catalog", "global", "T-201", "versioned", G(
    ("key", "S0"), ("label", "S0"), ("rank", "S0"), ("track", "S0")))
table("sponsorship_signals", "Catalog", "global", "T-855", "versioned", G(
    ("employer_id", "S0"), ("employer_key", "S0"), ("name", "S0"), ("fiscal_year", "S0"), ("certified", "S0"),
    ("kinds", "S0"), ("file_name", "S0"), ("file_url", "S0")),
    note="T-855: public counts from the Labor Department's disclosure files. Never ranks a person, never sent to a model.")
table("sponsorship_flags", "Catalog", "global", "T-855", "versioned", G(
    ("company_key", "S0"), ("employer_id", "S0"), ("state", "S0"), ("reports", "S0")),
    analytics=False,
    note="T-855: a reported wrong company match, hidden until checked. Names no person.")

