# Saved searches and alerts (T-963)
table("saved_searches", "Job search", "user", "T-963", KEEP, U(
    ("name", "S2", "FN", "what the person called the search; never in a log, event or URL"),
    ("filters", "S2", "FN", "the search filters, with the text query, which can hold personal details"),
    ("cadence", "S1", "", "instant | daily | weekly: how often an email or push is sent"),
    ("by_email", "S1"), ("by_push", "S1"), ("paused", "S1"),
    ("seen_seq", "S1", "", "how far through the job index this search has been matched"),
    ("boards_checked_at", "S1", "", "when the boards this search covers were last listed (T-963 demand)")),
    analytics=False,
    note="T-963: matched as jobs arrive, never by re-running every search. At most 25 per person (service).")
table("saved_search_alerts", "Job search", "user", "T-963", KEEP, [
    ("id", "S1", "", "uuid v7"), ("user_id", "S1", "", "RLS key"), ("role_id", "S0", "", "the job role found"),
    ("search_id", "S1", "", "the search that found it first; null once that search is deleted"),
    ("found_at", "S1"), ("read_at", "S1"), ("emailed_at", "S1"), ("pushed_at", "S1")],
    rls=True, analytics=False,
    note="T-963: one row per person and role, so a job found by three searches, or posted again, alerts once.")
table("saved_search_boards", "Job search", "system", "T-963", KEEP, [
    ("search_id", "S1", "", "the live search; the row goes with it"), ("board_id", "S0", "", "a board with open jobs the search covers"),
    ("user_id", "S1", "", "RLS key"), ("roles", "S1", "", "how many of its open roles the search covers")],
    rls=True, analytics=False,
    note="T-963: at most 20 boards a search; read only by app_crawl_board_demand, so a live search makes its boards count as in demand. No name or text of a search.")
