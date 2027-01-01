# Experience
table("experience_items", "Experience", "user", "T-203", KEEP, U(
    ("employer", "S1", "F"), ("title", "S1", "F"), ("start_date", "S1"), ("end_date", "S1"),
    ("location", "S2"), ("employment_type", "S1"), ("source_file_id", "S2", "P"),
    ("kind", "S1", "", "role | education | volunteer"), ("origin", "S1", "", "resume | user"),
    ("source_import_id", "S1"), ("header_start", "S1", "", "span of the role header in the import text"),
    ("header_end", "S1"), ("match_key", "S1", "F", "normalized employer|title, for re-import matching"),
    ("start_precision", "S1", "", "year | month"), ("end_precision", "S1"), ("is_current", "S1"),
    ("about_work_hash", "S2", "", "hash of the title and employer the person confirmed to be about their work after the screen was unsure (T-741 D11); never the text")))
table("experience_facts", "Experience", "user", "T-203", KEEP, U(
    ("experience_item_id", "S1"), ("text", "S1", "F"), ("metric_value", "S1"), ("metric_unit", "S1"),
    ("tools", "S1", "F"), ("source_span", "S1", "", "unused since T-203 (span_start/span_end); contract later"),
    ("never_use", "S1"), ("is_public", "S1", "", "T-605 publishes only facts with is_public"),
    ("user_verified_at", "S1"), ("embedding", "S1", "F", "vector; embeddings can leak content, so S1 not S0"),
    ("origin", "S1", "", "resume | user; resume facts must carry a span (CHECK)"),
    ("source_import_id", "S1"), ("span_start", "S1", "", "offsets into the import's normalized text"),
    ("span_end", "S1"), ("text_hash", "S1", "", "sha256 of the normalized fact text, for dedupe"),
    ("about_work_hash", "S2", "", "hash of the text the person confirmed to be about their work after the screen was unsure (T-741 D11); an edit clears it"),
    ("user_edited_at", "S1", "", "merges never overwrite an edited fact")))
table("projects", "Experience", "user", "T-203", KEEP, U(
    ("name", "S1", "F"), ("description", "S1", "F"), ("url", "S1", "F"), ("fact_ids", "S1"), ("is_public", "S1"),
    ("source_import_id", "S1")))
table("skills", "Experience", "user", "T-203", KEEP, U(
    ("name", "S1", "F"), ("level", "S1"), ("years", "S1"), ("source", "S1"), ("source_import_id", "S1")))
table("resume_imports", "Experience", "user", "T-203", KEEP, U(
    ("file_id", "S2", "P", "files row with purpose resume; set null if the file is deleted"),
    ("status", "S1", "", "queued | extracting | parsing | merging | review | done | failed"),
    ("error_code", "S1", "", "closed enum (docs/design/T-203.md section 3.3); never free text"),
    ("extractor_version", "S1"), ("text_sha256", "S1", "", "of the normalized text; equal hash short-circuits re-parsing"),
    ("enc_extracted_text", "S2", "EFU", "normalized resume text; fact spans index into the decrypted string"),
    ("text_length", "S1"), ("name_check", "S1", "", "match | mismatch | not_found (AB-07)"),
    ("stats", "S1", "", "jsonb counts only"), ("prompt_version", "S1"),
    ("wrapped_key", "S2", "K", "per-import staging key wrapped by the import CMK while the text is staged; cleared by the 24 h purge"),
    ("staged_at", "S1", "", "when the text was staged under the import key; purged 24 h later")),
    note="The model sees only a redacted copy (contact details, name line and S3-shaped lines removed). The worker stages the text under a per-import key (ADR-0026 amendment); the API only opens it to show sources during the 24 h review, then it is purged and sources answer expired.")
table("experience_notes", "Experience", "user", "T-741", "24 hours after it was started", U(
    ("label", "S1", "", "class_project | part_time_job | club | volunteering | other"),
    ("status", "S1", "", "reading | question | ready | failed"),
    ("round", "S1", "", "1 or 2 by CHECK; a third model call cannot happen"),
    ("asked", "S1", "", "null | did | result: the one question that was asked"),
    ("error_code", "S1", "", "nothing_found | read_failed | over_budget; never free text"),
    ("enc_text", "S2", "EFU", "the words the person typed, after the screen cut what it cut; encrypted under the note's own key"),
    ("enc_reading", "S2", "EFU", "what was read from the words: entry, lines and the question; under the same key"),
    ("wrapped_key", "S2", "K", "the note key wrapped by the import CMK (context purpose experience_note); made by the API, opened by the worker"),
    ("prompt_version", "S1")),
    note="One open draft per person. Nothing enters the experience bank before the person confirms; then the lines are written and this row deleted in one transaction. No column says that the screen cut something (T-864 section 5).")
table("voice_profile", "Experience", "user", "T-209", KEEP, U(
    ("sample_file_ids", "S1", "P"), ("style_features", "S1", "F", "jsonb"), ("banned_phrases", "S1", "F")))
