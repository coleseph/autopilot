# Who added a careers page board (T-894)
table("user_boards", "Discovery", "user", "T-894", "with the account", [
    ("id", "S1"),
    ("user_id", "S1", "", "RLS key"),
    ("board_id", "S1", "", "the board the person added; its jobs show only to people with a row while the board is not confirmed"),
    ("created_at", "S1")],
    analytics=False, note="T-894 D3: kept apart from company_page_requests, whose rows go 30 days after the decision.")
