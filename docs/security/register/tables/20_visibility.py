# Visibility (T-975)
table("candidate_visibility", "Visibility", "user", "T-975", "until the user deletes it or the account (crypto-shred, D-16)", U(
    ("status", "S1", "", "active | expired | withdrawn"), ("chosen_facts", "S1", "", "which facts the candidate shares"),
    ("opted_in_at", "S1"), ("expires_at", "S1", "", "60 days after opt-in or renewal"), ("withdrawn_at", "S1"),
    ("card_id", "S1", "", "the shared card, none while held back"), ("reminders_sent", "S1")),
    analytics=False, note="Off by default. One row per candidate; the card it points to carries no user id. Analytics never reads who is visible.")
table("candidate_visibility_blocks", "Visibility", "user", "T-975", "until the user deletes it or the account (crypto-shred, D-16)", [
    ("id", "S1"), ("user_id", "S1", "", "RLS key"), ("company_id", "S1"), ("source", "S1", "", "current_job | past_job | added"),
    ("created_at", "S1")], rls=True, analytics=False,
    note="Companies whose members never see the candidate. Lowers the risk; it cannot remove it.")
table("shared_candidate_cards", "Visibility", "system", "T-975", "until withdrawal or expiry (60 days), then deleted", [
    ("card_id", "S1", "", "random; employers see a per-organisation HMAC of it"), ("role_family_id", "S0"), ("level_band", "S0"),
    ("skill_keys", "S1", "F", "at most 5, each held by at least k cards"), ("region_code", "S1", "", "metro, state or country"),
    ("work_modes", "S1"), ("relocation_ok", "S1"), ("active_this_month", "S1"), ("visible", "S1", "", "false while the group is under k; counted, never returned"), ("expires_at", "S1"),
    ("blocked_company_ids", "S1"), ("blocked_domains", "S1"), ("built_at", "S1")], rls=True,
    note="No user id. No role holds a grant; written only by app_visibility_write_card, read only by definer functions.")
table("shared_candidate_card_stats", "Visibility", "system", "T-975", "overwritten every 15 minutes", [
    ("role_family_id", "S0"), ("level_band", "S0"), ("region_code", "S0"), ("card_count", "S0"), ("refreshed_at", "S0")], rls=True,
    note="Counts only; holds no card and no user id.")
