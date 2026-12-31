# Matching
table("matches", "Matching", "user", "T-309", "until job closes + 1 year", U(
    ("profile_id", "S1"), ("job_id", "S0"), ("score", "S1"), ("components", "S1", "", "jsonb"),
    ("explanation", "S1", "F"), ("lane", "S1"), ("lane_reasons", "S1"), ("policy_version", "S1"),
    ("weights_version", "S1"), ("status", "S1"), ("skip_reason", "S1", "F"),
    ("saved_at", "S1"), ("skipped_at", "S1"),
    ("rerank_key", "S1", "F", "hash of what the stored model answer was about (T-979 D1); never logged or exported"),
    ("rerank_tries", "S1", "", "tries for this key that brought no answer (T-979 D5)"),
    ("rerank_tried_at", "S1", "", "when the last try was, on the database clock")))
table("posting_reports", "Matching", "user", "T-301", "with the job", U(
    ("job_id", "S0"), ("reason", "S1", "", "closed list: scam | fake_company | asks_for_payment | other"),
    ("note", "S1", "F", "the user's own words, at most 500 characters")),
    analytics=False, note="CO-16 part 1 user report of a posting (TM-DSC-02); one per user per job.")
table("posting_report_flags", "Matching", "global", "T-301", "with the job", G(
    ("job_id", "S0"), ("report_count", "S0", "", "distinct users who reported it, kept by a trigger"),
    ("established_count", "S0", "", "how many of those reporters were established accounts (CO-26), kept by the same trigger"),
    ("flagged_at", "S0", "", "set when the third ESTABLISHED account reports; queues human review, never deletes"),
    ("auto_signals", "S0", "", "closed scam signal codes from the automatic score, never posting text (CO-16 part 2)"),
    ("auto_flagged_at", "S0", "", "set when the automatic score flags the posting; the feed hides it until cleared"),
    ("auto_cleared_at", "S0", "", "set when a reviewer clears the automatic flag; the same content is not flagged again"),
    ("auto_content_hash", "S0", "", "the posting content hash that was flagged"),
    ("auto_cleared_by", "S1", "", "staff member who cleared the automatic flag (support_clear_posting_flag); meaningful only while auto_cleared_at is set"),
    ("auto_cleared_ref", "S1", "", "support ticket reference of that clear"),
    ("auto_cleared_reason", "S1", "", "closed-list reason code of that clear")),
    analytics=False, note="CO-16 part 1 counter; holds no user id.")
