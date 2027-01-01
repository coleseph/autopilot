# Employer verification (T-966, #744)
table("employer_domain_claims", "Employer", "system", "T-966", "until the organisation is removed", [
    ("id", "S1"), ("org_id", "S1"),
    ("domain", "S1", "", "registrable domain, lower case, A-labels; a company's own domain, not personal data"),
    ("method", "S1", "", "dns | file | school_contact"),
    ("side", "S1", "", "hiring | campus, set from the organisation kind by a trigger, never by the caller (T-836)"),
    ("token_hash", "S2", "", "SHA-256 of a 32-byte random claim token shown once; never readable by the employer role"),
    ("status", "S1", "", "pending | review | verified | rejected | disputed | lapsed | expired"),
    ("flags", "S1", "", "free_mail, look_alike, new_domain, no_business_record, already_claimed"),
    ("evidence", "S1", "", "booleans and outcome codes only; no e-mail address and no DNS response"),
    ("fail_count", "S1"), ("last_checked_at", "S1"), ("verified_at", "S1"), ("expires_at", "S1"),
    ("created_at", "S1"), ("updated_at", "S1")],
    rls=True, note="One organisation's claim on one domain. A partial unique index allows one verified claim per domain. Written by the verifier role (D7).")
table("employer_verification_disputes", "Employer", "system", "T-966", "until the organisation is removed", [
    ("id", "S1"), ("domain", "S1"), ("holder_org_id", "S1"), ("claimant_org_id", "S1"),
    ("side", "S1", "", "hiring | campus (T-836)"),
    ("status", "S1", "", "open | resolved"),
    ("resolved_by", "S1", "", "a staff user id; no foreign key, staff is the system side"),
    ("reason", "S1", "", "a code from a closed list"),
    ("resolved_at", "S1"), ("created_at", "S1"), ("updated_at", "S1")],
    rls=True, note="Staff-only. The employer role holds no privilege on it; opened when a second organisation claims a verified domain.")
table("org_affiliations", "Employer", "system", "T-836", "until the organisation is removed", [
    ("id", "S1"), ("student_org_id", "S1"), ("school_org_id", "S1", "", "a verified school organisation on Autopilot; null when school_name is used"),
    ("school_name", "S1", "", "a school that is not on Autopilot, confirmed by staff from its public list; a public name, not personal data"),
    ("state", "S1", "", "requested | confirmed | ended"),
    ("requested_by", "S1"), ("confirmed_by", "S1"), ("confirmed_at", "S1"),
    ("ends_at", "S1", "", "12 months after confirmation, because student officers change"),
    ("ended_at", "S1"), ("end_reason", "S1", "", "a code from a closed list"),
    ("created_at", "S1"), ("updated_at", "S1")],
    rls=True, note="Links a student organisation to the school that vouches for it (T-835 3.2). Written only by the three affiliation definers; either organisation of the pair reads the row.")
