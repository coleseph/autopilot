# Employer jobs (T-968)
EMPLOYER_JOB_KEEP = "with the organisation; removed with it, by hand"
table("employer_jobs", "Employer", "system", "T-968", EMPLOYER_JOB_KEEP, [
    ("id", "S1"), ("org_id", "S1"),
    ("title", "S1", "U", "written by the employer; public once listed"),
    ("description", "S1", "U", "plain text, at most 20,000 characters; public once listed"),
    ("place_ids", "S0"), ("remote_policy", "S0", "", "onsite | hybrid | remote"), ("remote_countries", "S0"),
    ("pay_min", "S0"), ("pay_max", "S0"), ("pay_currency", "S0"), ("pay_period", "S0", "", "hour | month | year"),
    ("pay_min_annual", "S0", "", "generated: pay_min at 2,080 hours or 12 months a year"),
    ("pay_max_annual", "S0", "", "generated: pay_max at 2,080 hours or 12 months a year"),
    ("closing_at", "S0"), ("status", "S1", "", "draft | checking | listed | held | closed; checking and listed need a pay range"),
    ("hold_codes", "S1", "", "why the listing checks held the job"), ("live_form_version_id", "S1"),
    ("job_id", "S0", "", "the listed jobs row; no foreign key across the T-965 wall"),
    ("revision", "S0", "", "bumped on every change to text, places, pay or form"),
    ("checked_register_version", "S0"), ("checked_at", "S0"), ("closed_at", "S0"),
    ("closed_hold_codes", "S1", "", "the hold a job had when it was closed; reopening puts it back"),
    ("check_tried_at", "S0"),
    ("hold_findings", "S1", "", "what the checks matched: codes and question ids, never the words"),
    ("cleared_codes", "S1", "", "hold codes staff cleared, for one revision"), ("cleared_revision", "S0"),
    ("created_by", "S1"), ("created_at", "S1"), ("updated_at", "S1")],
    rls=True, note="RLS: the current organisation; owners and recruiters write; status and the live form only through definers (T-968 D14).")
table("employer_form_drafts", "Employer", "system", "T-968", EMPLOYER_JOB_KEEP, [
    ("job_id", "S1"), ("org_id", "S1"), ("draft", "S1", "U", "the form being edited, Zod-checked at the API"),
    ("updated_by", "S1"), ("created_at", "S1"), ("updated_at", "S1")],
    rls=True, note="RLS: the current organisation; owners and recruiters write.")
table("employer_form_versions", "Employer", "system", "T-968", "while the job is kept, and while any application points at it", [
    ("id", "S1"), ("job_id", "S1"), ("org_id", "S1"), ("n", "S0"),
    ("schema", "S1", "U", "the compiled FormSchema (ats autopilot, source native)"),
    ("self_id_block", "S0", "", "null or a SELF_ID_BLOCKS key"), ("content_hash", "S0"),
    ("certifies", "S0", "", "true when a question certifies the application (T-968 condition 3)"),
    ("created_by", "S1"), ("created_at", "S1")],
    rls=True, note="Append-only (D8). Written only by employer_publish_job; read by the organisation and, for live versions, the listing worker.")
table("employer_self_id_tallies", "Employer", "system", "T-968", "with the job; a candidate's deletion takes their answers back out (T-969)", [
    ("job_id", "S1"), ("block_version", "S0"), ("question", "S0", "", "a SELF_ID_BLOCKS question key"),
    ("answer_code", "S1", "", "an answer category; no row is about a person"),
    ("answers", "S1", "", "how many candidates gave this answer; read only after suppression")],
    rls=True, note="Voluntary self-ID kept as per-job tallies only (D7). No role holds a grant; read only through employer_self_id_counts.")
table("employer_self_id_snapshots", "Employer", "system", "T-968", "with the job", [
    ("id", "S0"), ("job_id", "S1"), ("org_id", "S1"),
    ("answers_counted", "S1", "", "answers on the fullest question when taken; never shown"),
    ("cells", "S1", "", "only the cells left after k = 10 and complementary suppression"),
    ("taken_at", "S1", "", "at most one a week, after at least 10 new answers")],
    rls=True, note="What employer_self_id_counts shows. No role holds a grant.")
