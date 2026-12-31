# Applying
table("applications", "Applying", "user", "T-107", KEEP, U(
    ("profile_id", "S1"), ("job_id", "S0"), ("match_id", "S1"),
    ("state", "S1", "", "written only by core/state-machine (DB trigger)"), ("state_changed_at", "S1"),
    ("lane", "S1"), ("ats", "S0"), ("external_application_id", "S1"), ("submitted_at", "S1"),
    ("idempotency_key", "S1"),
    ("approval_inputs", "S1", "H", "SHA-256 over the ids and update times of the rows an approval covers (T-708)"),
    ("send_after", "S1", "", "earliest time an Auto application may be sent after a daily-limit deferral; set only by the state machine, never earlier (T-956)"),
    ("placement_reasons", "S1", "", "the lane policy's reason codes for where the application was last placed; a closed list, no text the person wrote (T-956)")))
table("application_events", "Applying", "user", "T-107", KEEP, U(
    ("application_id", "S1"), ("from_state", "S1"), ("to_state", "S1"), ("event", "S1"),
    ("actor", "S1", "", "user | system | worker:<name> | agent:<name>"), ("reason", "S1", "F"), ("trace_id", "S1"),
    ("client_key", "S1", "", "random UUID the browser sends with approve, skip and revise (T-708); unique per application"),
    ("approval_id", "S1", "", "the send approval that covered this send; set only on start_submit for a covered send (T-955)")),
    note="Append-only: UPDATE and DELETE rejected by trigger (T-101); removed only by account deletion.")
table("send_approvals", "Applying", "user", "T-955", "with the account; the history is send_approval.* rows in audit_events", [
    ("id", "S0", "", "uuid v7"),
    ("user_id", "S1", "", "RLS key, unique: one current approval per user"),
    ("approval_id", "S1", "", "new on each grant and widening; stored on the send it authorises"),
    ("status", "S1", "", "active | withdrawn"),
    ("text_version", "S0", "", "version of the approval text the person accepted (packages/contracts send-approval.generated.ts)"),
    ("daily_limit", "S1", "", "1..20 applications a day across all profiles"),
    ("min_fit", "S1", "", "0..100 minimum fit"),
    ("excluded_company_ids", "S1", "", "company ids never to send to; each checked to exist by the route"),
    ("answer_groups", "S1", "", "closed enum: contact, history, eligibility, self_id, consents"),
    ("granted_at", "S1"), ("changed_at", "S1"), ("withdrawn_at", "S1"),
    ("granted_client", "S0", "", "web | ios | android"),
    ("created_at", "S1"), ("updated_at", "S1")],
    analytics=False, note="T-955: no delete grant, withdrawal is an update. Never holds answers or text; audit carries names and counts only.")
table("send_approval_profiles", "Applying", "user", "T-955", "with the approval", [
    ("id", "S0", "", "uuid v7"),
    ("user_id", "S1", "", "RLS key; FK to send_approvals and, with profile_id, to profiles(id, user_id)"),
    ("profile_id", "S1", "", "a profile the approval covers"),
    ("created_at", "S1"), ("updated_at", "S1")],
    analytics=False)
table("artifacts", "Applying", "user", "T-411", KEEP, U(
    ("application_id", "S1"), ("kind", "S1", "", "resume | cover_letter"),
    ("file_id", "S2", "P"), ("content_sha256", "S1"), ("fact_ids", "S1"), ("prompt_version", "S1"),
    ("validator_report", "S1", "F")))
table("application_drafts", "Applying", "user", "T-412", KEEP, U(
    ("application_id", "S1"),
    ("resume", "S2", "F", "tailored resume document: roles and lines, each with the fact ids behind it"),
    ("cover_letter", "S2", "F", "cover letter text and fact ids, null until one is drafted"),
    ("field_labels", "S1", "UF", "form field signature to the employer's label, so the review screen can name each answer"),
    ("prompt_version", "S1"),
    ("version", "S1", "", "draft version an approval names; each edit increments it (T-708)"),
    ("edited_at", "S1", "", "time of the last review-screen edit (T-708)"),
    ("last_client_key", "S1", "", "client key of the last edit, so a repeated edit is a no-op (T-708)"),
    ("cited_fact_ids", "S1", "", "experience fact ids the resume and letter cite; part of an approval's input fingerprint (T-704)")),
    note="Written only after the provenance validator passed; edits from the review screen re-run it before saving.")
