# Employer (T-965, ADR-0035)
# Employer-side tables. No user_id and no key to any candidate table (T-965 D3); the employer role
# (autopilot_employer) holds the only grants, scoped by organisation (packages/db table-owners.ts).
EMPLOYER_KEEP = "until the organisation or the employer user is removed"
table("employer_users", "Employer", "system", "T-965", EMPLOYER_KEEP, [
    ("id", "S1", "", "uuid v7; no relation to users.id (a person who is also a candidate has two unrelated rows)"),
    ("provider_sub", "S2", "N", "subject of the separate employer WorkOS AuthKit client (D3)"),
    ("email", "S2", "N", "verified at the provider, case-folded; invitations match on it"),
    ("display_name", "S2", "N"),
    ("status", "S1", "", "active | disabled"),
    ("created_at", "S1"), ("updated_at", "S1")],
    rls=True, note="One row per employer person. RLS: own row, and the members of the current organisation.")
table("employer_orgs", "Employer", "system", "T-965", EMPLOYER_KEEP, [
    ("id", "S1"), ("name", "S1", "", "organisation name the employer typed"),
    ("verification_status", "S1", "", "unverified | pending | verified | rejected; shared reads need verified (D12, T-966)"),
    ("kind", "S1", "", "employer | school | student_org; what the organisation may reach (T-837)"),
    ("created_by", "S1"), ("is_test", "S1", "", "a staff test organisation (T-969); written by staff only, not readable by the employer role"),
    ("terms_version", "S1", "", "the employer terms version an owner accepted (T-969)"), ("terms_accepted_at", "S1"), ("terms_accepted_by", "S1"),
    ("created_at", "S1"), ("updated_at", "S1")],
    rls=True, note="RLS: the current organisation only, through app_current_employer_org().")
table("employer_memberships", "Employer", "system", "T-965", EMPLOYER_KEEP, [
    ("org_id", "S1"), ("employer_user_id", "S1"), ("role", "S1", "", "owner | recruiter | viewer; the last owner cannot be removed"),
    ("created_at", "S1"), ("updated_at", "S1")],
    rls=True, note="RLS: the current organisation. app_current_employer_org() requires a live row here.")
table("employer_invitations", "Employer", "system", "T-965", "7 days pending, then kept with the organisation", [
    ("id", "S1"), ("org_id", "S1"), ("email", "S2", "N", "invited address, case-folded"),
    ("role", "S1"), ("token_hash", "S2", "", "SHA-256 of a 32-byte random token shown once; never readable by the employer role"),
    ("expires_at", "S1"), ("accepted_at", "S1"), ("accepted_by", "S1"), ("revoked_at", "S1"), ("invited_by", "S1"),
    ("created_at", "S1"), ("updated_at", "S1")],
    rls=True, note="One pending invitation per organisation and email; accepted only through employer_accept_invitation.")
table("employer_audit_events", "Employer", "system", "T-965", "3 years", [
    ("id", "S1"), ("org_id", "S1"), ("employer_user_id", "S1"), ("action", "S1", "", "closed dotted names, e.g. shared.read"),
    ("subject_kind", "S1"), ("subject_id", "S1", "", "id of the subject; never a candidate account id"),
    ("trace_id", "S0"), ("created_at", "S1")],
    rls=True, note="Append-only. Written only by the employer definer functions; read by the organisation's members.")
table("shared_test_copies", "Employer", "system", "T-965", "none (no rows outside tests)", [
    ("id", "S0"), ("org_id", "S1"), ("share_state", "S1", "", "shared | revoked"),
    ("payload", "S1", "F", "stand-in for a candidate-shared copy"), ("created_at", "S0"), ("updated_at", "S0")],
    rls=True, note="Stand-in shared table (D9). No role holds a grant; read only through employer_read_shared. T-969 replaces it.")
