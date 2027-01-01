# Interviews, coach, agents
table("interview_items", "Coach/agents", "user", "T-506", KEEP, U(
    ("application_id", "S1"), ("email_event_id", "S1"),
    ("scheduling_url", "S2", "U", "extracted link; opened by the user, never fetched by us"),
    ("deadline_at", "S1", "", "reply-by time from the email"), ("status", "S1"),
    ("scheduled_at", "S1"), ("thank_you_sent_at", "S1"), ("provider", "S0"), ("sender_verified", "S1"),
    ("cancelled_at", "S1", "", "the organizer cancelled the invitation (T-847)"),
    ("kind", "S1", "", "kind of interview: suggested from the invitation, or chosen (T-845)"),
    ("kind_source", "S1", "", "suggested or chosen")))
table("interview_invitations", "Coach/agents", "user", "T-847", "18 months", [
    ("id", "S1"), ("user_id", "S1", "", "RLS key"), ("interview_item_id", "S1"),
    ("ical_uid", "S2", "", "the calendar's id for the event; a later invitation for it replaces this row"),
    ("sequence", "S1"), ("ends_at", "S1"), ("time_zone", "S1", "", "IANA zone the invitation was written in"),
    ("location", "S2", "", "place from the invitation; dropped when the sender was not authenticated and it held a link"),
    ("meeting_url", "S2", "U", "https link on a known video host; opened by the person, never fetched by us"),
    ("format", "S1"), ("interviewers", "S2", "", "names only, at most five, never addresses"),
    ("organizer_hash", "S1", "", "salt and HMAC-SHA256 of the ORGANIZER address; the address is never stored; a later invitation may move or cancel only if it matches"),
    ("created_at", "S1"), ("updated_at", "S1")],
    analytics=False, note="Invitation content follows the email data's retention (T-847 AC 5).")
table("intro_versions", "Coach/agents", "user", "T-846", KEEP, U(
    ("kind", "S1"), ("profile_key", "S1", "F", "the person's own label for a set of answers"),
    ("pieces", "S1", "F", "answer pieces: text, cited fact ids, or the person's own words"),
    ("spoken_text", "S1", "F"), ("seconds", "S1", "", "spoken length at 150 words a minute"),
    ("fact_ids", "S1"), ("edited", "S1", "", "the person's own text: never sent to a model"),
    ("prompt_version", "S0")),
    note="Free text may contain special-category details the user chose to write; excluded from analytics.", analytics=False)
table("intro_requests", "Coach/agents", "user", "T-846", "30 days", U(
    ("kind", "S1"), ("profile_key", "S1", "F", "the person's own label for a set of answers"),
    ("job_id", "S0", "", "the posting the answer is for, or null"),
    ("own_words", "S2", "F", "what the person typed for this answer; emptied when the worker finishes"),
    ("status", "S1"), ("refusal", "S1", "", "a fixed reason code, never text"),
    ("version_id", "S1", "", "the saved version the request produced")),
    note="Free text the person chose to write; excluded from analytics.", analytics=False)
table("prep_packs", "Coach/agents", "user", "T-601", KEEP, U(
    ("application_id", "S1"), ("questions", "S1", "F", "selected questions, story map, gaps and asks"),
    ("company_brief", "S1", "F", "unused since T-601 part 3; dropped by a later contract step"),
    ("sources", "S0", "U", "brief sources: posting and company ids, URLs, titles"),
    ("fact_ids", "S1"), ("interview_item_id", "S1"), ("stage", "S1"), ("status", "S1"),
    ("brief_status", "S1"), ("brief", "S1", "F", "company brief claims, each with source ids (T-601 AC 2)"),
    ("prompt_versions", "S0"), ("pack_version", "S0")))
table("story_bank", "Coach/agents", "user", "T-601", KEEP, U(
    ("title", "S1", "F"), ("situation", "S1", "F"), ("task", "S1", "F"), ("action", "S1", "F"), ("result", "S1", "F"),
    ("fact_ids", "S1", "", "never empty (story_bank_cites_facts_ck, T-601 AC 1)"), ("question_ids", "S1"),
    ("item_id", "S1"), ("story_key", "S0", "", "sha256 of item id and sorted fact ids"),
    ("competencies", "S1"), ("edited_at", "S1"), ("hidden_at", "S1")),
    note="Free text may contain special-category details the user chose to write; excluded from analytics.", analytics=False)