table("application_snapshots", "Applying", "user", "T-411", KEEP, U(
    ("application_id", "S1"), ("resume_artifact_id", "S1"), ("cover_artifact_id", "S1"),
    ("form_schema_id", "S0"),
    ("enc_answers", "S3", "EN", "exact answers submitted, including self-ID; JSON encrypted with the DEK"),
    ("answers_digest", "S1", "", "SHA-256 of the canonical plaintext; proves immutability"),
    ("submitted_at", "S1"),
    ("attempt", "S1", "", "1 + undone observed submits; the undone attempt stays as history (T-510 CO-12)")),
    note="Immutable: no UPDATE (trigger).")
table("form_schemas", "Applying", "global", "T-405", "versioned", G(
    ("ats", "S0"), ("signature", "S0"), ("schema", "S0", "U", "labels and options only; never user values"),
    ("source", "S0", "", "api | dom"), ("version", "S0")),
    note="DOM-sourced schemas come from the user's browser; strip any prefilled values before upload (TM-EXT-05).")
table("field_mappings", "Applying", "global", "T-405", "versioned", G(
    ("signature", "S0"), ("intent_id", "S0"), ("value_rule", "S0", "", "rule, never a user value"),
    ("confidence", "S0"), ("method", "S0"), ("evidence_count", "S0", "", "distinct users who confirmed"),
    ("reviewed_at", "S0")),
    note="Shared cache: a mapping is trusted at >= 0.95 only after review or k distinct confirmations (AB-16).")
table("needs_you_items", "Applying", "user", "T-410", "resolved items kept 1 year", U(
    ("application_id", "S1"), ("kind", "S1"), ("reason", "S1", "F"), ("question_text", "S1", "UF"),
    ("context", "S1", "UF"), ("suggested_answer", "S2", "F", "never offered for S3 or risky intents"),
    ("suggested_fact_ids", "S1"), ("resolution", "S2", "F"), ("resolved_at", "S1"),
    ("field_signature", "S0", "", "set on field items: the form field the item asks about"),
    ("intent_key", "S0"), ("workflow_id", "S1", "", "set on application items: the durable workflow waiting on it"),
    ("resolution_kind", "S1", "", "answered_saved | answered_once | done | withdrawn")))
table("attempt_traces", "Applying", "user", "T-405", "30 days (D-16), S3 lifecycle rule", U(
    ("application_id", "S1"), ("runtime", "S1", "", "extension | runner"),
    ("trace_file_id", "S3", "P", "screenshots/DOM of a filled form; self-ID fields masked at capture, object encrypted with the DEK"),
    ("outcome", "S1"), ("challenge_detected", "S1"), ("started_at", "S1"), ("ended_at", "S1")))
table("auto_attempts", "Applying", "user", "T-409", KEEP, U(
    ("application_id", "S1"),
    ("token_hash", "S2", "", "sha256 of a 256-bit one-time token; the token is never stored and expires in 15 minutes"),
    ("target_host", "S0", "", "the one ATS host the runner may reach"),
    ("state", "S1", "", "issued | bundle_served | permit_issued | submit_intent | settled | expired"),
    ("submit_intent_at", "S1", "", "set when the click gate passed; after it the attempt is never retried"),
    ("task_arn", "S0", "", "the runner task, for the stop event"),
    ("result", "S1", "", "closed shape: outcome, challenge kind, counts; no field values"),
    ("expires_at", "S1"), ("settled_at", "S1"),
    ("channel", "S1", "", "runner | extension (T-957); immutable"),
    ("pairing_id", "S1", "", "the paired browser of an extension attempt; immutable")))
table("send_permits", "Applying", "user", "T-957", KEEP, U(
    ("attempt_id", "S1"),
    ("pairing_id", "S1", "", "the paired browser the permit was given to"),
    ("permit_hash", "S2", "", "sha256 of 32 random bytes; the permit is never stored, lasts 60 seconds and works once"),
    ("target_host", "S0", "", "the one host the click may happen on"),
    ("path_prefix", "S1", "", "the posting's apply path on that host"),
    ("env", "S0", "", "the deployment that issued it"),
    ("check_class", "S0", "", "none | passive: the bot check the server saw at the permit"),
    ("state", "S1", "", "issued | used | revoked | expired"),
    ("expires_at", "S1"), ("used_at", "S1")))
