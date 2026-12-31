# What a visitor without an account has told us (T-863, docs/design/T-863.md)
table("guest_starts", "Start chat", "system", "T-863", "24 hours after the last action", [
    ("id", "S1", "", "the guest id; never sent to the browser"),
    ("enc_state", "S2", "E", "StartState (titles, place, level, pay, eligibility), sealed with a key that only the shared key store holds"),
    ("notice_version", "S0", "", "the notice the visitor saw before the first message (D-31)"),
    ("resume_notice_version", "S0", "", "the notice at the resume button"),
    ("file_id", "S1", "P", "guests/<guest id>/<file id>, sealed with the same key"),
    ("last_seen_at", "S0"), ("created_at", "S0"), ("updated_at", "S0")], rls=True,
    note="No user_id: a visitor has no account. Read only by autopilot_guest, one row at a time. Also deleted at once on request, at sign-up, and after a database restore. No free text the visitor typed is stored.")
