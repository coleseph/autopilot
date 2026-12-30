# Careers pages a user adds (T-951)
table("company_page_requests", "Discovery", "user", "T-951", "30 days after it was checked; with the account", U(
    ("company", "S1", "", "company name the user typed"),
    ("url", "S1", "", "careers page address the user typed; fetched only by a worker, never by the API"),
    ("state", "S1", "", "pending | added | exists | rejected"),
    ("reason", "S1", "", "closed list: limit, invalid_url, aggregator, not_a_board, robots, unreachable, no_jobs"),
    ("decided_at", "S1"),
    ("claimed_at", "S1", "", "when a worker took it; re-claimable after 10 minutes")),
    analytics=False, note="T-951: the board it created is a global company_boards row and stays; a worker writes state, reason and decided_at only.")
