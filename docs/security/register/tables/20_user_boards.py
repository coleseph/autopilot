# Who added a careers page board (T-894)
table("user_boards", "Discovery", "user", "T-894", "with the account", U(
    ("user_id", "S1"),
    ("board_id", "S1", "", "the board the person added; their jobs show only to people with a row while the board is not confirmed")),
    analytics=False, note="T-894 D3: kept apart from company_page_requests, whose rows go 30 days after the decision.")
