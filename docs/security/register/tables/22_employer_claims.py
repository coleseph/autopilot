# Employer claims on crawled jobs (T-967)
table("employer_permissions", "Employer", "system", "T-967", "kept as proof after withdrawal, removed with the organisation, by hand", [
    ("id", "S1"), ("org_id", "S1"),
    ("company_id", "S0", "", "the crawled company the permission covers; no foreign key across the T-965 wall"),
    ("granted_by", "S1"), ("text_version", "S0"),
    ("consent_text", "S0", "", "the exact public text shown at the tap"),
    ("shows_description", "S0", "", "whether the shown text included the full description"),
    ("previous_interval_s", "S0", "", "the board cadence before the first claim, restored on withdrawal"),
    ("granted_at", "S1"), ("withdrawn_at", "S1"), ("withdrawn_by", "S1"),
    ("created_at", "S1"), ("updated_at", "S1")],
    rls=True, note="RLS: the current organisation reads; written only by the employer definers (T-967 D5).")
table("employer_claimed_jobs", "Employer", "system", "T-967", "kept with the organisation, removed with it, by hand", [
    ("id", "S1"), ("org_id", "S1"),
    ("job_id", "S0", "", "the crawled jobs row; no foreign key across the wall"),
    ("permission_id", "S1"), ("claimed_at", "S1"), ("released_at", "S1"),
    ("release_reason", "S1", "", "a code: withdrawn, org_unverified, domain_lapsed, job_duplicate, job_closed, board_unconfirmed, board_unchecked"),
    ("delivery_choice", "S1", "", "null until answered | in_app | email | hiring_system"),
    ("created_at", "S1"), ("updated_at", "S1")],
    rls=True, note="RLS: the current organisation reads. One active claim per job (partial unique index). Written only by definers.")
table("employer_link_requests", "Employer", "system", "T-967", "90 days after it ends, then removed", [
    ("id", "S1"), ("org_id", "S1"), ("created_by", "S1"),
    ("url", "S1", "", "a pasted link; may name a competitor's board, so never logged"),
    ("status", "S1", "", "pending | reading | listing | listed | refused | failed"),
    ("code", "S1", "", "a refusal code such as not_your_domain"), ("board_id", "S0"), ("job_count", "S0"),
    ("terminal_at", "S1"), ("created_at", "S1"), ("updated_at", "S1")],
    rls=True, note="RLS: the current organisation reads. Read by the link worker (T-967 part 2).")
