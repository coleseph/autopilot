# In-app applications (T-969)
table("shared_applications", "Applying", "system", "T-969", "until the candidate withdraws it and one year after it was received; then only the name, job and dates", [
    ("id", "S1", "", "random v4, so it does not tell when the application was sent"), ("org_id", "S1"), ("job_id", "S1"), ("form_version_id", "S1"),
    ("share_state", "S1", "", "shared | withdrawn | shredded"),
    ("candidate_name", "S2", "N"), ("received_on", "S1", "", "a date only (D14)"), ("hold_until", "S1"), ("withdrawn_at", "S1"),
    ("enc_payload", "S2", "EN", "SharedApplicationPayload under the copy's own data key"), ("payload_digest", "S1", "", "SHA-256 of the plain payload, for retries"),
    ("wrapped_key", "S2", "", "the copy's data key, wrapped by KMS; never in a response"), ("file_keys", "S1", "", "object keys of this copy"),
    ("created_at", "S1"), ("updated_at", "S1")],
    rls=True, note="No role holds a grant; it holds no user id and no application id. Written by app_deliver_in_app, app_withdraw_shared and app_shred_shared_copies; read by the employer only through employer_list_applications and employer_read_application, which audit.")
table("employer_application_stages", "Applying", "system", "T-969", "kept with the copy's name, job and dates", [
    ("copy_id", "S1"), ("org_id", "S1"), ("stage", "S1", "", "reviewing | interview | offer | rejected"),
    ("changes", "S1", "", "how often it changed; at most 50"), ("changed_by", "S1", "", "an employer user"), ("created_at", "S1"), ("updated_at", "S1")],
    rls=True, note="The employer's own. Written only by employer_set_stage; it names no candidate user and no application.")
table("application_receipts", "Applying", "user", "T-969", KEEP, U(
    ("application_id", "S1"), ("copy_id", "S1"), ("org_name", "S1"), ("job_title", "S1"), ("sent_at", "S1"), ("withdrawn_at", "S1"),
    ("payload_digest", "S1"), ("shared_fields", "S1", "UF", "field labels and file names, never a value"),
    ("draft_version", "S1"), ("validator_version", "S1"), ("actor", "S1", "", "user | worker")),
    analytics=False, note="Written only by app_deliver_in_app; append-only except withdrawn_at. Deleting it closes the employer's copy.")
table("deploy_environment", "Platform", "system", "T-969", "kept", [
    ("singleton", "S0"), ("env", "S0", "", "dev | staging | prod"), ("set_at", "S0")],
    rls=True, note="Written only by the migrate task through app_set_deploy_env. No row counts as not prod.")
