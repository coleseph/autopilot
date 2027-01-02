# Fill switches: who may be filled for where the person sends (T-754)
table("fill_switches", "Platform", "system", "T-754", "kept", [
    ("system", "S0"), ("audience", "S0", "", "nobody | owner | everyone"),
    ("entry_hash", "S0", "", "the fill register entry the switch was opened on"),
    ("pilot_user_id", "S1", "", "the pilot owner the switch was opened under"),
    ("closed_reason", "S0"), ("closed_at", "S0", "", "own-account results before it do not count toward re-opening"),
    ("changed_at", "S0"), ("changed_by", "S1", "", "support:<staff uuid> or system:fill_monitor"), ("trace_id", "S1")],
    rls=True, note="Who may be filled for per hiring system where the person sends (T-754). Only definer functions read or write it. Never permission to send.")
table("fill_pilot_results", "Platform", "system", "T-754", "kept", [
    ("id", "S0", "", "uuid v7"), ("system", "S0"), ("result", "S0", "", "passed | blocked | tagged | unclear, on our own vendor account"),
    ("recorded_by", "S1"), ("trace_id", "S1"), ("recorded_at", "S0")],
    rls=True, note="Own-account fill results (T-754). Append-only; written only by app_record_fill_pilot.")
