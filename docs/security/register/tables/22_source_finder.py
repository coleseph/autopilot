# The crawler that finds new job sources (T-971 D2, D3)
table("source_candidates", "Discovery", "global", "T-971", "kept", [
    ("id", "S0", "", "uuid v7"),
    ("source_key", "S0", "", "the one key of the source: ats:<system>:<slug> or site:<host>"),
    ("url", "S0", "", "the address the key is stored with, built from the key"),
    ("finder", "S0", "", "common_crawl, homepage, posting_link, user, employer, directory or board_move"),
    ("found_at", "S0"),
    ("evidence_url", "S0", "U", "where it was first seen; for a person's submission only the address built from the key, never what they typed"),
    ("company_hint", "S0", "U", "a name or domain from the place where it was found"),
    ("found_by_user", "S0", "", "true when it came from a person's submission; the person is not stored"),
    ("status", "S0", "", "proposed, accepted, rejected or duplicate"),
    ("reason", "S0", "", "why it was rejected, or same_jobs_as:<board id> for a duplicate"),
    ("attempts", "S0"), ("next_check_at", "S0"), ("decided_at", "S0"),
    ("board_id", "S0", "", "the board it became when accepted"),
    ("moved_from_board_id", "S0", "", "the retired or failing board whose employer moved here"),
    ("seen_count", "S0"), ("last_seen_at", "S0")],
    note="Holds no user id and nothing a person typed. The registry's history, so it is kept.")
table("source_finder_runs", "Discovery", "global", "T-971", "90 days", [
    ("id", "S0", "", "uuid v7"),
    ("finder", "S0", "", "common_crawl, homepage or posting_link"),
    ("cursor", "S0", "", "where the run stopped, so the next one resumes there"),
    ("requests", "S0"), ("bytes", "S0"), ("started_at", "S0"), ("stopped_at", "S0"),
    ("stop_reason", "S0", "", "done, requests, bytes, time, lease_lost or error"),
    ("leased_by", "S0", "", "worker id holding the run"), ("lease_until", "S0")],
    note="One row per finder run. Holds no user data.")
table("source_finder_reports", "Discovery", "global", "T-971", "kept", [
    ("id", "S0", "", "uuid v7"),
    ("week_start", "S0", "", "the Monday (UTC) the week starts"),
    ("figures", "S0", "", "counts by finder and reason, dead share, budget use; no address, company or user"),
    ("created_at", "S0")],
    note="One row per week. Counts only. Kept, so one week can be compared with the last.")
