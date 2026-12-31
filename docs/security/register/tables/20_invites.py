# Sign-up invitations (T-991)
table("invites", "Identity", "system", "T-991", "kept; deleting either account unlinks the pair", [
    ("id", "S1"), ("code_hash", "S2", "H", "keyed hash of the code; the code itself is never stored"),
    ("created_by", "S1", "", "the inviter; set null when that account is deleted"),
    ("staff_id", "S1", "", "the operator who made the code, when not a user"),
    ("created_at", "S1"), ("expires_at", "S1"), ("used_at", "S1"),
    ("used_by", "S1", "", "set null when that account is deleted; used_at stays, so the code stays used"),
    ("cancelled_at", "S1")],
    rls=True, note="Who invited whom is personal data. The inviter reads their own codes and never who used one.")
