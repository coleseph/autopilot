# A person's press of Send in our app (T-1011)
table("send_presses", "Apply engine", "user", "T-1011", KEEP, U(
    ("application_id", "S1"),
    ("route", "S0", "", "runner: the only route a press may use"),
    ("client", "S0", "", "web | mobile: where the person pressed"),
    ("draft_version", "S1", "", "the draft the person saw"),
    ("form_schema_id", "S0", "", "the stored form the screen was built from"),
    ("inputs_hash", "S1", "H", "SHA-256 of every input the fill reads, as applications.approval_inputs"),
    ("view_hash", "S1", "H", "SHA-256 of what the Send screen showed; the press names it"),
    ("statements", "S1", "UF", "the statements the person agreed to, word for word: employer-authored text, never an answer value"),
    ("status", "S1", "", "pending | consumed | void"),
    ("void_reason", "S1", "", "revised | form_changed | switch_closed | withdrawn"),
    ("attempt_id", "S1", "", "the runner attempt that took the press"),
    ("pressed_at", "S1"), ("settled_at", "S1")),
    analytics=False,
    note="T-1011: one press covers one application at one version. At most one pending and one consumed press per application. Leaves with the application and the account.")
