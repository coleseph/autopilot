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
