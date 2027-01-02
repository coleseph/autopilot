# Send routes and pilots (T-959)
table("send_routes", "Platform", "system", "T-959", "kept", [
    ("ats", "S0"), ("route", "S0"), ("audience", "S0", "", "nobody | owner | everyone"), ("passive_checks", "S0"),
    ("closed_reason", "S0"), ("closed_at", "S0", "", "runs and reviews before it do not count toward re-opening"),
    ("changed_at", "S0"), ("changed_by", "S1", "", "support:<staff uuid> or system:send_pilot"), ("trace_id", "S1")],
    rls=True, note="Who may send automatically per hiring system and route (T-959). Only definer functions read or write it.")
table("send_pilot_owner", "Platform", "system", "T-959", "kept", [
    ("singleton", "S0"), ("pilot_user_id", "S1", "", "the one account a pilot runs on"), ("set_at", "S0"), ("set_by", "S1")],
    rls=True, note="The pilot owner (T-959). Changing it closes every route open to the owner.")
table("send_pilot_census", "Platform", "system", "T-959", "kept", [
    ("id", "S0", "", "uuid v7"), ("ats", "S0"), ("report_sha256", "S0", "", "hash of the T-958 report file"), ("sample", "S0"),
    ("measured_on", "S0"), ("recorded_by", "S1"), ("trace_id", "S1"), ("recorded_at", "S0")],
    rls=True, note="Census evidence (T-959). Append-only; written only by app_record_pilot_census.")
table("send_pilot_runs", "Platform", "system", "T-959", "kept", [
    ("id", "S0", "", "uuid v7"), ("ats", "S0"), ("route", "S0"), ("attempt_id", "S1"), ("pilot_user_id", "S1"),
    ("verdict", "S0", "", "ok is computed by the definer, never asserted"), ("check_class", "S0"),
    ("confirmed_on_page", "S0"), ("confirmed_by_email", "S0"), ("recorded_by", "S1"), ("trace_id", "S1"), ("recorded_at", "S0")],
    rls=True, note="Watched pilot runs (T-959): ids and verdicts only, no answers. Append-only.")
table("send_pilot_run_measures", "Platform", "system", "T-759", "kept", [
    ("id", "S0", "", "uuid v7"), ("ats", "S0"), ("route", "S0"), ("attempt_id", "S1"),
    ("runner_minutes", "S0", "", "from the attempt's start to its end, computed by the definer"),
    ("image_bytes", "S0", "", "size of the runner image, given by the operator"),
    ("check_met", "S0", "", "none | captcha | email_code | login_wall | other"),
    ("recorded_by", "S1"), ("trace_id", "S1"), ("recorded_at", "S0")],
    rls=True, note="What a watched runner attempt cost (T-759 AC 8): numbers and closed words only, no person and no answer. Append-only; written only by app_record_pilot_measure.")
table("send_pilot_reviews", "Platform", "system", "T-959", "kept", [
    ("id", "S0", "", "uuid v7"), ("ats", "S0"), ("route", "S0"), ("commit_sha", "S0"), ("reviewed_on", "S0"),
    ("recorded_by", "S1"), ("trace_id", "S1"), ("recorded_at", "S0")],
    rls=True, note="Watchdog reviews of a route on a commit (T-959). Append-only.")
table("deploy_state", "Platform", "system", "T-959", "kept", [
    ("singleton", "S0"), ("commit_sha", "S0", "", "the commit the running services were built from"), ("set_at", "S0")],
    rls=True, note="Written only by the migrate task through app_set_deployed_commit.")
table("send_route_health", "Platform", "system", "T-959", "kept", [
    ("id", "S0", "", "uuid v7"), ("ats", "S0"), ("route", "S0"), ("ran_on", "S0"),
    ("window_start", "S0"), ("window_end", "S0"), ("n_auto", "S0"), ("confirmed_auto", "S0"),
    ("n_hand", "S0"), ("confirmed_hand", "S0"), ("incident", "S0"), ("decision", "S0"), ("reason", "S0"),
    ("upper_bound", "S0"), ("fit_auto_p25", "S0"), ("fit_auto_p50", "S0"), ("fit_auto_p75", "S0"),
    ("fit_hand_p25", "S0"), ("fit_hand_p50", "S0"), ("fit_hand_p75", "S0"),
    ("recorded_by", "S1"), ("trace_id", "S1"), ("recorded_at", "S0")],
    rls=True, note="Daily send health per system and route (T-959 part 2): aggregate counts only. Append-only.")
table("auto_runner_slots", "Platform", "system", "T-759", "kept", [
    ("vendor", "S0"), ("slot", "S0"), ("attempt_id", "S1", "", "the attempt holding the place, or null"),
    ("held_until", "S0", "", "the place frees itself at this time")],
    rls=True, note="Places for runner attempts at once per hiring system (T-759): 25 seeded rows a system, never inserted or deleted. Worker only.")
