# Profiles
table("profiles", "Profiles", "user", "T-202", KEEP, U(
    ("name", "S1", "F"), ("is_default", "S1"), ("autonomy", "S1", "", "manual | one_tap | auto"),
    ("daily_cap", "S1", "", "bounded by the hard ceiling in T-311"), ("weekly_cap", "S1"),
    ("fit_threshold", "S1"), ("contact_email_override", "S2", "N"), ("archived_at", "S1"),
    ("cover_template_approved_at", "S1", "", "set when the user approves the first cover letter written for this profile (T-403)"),
    ("match_requested_at", "S1", "", "set by an edit that changes match inputs; the fan-out turns it into a run (T-705)"),
    ("match_enqueued_at", "S1", "", "set by the match fan-out when it enqueues a run (T-705)"),
    ("last_matched_at", "S1", "", "start time of the last match run (T-705)")))
table("profile_titles", "Profiles", "user", "T-202", KEEP, U(
    ("profile_id", "S1"), ("title_id", "S1", "", "FK title_catalog"), ("seniority_level_id", "S1"),
    ("priority", "S1")))
table("profile_preferences", "Profiles", "user", "T-204", KEEP, U(
    ("profile_id", "S1"),
    ("comp_floor", "S2"), ("comp_target", "S2"), ("comp_currency", "S1"), ("comp_basis", "S1", "", "base | total"),
    ("locations", "S2", "", "jsonb: places + radius"),
    ("home_geo", "S2", "N", "geocoded point; never leaves the matcher"),
    ("work_modes", "S1"), ("work_types", "S1", "", "permanent | contract | internship (T-869)"), ("relocation_ok", "S2"), ("career_stage", "S1", "", "student | recent_graduate | working | between_jobs | changing_field (T-854)"), ("graduation_month", "S2", "", "YYYY-MM the person finishes or finished; kept, exported and deleted with the profile (T-854)"), ("company_sizes", "S1"), ("industries", "S1"),
    ("excluded_company_ids", "S1"), ("visa_sponsorship_needed", "S2", "", "risky intent; never composed"),
    ("start_date", "S1")))
table("profile_resume_variants", "Profiles", "user", "T-202", KEEP, U(
    ("profile_id", "S1"), ("file_id", "S2", "P", "FK files"), ("label", "S1", "F"), ("is_primary", "S1")))
table("profile_answer_overrides", "Profiles", "user", "T-202", KEEP, U(
    ("profile_id", "S1"), ("intent_id", "S0"),
    ("value", "S2", "", "only for intents whose sensitivity is below S3"),
    ("enc_value", "S3", "EN", "only for S3 intents; CHECK constraint keeps value NULL then"),
    ("confirmed_at", "S1")))
