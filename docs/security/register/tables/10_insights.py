# Insights
table("outcome_facts", "Insights", "user", "T-507", KEEP, U(
    ("application_id", "S1"), ("profile_id", "S1"), ("lane", "S1"), ("title_family_id", "S0"),
    ("fit_band", "S1"), ("source", "S1"), ("posting_age_days", "S1"), ("resume_variant_id", "S1"),
    ("cover_letter", "S1"), ("response", "S1"), ("time_to_response_h", "S1"), ("stage_reached", "S1")),
    note="Cross-user aggregates (if ever) need k-anonymity >= 20 and an ADR.")
table("recommendations", "Insights", "user", "T-507", "1 year", U(
    ("rule_key", "S1"), ("payload", "S1"), ("stats_payload", "S1"), ("narrative", "S1", "F"),
    ("status", "S1")))