table("practice_sessions", "Coach/agents", "user", "T-602", "audio 24 h; rest until deleted", U(
    ("prep_pack_id", "S1"), ("question_id", "S1"),
    ("audio_file_id", "S2", "P", "deleted within 24 hours (D-19)"), ("audio_deleted_at", "S1"),
    ("transcript", "S2", "F"), ("rubric_scores", "S1"), ("feedback", "S1", "F"),
    ("mode", "S1", "", "voice | text"),
    ("status", "S1", "", "awaiting_answer | transcribing | scoring | done | failed"),
    ("question_key", "S1", "", "pack:<id> | req:<id> | common:<id>"),
    ("question_text", "S1", "F", "from our packs and templates only"),
    ("duration_ms", "S1"), ("metrics", "S1", "", "numbers only: speaking time, words, pace, filler counts"),
    ("judgement", "S2", "F", "the model's categories and transcript quotes; the per-user score cache"),
    ("score_key", "S0", "", "hash of rubric version, prompt version, question and transcript"),
    ("rubric_version", "S0"), ("stt_provider", "S0"),
    ("stt_job_id", "S1", "", "random provider job name; carries no user or session id"),
    ("failure", "S1", "", "stt_failed | too_short | too_long | no_speech | score_unavailable")))
table("practice_schedule", "Coach/agents", "user", "T-602", KEEP, U(
    ("question_key", "S1"), ("box", "S1", "", "Leitner box 1 to 5"), ("due_at", "S1"),
    ("last_score", "S1"), ("last_session_id", "S1")))
table("system_checks", "Platform", "global", "T-602", "overwritten by each check", [
    ("name", "S0", "", "e.g. aws_ai_opt_out"), ("ok", "S0"), ("checked_at", "S0"),
    ("detail_code", "S0")])
table("agent_runs", "Coach/agents", "user", "T-607", "1 year", U(
    ("agent_type", "S1"), ("status", "S1"), ("budget", "S1"), ("started_at", "S1"), ("ended_at", "S1"),
    ("killed_by", "S1"),
    ("request_key", "S1", "", "the user request's outbox key (agent type, user id, UTC day); one run per key")))
table("agent_actions", "Coach/agents", "user", "T-607", "1 year", U(
    ("run_id", "S1"), ("kind", "S1"), ("target", "S2", "", "recipient or destination"),
    ("draft_id", "S1"), ("status", "S1", "", "pending_approval | approved | rejected | executed | expired"),
    ("approved_at", "S1"), ("approved_session_id", "S1"), ("executed_at", "S1")))
table("outbound_drafts", "Coach/agents", "user", "T-607", "1 year", U(
    ("action_id", "S1"), ("channel", "S1"), ("recipient_name", "S2", "N"), ("recipient_email", "S2", "N"),
    ("subject", "S1", "F"), ("body", "S1", "F"), ("fact_ids", "S1")))
table("contacts", "Coach/agents", "user", "T-604", "1 year after last use; deleted with the user", U(
    ("company_id", "S0"), ("name", "S2", "N", "third-party personal data"), ("role_title", "S1", "F"),
    ("email", "S2", "N", "null when the person has no published address"), ("email_hash", "S2", "H"),
    ("job_id", "S0"), ("role_bucket", "S1"), ("last_used_at", "S1"),
    ("source_url", "S0"), ("source", "S1", "", "user | company_page (GitHub is not a source)"),
    ("suppressed", "S1", "", "this user's own mark; the global list is read through app_contact_is_suppressed")),
    note="Data about people who are not users: minimised, never shared across users, no bulk export (AB-14).")
table("outreach_crawls", "Coach/agents", "user", "T-604", "30 days", U(
    ("company_id", "S0"), ("crawled_at", "S1", "", "a company is not crawled again for this user within 7 days"),
    ("pages_read", "S1"), ("found", "S1", "", "candidate count only; no page text or contact")))
table("contact_suppressions", "Coach/agents", "system", "T-604", "kept indefinitely (opt-out proof)", G(
    ("email_hash", "S2", "H", "anyone who opted out is never drafted to again, by any user"),
    ("source", "S0", "", "recipient_link | recipient_reply | user_marked | admin"), ("key_version", "S0")))
table("portfolio_sites", "Coach/agents", "user", "T-605", KEEP, U(
    ("hostname", "S1", "F"), ("theme", "S1"), ("published_at", "S1"), ("public_fact_ids", "S1"),
    ("export_target", "S1")))
