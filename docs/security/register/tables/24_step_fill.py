# Step fill: what we keep when we fill a step and the person sends (T-754 part 3)
table("step_fill_sessions", "Apply engine", "user", "T-754", KEEP, [
    ("id", "S1", "", "uuid v7"), ("user_id", "S1", "", "RLS key"), ("application_id", "S1"),
    ("system", "S0", "", "one of the seven person-sends systems"),
    ("tenant", "S1", "", "the employer's name in the vendor's address, from the job the person opened"),
    ("job_ref", "S1", "", "the vendor's job reference, from the job the person opened"),
    ("opened_at", "S1"), ("last_press_at", "S1", "", "the person's last press of Fill this step"),
    ("trusted_press_at", "S1", "", "the person's own press in the page after our last fill; never where or on what"),
    ("ended_at", "S1"), ("ended_reason", "S1", "", "site_confirmed | user_reported | check | blocked | closed_tab | off_tenant | permission_removed | timeout | stopped | superseded"),
    ("trace_id", "S1")],
    rls=True, analytics=False,
    note="T-754: one open session per application, pinned to the form the person opened. No address, title or text of a page.")
table("step_fills", "Apply engine", "user", "T-754", KEEP, [
    ("id", "S1", "", "uuid v7"), ("user_id", "S1", "", "RLS key"), ("session_id", "S1"),
    ("step_no", "S1", "", "counted by the server"),
    ("filled", "S1"), ("had_value", "S1", "", "fields that already held something and were left alone"),
    ("yours", "S1", "", "questions left for the person, as a number"), ("never_filled", "S1"),
    ("s3_keys", "S1", "", "keys of sensitive answers filled; the key, never the answer (none today)"),
    ("trace_id", "S1"), ("created_at", "S1")],
    rls=True, analytics=False,
    note="T-754: one row per press: four counts and keys. No label, no value, no page text.")
table("step_fill_checks", "Apply engine", "user", "T-754", KEEP, [
    ("id", "S1"), ("application_id", "S1"), ("user_id", "S1", "", "RLS key"),
    ("kind", "S1", "", "check | blocked"), ("seen_at", "S1")],
    rls=True, analytics=False,
    note="T-754 D16: a visible bot check or block page was met for this application; filling stops there for good.")
table("fill_notices_seen", "Apply engine", "user", "T-754", KEEP, [
    ("id", "S1"), ("user_id", "S1", "", "RLS key"), ("system", "S0"), ("notice_version", "S0"), ("seen_at", "S1")],
    rls=True, analytics=False,
    note="T-754: the person read the notice that a site may save what is typed before Submit.")
