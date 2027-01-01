# Inbox
table("gmail_connections", "Inbox", "user", "T-504", "purged on disconnect", U(
    ("google_sub", "S2", "N"), ("email", "S2", "N"),
    ("enc_refresh_token", "S2", "KN", "dedicated KMS key; only the gmail worker role can decrypt"),
    ("enc_access_token", "S2", "KN"), ("scopes", "S1"), ("history_id", "S1", "", "unused; superseded by history_cursor"),
    ("history_cursor", "S1", "", "Gmail history id (decimal string) of the last synced change"),
    ("last_sync_at", "S1"), ("last_push_at", "S1"), ("watch_expires_at", "S1"),
    ("mode", "S1", "", "dry_run | active"), ("status", "S1"), ("revoked_at", "S1")))
table("gmail_connect_ledger", "Inbox", "global", "T-1018", "kept for the life of the Google project", [
    ("connection_id", "S0", "", "id of a connection ever made; no user id, no address"), ("connected_at", "S0")],
    note="Counts everyone who ever connected, because Google's limit is for the whole life of the project. Kept after a disconnect or an account deletion on purpose; no user can be named from it.")
table("email_rules", "Inbox", "user", "T-501", KEEP, U(
    ("kind", "S1"), ("query", "S2", "", "contains the user's plus address"), ("label", "S1"),
    ("action", "S1"), ("version", "S1")))
table("email_events", "Inbox", "user", "T-504", "18 months", U(
    ("gmail_message_id", "S2"), ("gmail_thread_id", "S2"), ("sender_domain", "S1"),
    ("sender_address", "S2", "N"), ("subject_hash", "S2", "H"),
    ("category", "S1"), ("confidence", "S1"), ("method", "S1", "", "rule | model"),
    ("action_taken", "S1"), ("linked_application_id", "S1"), ("received_at", "S1"), ("dry_run", "S1"),
    ("source", "S1", "", "gmail | address (an employer wrote to our address) | forwarded (the person's own rule)"),
    ("message_key", "S2", "H", "T-1014: the same for every copy of one message; null for gmail")),
    note="No bodies or subjects stored (D-16). Verification-code mail is categorised and never actioned.")
table("undo_log", "Inbox", "user", "T-504", "30 days", U(
    ("email_event_id", "S1"), ("action", "S1"), ("labels_before", "S1"), ("labels_after", "S1"),
    ("undone_at", "S1"), ("expires_at", "S1")))
