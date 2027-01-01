# Posting details waiting to be read by the crawl (T-821)
table("posting_detail_queue", "Discovery", "global", "T-821",
      "until the detail is read, or its job or board is removed", [
    ("job_id", "S0"), ("board_id", "S0"),
    ("crawl_lane", "S0", "", "copied from the board"),
    ("host_key", "S0", "", "copied from the board"),
    ("detail_ref", "S0", "", "the hiring system's own ids of the posting, at most 1 KB; never posting text"),
    ("listing_hash", "S0", "", "hash of the list entry the row was queued for"),
    ("reason", "S0", "", "new, changed or sweep"),
    ("state", "S0", "", "waiting, given_up or gone"),
    ("priority", "S0", "", "0 someone wants it, 1 new, 2 changed, 3 sweep"),
    ("queued_at", "S0"), ("claim_at", "S0"), ("unreadable_count", "S0"),
    ("transit_failures", "S0"),
    ("lease_seq", "S0", "", "from the sequence posting_detail_lease_seq"),
    ("leased_by", "S0", "", "worker id"), ("lease_until", "S0")],
    note="Crawl state: which postings still need their form, pay or text read. Holds no user data.")
table("detail_request_windows", "Discovery", "user", "T-821", "24 hours after its last change", U(
    ("window_start", "S1", "", "when the person's current window began"),
    ("moved", "S1", "", "postings this person moved to the front of the detail queue in the window; never which ones")),
    note="One row per person, written only by requestPostingDetails in the person's own transaction. It holds a count and times, no job ids.")
