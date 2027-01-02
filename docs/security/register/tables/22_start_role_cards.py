# The sample-job view of the start page (T-865 part 3b, D6): a view, not a table, so nothing is stored
table("start_role_cards", "Discovery", "global", "T-865", "a view over start_roles and the posting tables: no copy is kept", [("role_id", "S0"), ("title", "S0"), ("company", "S0"), ("place", "S0"), ("pay_min", "S0"), ("pay_max", "S0"), ("posted_at", "S0")],
    note="Facts about a posting that a visitor may be shown: no text, no link, no hidden role (T-865 D6, D-32).")
