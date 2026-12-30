# Job roles (T-961)
table("job_roles", "Discovery", "global", "T-961", "kept; a merged role stays and points at its survivor", G(
    ("open", "S0", "", "open while a copy in the top tier is open"), ("primary_job_id", "S0", "", "the copy search shows"),
    ("merged_into", "S0", "", "the surviving role; never a chain"), ("split_from", "S0", "", "the role a copy left")),
    note="One row per copy group: a stable id that survives merges and a change of root (T-961).")
table("job_role_events", "Discovery", "global", "T-961", "kept as long as the role", [
    ("id", "S0", "", "uuid v7"), ("role_id", "S0"),
    ("kind", "S0", "", "created | merged | split | primary_changed | closed | reopened"),
    ("other_role_id", "S0"), ("other_job_id", "S0"), ("reason", "S0", "", "a closed code, never posting text"),
    ("trace_id", "S1"), ("occurred_at", "S0")],
    note="History of merges, splits and primary changes (T-961). Append-only.")
