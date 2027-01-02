# A person's saved and hidden job roles (T-962)
table("user_role_marks", "Job search", "user", "T-962", KEEP, [
    ("id", "S1", "", "uuid v7"), ("user_id", "S1", "", "RLS key"), ("role_id", "S0", "", "the job role marked"),
    ("kind", "S1", "", "saved | hidden"), ("created_at", "S1")],
    rls=True, analytics=False,
    note="T-962: the mark stays on the role the person acted on. At most 500 marks per person (service).")
