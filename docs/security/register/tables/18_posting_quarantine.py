# Postings set aside by the crawl (T-822)
table("posting_quarantine", "Discovery", "global", "T-822",
      "until the posting reads again, leaves the listing, its board is removed, or 90 days after it was last listed", [
    ("id", "S0", "", "uuid v7"), ("board_id", "S0"), ("source_id", "S0"),
    ("external_id", "S0", "", "the hiring system's own id of the posting"),
    ("reason", "S0", "", "entry_unreadable, normalize_failed, record_invalid or no_link"),
    ("field_path", "S0", "", "a field path of our own schemas; letters, digits, dot, dash, underscore"),
    ("first_seen_at", "S0"), ("last_seen_at", "S0")],
    note="Postings a board lists but that could not be read. Never holds posting text. Holds no user data.")
