"""Data classification register (T-005).

Every planned table and column, with its class (S0-S3, doc 05 section 1) and handling flags.
This file is the contract T-101 builds the schema against: a CI test added by T-101 fails when a
Drizzle column is missing here or carries a different class (see item_security.py, T-101).

Flags (a column may carry several):
  E  field-level encryption with the user's DEK (AES-256-GCM, row id as AAD); column named enc_*
  K  encrypted with a dedicated KMS key separate from user DEKs (third-party credentials)
  H  stored only as a keyed hash (HMAC-SHA-256 with a server pepper), never as plaintext
  N  never_llm: the gateway rejects any route input containing this field
  U  untrusted third-party text (job postings, form labels, emails, web pages): prompt-injection
     carrier; only routes with no tools and schema-only output may read it
  P  pointer: the column holds an object key or id; its class is the class of the referenced object
  F  free text or user-authored content (anything the user types, or generated text about them);
     never readable by the analytics role (T-101)

Rules enforced by tools/check.py:
  - every column has a class in S0..S3
  - every S3 column carries E or P, and N
  - every K column is S2 or S3
  - every user-owned table has rls=True and a user_id column
  - F is only set on S1/S2 columns; analytics grants in packages/db/migrations cover only S0/S1
    columns without E/K/H/F, and none on tables with analytics=False or owner system
Logging rule (T-105): S2 values are redacted in logs and traces; S3 values and E/K/H columns are
never logged at all, not even redacted fragments.
"""

T = []

def table(name, domain, owner, item, retention, cols, rls=None, note="", analytics=None):
    """owner: user (row belongs to one user; RLS on user_id), global (shared reference data,
    read-only to the app role), system (platform-internal; no end-user access)."""
    T.append(dict(name=name, domain=domain, owner=owner, item=item, retention=retention,
                  rls=(owner == "user") if rls is None else rls, note=note,
                  analytics=(owner != "system") if analytics is None else analytics,
                  cols=[dict(zip(("name", "cls", "flags", "note"), c + ("",) * (4 - len(c)))) for c in cols]))

# Shorthands for columns every user-owned table carries.
def U(*extra):
    return [("id", "S1", "", "uuid v7"), ("user_id", "S1", "", "RLS key")] + list(extra) + [
        ("created_at", "S1"), ("updated_at", "S1")]

def G(*extra):
    return [("id", "S0", "", "uuid v7")] + list(extra) + [("created_at", "S0"), ("updated_at", "S0")]

KEEP = "until the user deletes it or the account (crypto-shred, D-16)"

# ---------------------------------------------------------------- Identity
table("users", "Identity", "user", "T-101", KEEP, [
    ("id", "S1", "", "uuid v7; also the RLS key (policy id = app.user_id)"),
    ("workos_user_id", "S2", "N", "WorkOS AuthKit user id, external reference (ADR-0006)"),
    ("email", "S2", "N", "login email; also the base of the +jobs address (D-04b)"),
    ("email_verified_at", "S1"),
    ("display_name", "S2", "N"),
    ("legal_name", "S2", "N", "name used on applications; resolved into fill plans, not prompts"),
    ("phone", "S2", "N"),
    ("wrapped_dek", "S2", "K", "user DEK wrapped by the environment KMS key; destroyed on deletion"),
    ("dek_version", "S1"),
    ("plus_tag", "S1", "", "default 'jobs' (D-04b)"),
    ("status", "S1", "", "active | disabled | pending_deletion"),
    ("auth_link_pending", "S1", "", "true while an identity link awaits user confirmation (T-103 S4)"),
    ("deleted_at", "S1"),
    ("last_active_at", "S1", "", "UTC day of the last authenticated request, written at most once a day (T-705)"),
    ("ai_consent", "S1", "", "granted | declined | null (never asked); the gateway refuses user calls unless granted at the current version (T-924)"),
    ("ai_consent_version", "S1", "", "version of the disclosure the answer was given to (packages/contracts ai-consent.generated.ts)"),
    ("ai_consent_at", "S1", "", "when the current answer was given; the history is ai_consent.* rows in audit_events"),
    ("created_at", "S1"), ("updated_at", "S1")],
    note="Contact fields are fill-plan inputs; tailoring prompts use placeholders, not values.")
table("user_settings", "Identity", "user", "T-101", KEEP, U(
    ("timezone", "S1"), ("locale", "S1"), ("notification_prefs", "S1", "", "jsonb"),
    ("quiet_hours", "S1"), ("default_autonomy", "S1", "", "manual | one_tap | auto; auto needs step-up MFA")))
table("onboarding_steps", "Identity", "user", "T-208", KEEP, U(
    ("step", "S1", "", "closed enum of onboarding steps"), ("outcome", "S1", "", "done | skipped"),
    ("completed_at", "S1")))
table("known_devices", "Identity", "user", "T-510", "400 days after last seen", U(
    ("device_hash", "S1", "H", "HMAC of the user id and the __Host-ap_device cookie id; never the id itself"),
    ("first_seen_at", "S1"), ("last_seen_at", "S1"),
    ("notified_at", "S1", "", "NULL while a new-device notice is held back by the hourly cap")),
    analytics=False, note="CO-21 new-device sign-in notice (TM-AUT-01, AB-15). No device label, IP or user agent.")
table("extension_pairings", "Identity", "user", "T-103", "90 days after revoke or expiry", U(
    ("token_hash", "S2", "H", "short-lived, audience 'extension'"),
    ("refresh_family_id", "S1", "", "refresh-token rotation family; reuse revokes the family"),
    ("pairing_id", "S1", "", "groups every refresh-token row of one paired device"),
    ("used_at", "S1", "", "set on rotation; a second presentation is reuse (TM-EXT-03)"),
    ("device_label", "S2"),
    ("installation_id", "S1", "", "random id of one extension install (T-726); links a user's own re-pairs, grants nothing"),
    ("audience", "S1", "", "extension | mobile (T-901)"), ("expires_at", "S1"), ("revoked_at", "S1"),
    ("device_public_jwk", "S2", "", "public P-256 JWK of the phone's hardware key (T-901 T2b); a stable device id, so S2; null for the extension"),
    ("device_key_thumbprint", "S2", "", "RFC 7638 thumbprint of device_public_jwk; keys the DPoP jti replay set"),
    ("platform", "S1", "", "ios | android, sent at phone pairing so the device list names the phone (T-931); the OS only. Client-asserted: display label only, never used for authorization, rate limits or push routing")))
table("consents", "Identity", "user", "T-210", "life of account + 3 years (legal proof), then deleted", U(
    ("purpose", "S1", "", "tos | privacy | gmail | voice_audio | llm_processing | agent_sending | auto_lane"),
    ("policy_version", "S1"), ("granted", "S1"), ("granted_at", "S1"), ("revoked_at", "S1"),
    ("source", "S1", "", "onboarding | settings | oauth"), ("ip_hash", "S2", "H")),
    note="Append-only (new row per change).")

# ---------------------------------------------------------------- Profiles
table("profiles", "Profiles", "user", "T-202", KEEP, U(
    ("name", "S1", "F"), ("is_default", "S1"), ("autonomy", "S1", "", "manual | one_tap | auto"),
    ("daily_cap", "S1", "", "bounded by the hard ceiling in T-311"), ("weekly_cap", "S1"),
    ("fit_threshold", "S1"), ("contact_email_override", "S2", "N"), ("archived_at", "S1"),
    ("cover_template_approved_at", "S1", "", "set when the user approves the first cover letter written for this profile (T-403)"),
    ("match_requested_at", "S1", "", "set by an edit that changes match inputs; the fan-out turns it into a run (T-705)"),
    ("match_enqueued_at", "S1", "", "set by the match fan-out when it enqueues a run (T-705)"),
    ("last_matched_at", "S1", "", "start time of the last match run (T-705)")))
table("profile_titles", "Profiles", "user", "T-202", KEEP, U(
    ("profile_id", "S1"), ("title_id", "S1", "", "FK title_catalog"), ("seniority_level_id", "S1"),
    ("priority", "S1")))
table("profile_preferences", "Profiles", "user", "T-204", KEEP, U(
    ("profile_id", "S1"),
    ("comp_floor", "S2"), ("comp_target", "S2"), ("comp_currency", "S1"), ("comp_basis", "S1", "", "base | total"),
    ("locations", "S2", "", "jsonb: places + radius"),
    ("home_geo", "S2", "N", "geocoded point; never leaves the matcher"),
    ("work_modes", "S1"), ("relocation_ok", "S2"), ("company_sizes", "S1"), ("industries", "S1"),
    ("excluded_company_ids", "S1"), ("visa_sponsorship_needed", "S2", "", "risky intent; never composed"),
    ("start_date", "S1")))
table("profile_resume_variants", "Profiles", "user", "T-202", KEEP, U(
    ("profile_id", "S1"), ("file_id", "S2", "P", "FK files"), ("label", "S1", "F"), ("is_primary", "S1")))
table("profile_answer_overrides", "Profiles", "user", "T-202", KEEP, U(
    ("profile_id", "S1"), ("intent_id", "S0"),
    ("value", "S2", "", "only for intents whose sensitivity is below S3"),
    ("enc_value", "S3", "EN", "only for S3 intents; CHECK constraint keeps value NULL then"),
    ("confirmed_at", "S1")))

# ---------------------------------------------------------------- Experience
table("experience_items", "Experience", "user", "T-203", KEEP, U(
    ("employer", "S1", "F"), ("title", "S1", "F"), ("start_date", "S1"), ("end_date", "S1"),
    ("location", "S2"), ("employment_type", "S1"), ("source_file_id", "S2", "P"),
    ("kind", "S1", "", "role | education | volunteer"), ("origin", "S1", "", "resume | user"),
    ("source_import_id", "S1"), ("header_start", "S1", "", "span of the role header in the import text"),
    ("header_end", "S1"), ("match_key", "S1", "F", "normalized employer|title, for re-import matching"),
    ("start_precision", "S1", "", "year | month"), ("end_precision", "S1"), ("is_current", "S1")))
table("experience_facts", "Experience", "user", "T-203", KEEP, U(
    ("experience_item_id", "S1"), ("text", "S1", "F"), ("metric_value", "S1"), ("metric_unit", "S1"),
    ("tools", "S1", "F"), ("source_span", "S1", "", "unused since T-203 (span_start/span_end); contract later"),
    ("never_use", "S1"), ("is_public", "S1", "", "T-605 publishes only facts with is_public"),
    ("user_verified_at", "S1"), ("embedding", "S1", "F", "vector; embeddings can leak content, so S1 not S0"),
    ("origin", "S1", "", "resume | user; resume facts must carry a span (CHECK)"),
    ("source_import_id", "S1"), ("span_start", "S1", "", "offsets into the import's normalized text"),
    ("span_end", "S1"), ("text_hash", "S1", "", "sha256 of the normalized fact text, for dedupe"),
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
table("voice_profile", "Experience", "user", "T-209", KEEP, U(
    ("sample_file_ids", "S1", "P"), ("style_features", "S1", "F", "jsonb"), ("banned_phrases", "S1", "F")))

# ---------------------------------------------------------------- Answers
table("question_intents", "Answers", "global", "T-205", "versioned; never deleted", G(
    ("key", "S0"), ("version", "S0"), ("label", "S0"), ("risk_class", "S0", "", "risky intents only use confirmed answers"),
    ("sensitivity", "S0", "", "S0..S3: decides value vs enc_value storage and never_llm"),
    ("answer_type", "S0"), ("inheritance_rule", "S0"), ("exemplars", "S0", "", "reviewed text only; no user data")))
table("intent_lexicon", "Answers", "global", "T-205", "versioned", G(
    ("intent_id", "S0"), ("pattern", "S0", "", "regex built from escaped phrases only"), ("kind", "S0"),
    ("weight", "S0"), ("version", "S0")))
table("answers", "Answers", "user", "T-206", KEEP, U(
    ("intent_id", "S0"),
    ("value", "S2", "", "S1/S2 intents: work authorization, salary, notice period, links"),
    ("enc_value", "S3", "EN", "S3 intents: EEO, veteran, disability, criminal history, DOB, government ID"),
    ("source", "S1", "", "user | pack | composed; risky intents must be user"),
    ("fact_ids", "S1"), ("confirmed_at", "S1")),
    note="Viewing or changing an S3 answer writes an audit event (T-206).")
table("field_mapping_confirmations", "Answers", "user", "T-956", KEEP, U(
    ("question_key", "S0", "", "ats-core questionKey: the question on every ATS"),
    ("intent_key", "S0", "", "the intent the person confirmed this question asks"),
    ("confirmed_at", "S1")),
    analytics=False)
table("question_answers", "Answers", "user", "T-956", KEEP, U(
    ("question_key", "S0", "", "ats-core questionKey: the question on every ATS"),
    ("family", "S0", "", "text | long_text | single | multi | boolean"),
    ("value", "S2", "F", "the answer to a plain question; never a risky or S3-looking one; never in audit"),
    ("company_id", "S1", "", "employer it was given for; a long answer is used again only there"),
    ("reuse_everywhere", "S1", "", "the person chose to use a long answer for every employer"),
    ("confirmed_at", "S1")),
    analytics=False)
table("application_answers", "Answers", "user", "T-404", KEEP, U(
    ("application_id", "S1"), ("field_signature", "S0", "", "hash of the form field; unique per application"),
    ("intent_key", "S0", "", "null for unknown questions"),
    ("decision", "S1", "", "stored | derive | compose_text | skip_optional | needs_you"),
    ("status", "S1", "", "pending | ready | needs_you | superseded"),
    ("answer_ref", "S1", "", "reference for stored answers (answers:<id>, override:<id>, account:<field>, pack:<id>); never an S3 value"),
    ("value", "S2", "F", "derived or composed text only"),
    ("fact_ids", "S1", "", "facts a composed or derived answer came from; required when a composed answer is ready"),
    ("validator_report", "S1", "F", "provenance report: issue codes and paths only, never text"),
    ("prompt_version", "S1")),
    note="S3 values are never stored here; at submit time T-411 copies the resolved values into the encrypted snapshot.")
table("question_observations", "Answers", "user", "T-205", "18 months, then aggregated", U(
    ("application_id", "S1"), ("ats", "S0"), ("raw_text", "S1", "UF", "employer-authored label, linked to the user"),
    ("normalized_text", "S1", "UF"), ("intent_id", "S0"), ("confidence", "S1"),
    ("method", "S1", "", "lexicon | embedding | model | user")),
    note="Promotion to a global exemplar strips the user link and needs review (AB-16).")

# ---------------------------------------------------------------- Catalog (public reference data)
table("title_catalog", "Catalog", "global", "T-201", "versioned", G(
    ("title", "S0"), ("normalized", "S0"), ("onet_code", "S0"), ("family_id", "S0"), ("synonyms", "S0"),
    ("source", "S0"), ("attribution", "S0")))
table("title_families", "Catalog", "global", "T-201", "versioned", G(("name", "S0"), ("track", "S0")))
table("title_family_question_packs", "Catalog", "global", "T-207", "versioned", G(
    ("family_id", "S0"), ("intent_id", "S0"), ("prompt_text", "S0"), ("help_text", "S0"),
    ("answer_type", "S0"), ("position", "S0"), ("version", "S0")))
table("seniority_levels", "Catalog", "global", "T-201", "versioned", G(
    ("key", "S0"), ("label", "S0"), ("rank", "S0"), ("track", "S0")))

# ---------------------------------------------------------------- Discovery (public, integrity matters)
table("companies", "Discovery", "global", "T-304", "kept; retired flag", G(
    ("name", "S0"), ("normalized_name", "S0"), ("domain", "S0"), ("size_band", "S0"), ("industry", "S0"),
    ("added_by_user_id", "S1", "", "never exposed to other users or in public APIs")))
table("company_boards", "Discovery", "global", "T-304", "kept; retired flag", G(
    ("company_id", "S0"), ("ats", "S0"), ("slug", "S0"), ("url", "S0"), ("health", "S0"),
    ("last_checked_at", "S0"), ("etag", "S0"), ("failure_count", "S0"), ("retired_at", "S0"),
    ("discovered_via", "S0"),
    ("listing_held_at", "S0", "", "set when a listing would have closed over half the board's jobs"),
    ("refresh_interval_s", "S0", "", "adaptive cadence, 1 h to 24 h (T-714)"), ("due_at", "S0"),
    ("listing_hash", "S0", "", "hash of the last listing (T-714)"), ("last_changed_at", "S0"),
    ("last_modified", "S0", "", "HTTP Last-Modified for If-Modified-Since"),
    ("detail_refreshed_at", "S0"), ("detail_sweep_seq", "S0"),
    ("crawl_lane", "S0", "", "ats_feed, company_site, job_board or source_finding (T-950)"),
    ("host_key", "S0", "", "the host the board is fetched from, for the shared budget (T-950)"),
    ("lease_seq", "S0", "", "numbered lease: a write with an older number is refused (T-950)"),
    ("leased_by", "S0", "", "worker id holding the lease"), ("lease_until", "S0"),
    ("paused_until", "S0", "", "a bot check or robots.txt refusal pauses the board until this time (T-950)"),
    ("paused_reason", "S0", "", "robots_disallowed, bot_check or terms_withdrawn"),
    ("pause_count", "S0", "", "consecutive pauses; doubles the next pause, zero after a clean review")))
table("crawl_host_holds", "Discovery", "global", "T-950", "overwritten; an expired row is ignored", [
    ("host_key", "S0", "", "the host claims must skip"), ("until", "S0"),
    ("reason", "S0", "", "budget_paused, hourly_cap, robots_disallowed or bot_check"),
    ("set_by", "S0", "", "worker id"), ("set_at", "S0")],
    note="Steers claims only; the shared host budget in Valkey stays the authority for rates.")
table("crawl_board_events", "Discovery", "global", "T-950", "1 year", [
    ("id", "S0", "", "uuid v7"), ("board_id", "S0"), ("kind", "S0", "", "paused or resumed"),
    ("reason", "S0"), ("pause_count", "S0"), ("paused_until", "S0"), ("lease_seq", "S0"),
    ("trace_id", "S0"), ("created_at", "S0")],
    note="Append-only (no UPDATE, DELETE or TRUNCATE). Holds no user data.")
table("posting_quarantine", "Discovery", "global", "T-822",
      "until the posting reads again, leaves the listing, or its board is removed", [
    ("id", "S0", "", "uuid v7"), ("board_id", "S0"), ("source_id", "S0"),
    ("external_id", "S0", "", "the hiring system's own id of the posting"),
    ("reason", "S0", "", "entry_unreadable, normalize_failed, record_invalid or no_link"),
    ("field_path", "S0", "", "a field path of our own schemas; letters, digits, dot, dash, underscore"),
    ("first_seen_at", "S0"), ("last_seen_at", "S0")],
    note="Postings a board lists but that could not be read. Never holds posting text. Holds no user data.")
table("job_sources", "Discovery", "global", "T-301", "kept", G(
    ("key", "S0"), ("name", "S0"), ("terms_flags", "S0", "", "attribution, call limits, commercial use"),
    ("licence_note", "S0"), ("enabled", "S0")))
table("jobs", "Discovery", "global", "T-306", "closed jobs kept 2 years for analytics", G(
    ("source_id", "S0"), ("company_id", "S0"), ("board_id", "S0"), ("external_id", "S0"),
    ("canonical_url", "S0", "U"), ("title", "S0", "U"), ("title_id", "S0"), ("seniority", "S0"),
    ("location", "S0", "U"), ("remote_type", "S0"), ("comp_min", "S0"), ("comp_max", "S0"),
    ("pay_min", "S0", "", "pay range in whole currency units, bigint (T-822); replaces comp_min"),
    ("pay_max", "S0", "", "replaces comp_max"),
    ("comp_currency", "S0"), ("description_text", "S0", "U", "prompt-injection carrier"),
    ("posted_at", "S0"), ("first_seen_at", "S0"), ("last_seen_at", "S0"), ("closed_at", "S0"),
    ("missing_count", "S0", "", "consecutive complete listings without the job"), ("first_missing_at", "S0"),
    ("content_hash", "S0"), ("version", "S0"), ("terms_flags", "S0"), ("ghost_score", "S0"),
    ("dedupe_fingerprint", "S0"), ("form_schema_id", "S0"),
    ("normalized_title", "S0", "U", "derived from the posting title"), ("title_match_score", "S0"),
    ("seniority_source", "S0"), ("comp_period", "S0"), ("comp_source", "S0"),
    ("description_hash", "S0"), ("enrich_status", "S0"), ("enrich_attempts", "S0"),
    ("enriched_hash", "S0"), ("enriched_at", "S0"), ("enrich_claimed_at", "S0"), ("enrich_level", "S0"), ("enrich_batch_id", "S0"),
    ("duplicate_of", "S0", "", "canonical job this posting repeats (T-307)"), ("repost_count", "S0"),
    ("role_id", "S0", "", "the role (copy group) this posting belongs to (T-961)"),
    ("source_tier", "S0", "", "employer_posted, employer_claimed, company_site or job_board; derived, never typed in (T-961)"),
    ("ghost_reasons", "S0", "", "named ghost-risk signals, closed list in apps/workers/src/dedupe/ghost.ts"),
    ("listing_hash", "S0", "", "hash of the list entry behind the stored detail (T-714)"),
    ("scam_scored_hash", "S0", "", "content hash the scam score was last computed for (CO-16 part 2)")))
table("job_locations", "Discovery", "global", "T-306", "with the job", G(
    ("job_id", "S0"), ("raw", "S0", "U"), ("city", "S0"), ("region", "S0"), ("country", "S0"),
    ("geo_place_id", "S0"), ("lat", "S0"), ("lon", "S0"), ("kind", "S0")))
table("geo_places", "Discovery", "global", "T-306", "versioned; GeoNames cities15000 (CC BY 4.0)", G(
    ("name", "S0"), ("ascii_name", "S0"), ("region", "S0"), ("country", "S0"), ("lat", "S0"),
    ("lon", "S0"), ("population", "S0"), ("alt_names", "S0")))
table("job_enrichments", "Discovery", "global", "T-306",
      "unreferenced rows deleted after 90 days (T-307 sweep)", G(
    ("content_hash", "S0"), ("enrichment_version", "S0"),
    ("requirements", "S0", "U", "model output derived from untrusted posting text"),
    ("knockouts", "S0", "U", "model output derived from untrusted posting text"),
    ("model_seniority", "S0"), ("prompt_versions", "S0"), ("cost_usd_micros", "S0")))
table("job_raw", "Discovery", "global", "T-301", "90 days", G(
    ("job_id", "S0"), ("payload_sha256", "S0"), ("object_key", "S0", "PU"), ("fetched_at", "S0"),
    ("http_status", "S0"), ("etag", "S0")))
table("job_requirements", "Discovery", "global", "T-306", "with the job", G(
    ("job_id", "S0"), ("kind", "S0"), ("text", "S0", "U"), ("importance", "S0"), ("route", "S0"),
    ("prompt_version", "S0"), ("required", "S0"), ("years", "S0"), ("content_hash", "S0")))
table("job_knockouts", "Discovery", "global", "T-306", "with the job", G(
    ("job_id", "S0"), ("kind", "S0", "", "citizenship | clearance | licence | on_site | no_sponsorship | other"),
    ("text", "S0", "U"), ("confidence", "S0"), ("quote_start", "S0"), ("quote_end", "S0"),
    ("detail", "S0", "U"), ("content_hash", "S0")))
table("job_embeddings", "Discovery", "global", "T-308", "with the job", G(
    ("job_id", "S0"), ("model", "S0"), ("vector", "S0"), ("content_hash", "S0")))
table("saved_links", "Discovery", "user", "T-408", KEEP, U(
    ("url", "S1", "UF", "saved from any site; resolved without fetching LinkedIn (D-11)"),
    ("title", "S1", "UF"), ("resolved_job_id", "S0"), ("resolution_status", "S1")))

# ---------------------------------------------------------------- Matching
table("matches", "Matching", "user", "T-309", "until job closes + 1 year", U(
    ("profile_id", "S1"), ("job_id", "S0"), ("score", "S1"), ("components", "S1", "", "jsonb"),
    ("explanation", "S1", "F"), ("lane", "S1"), ("lane_reasons", "S1"), ("policy_version", "S1"),
    ("weights_version", "S1"), ("status", "S1"), ("skip_reason", "S1", "F")))
table("posting_reports", "Matching", "user", "T-301", "with the job", U(
    ("job_id", "S0"), ("reason", "S1", "", "closed list: scam | fake_company | asks_for_payment | other"),
    ("note", "S1", "F", "the user's own words, at most 500 characters")),
    analytics=False, note="CO-16 part 1 user report of a posting (TM-DSC-02); one per user per job.")
table("posting_report_flags", "Matching", "global", "T-301", "with the job", G(
    ("job_id", "S0"), ("report_count", "S0", "", "distinct users who reported it, kept by a trigger"),
    ("established_count", "S0", "", "how many of those reporters were established accounts (CO-26), kept by the same trigger"),
    ("flagged_at", "S0", "", "set when the third ESTABLISHED account reports; queues human review, never deletes"),
    ("auto_signals", "S0", "", "closed scam signal codes from the automatic score, never posting text (CO-16 part 2)"),
    ("auto_flagged_at", "S0", "", "set when the automatic score flags the posting; the feed hides it until cleared"),
    ("auto_cleared_at", "S0", "", "set when a reviewer clears the automatic flag; the same content is not flagged again"),
    ("auto_content_hash", "S0", "", "the posting content hash that was flagged"),
    ("auto_cleared_by", "S1", "", "staff member who cleared the automatic flag (support_clear_posting_flag); meaningful only while auto_cleared_at is set"),
    ("auto_cleared_ref", "S1", "", "support ticket reference of that clear"),
    ("auto_cleared_reason", "S1", "", "closed-list reason code of that clear")),
    analytics=False, note="CO-16 part 1 counter; holds no user id.")

# ---------------------------------------------------------------- Applying
table("applications", "Applying", "user", "T-107", KEEP, U(
    ("profile_id", "S1"), ("job_id", "S0"), ("match_id", "S1"),
    ("state", "S1", "", "written only by core/state-machine (DB trigger)"), ("state_changed_at", "S1"),
    ("lane", "S1"), ("ats", "S0"), ("external_application_id", "S1"), ("submitted_at", "S1"),
    ("idempotency_key", "S1"),
    ("approval_inputs", "S1", "H", "SHA-256 over the ids and update times of the rows an approval covers (T-708)"),
    ("send_after", "S1", "", "earliest time an Auto application may be sent after a daily-limit deferral; set only by the state machine, never earlier (T-956)")))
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
    ("state", "S1", "", "issued | bundle_served | submit_intent | settled | expired"),
    ("submit_intent_at", "S1", "", "set when the click gate passed; after it the attempt is never retried"),
    ("task_arn", "S0", "", "the runner task, for the stop event"),
    ("result", "S1", "", "closed shape: outcome, challenge kind, counts; no field values"),
    ("expires_at", "S1"), ("settled_at", "S1")))

# ---------------------------------------------------------------- Inbox
table("gmail_connections", "Inbox", "user", "T-504", "purged on disconnect", U(
    ("google_sub", "S2", "N"), ("email", "S2", "N"),
    ("enc_refresh_token", "S2", "KN", "dedicated KMS key; only the gmail worker role can decrypt"),
    ("enc_access_token", "S2", "KN"), ("scopes", "S1"), ("history_id", "S1", "", "unused; superseded by history_cursor"),
    ("history_cursor", "S1", "", "Gmail history id (decimal string) of the last synced change"),
    ("last_sync_at", "S1"), ("last_push_at", "S1"), ("watch_expires_at", "S1"),
    ("mode", "S1", "", "dry_run | active"), ("status", "S1"), ("revoked_at", "S1")))
table("email_rules", "Inbox", "user", "T-501", KEEP, U(
    ("kind", "S1"), ("query", "S2", "", "contains the user's plus address"), ("label", "S1"),
    ("action", "S1"), ("version", "S1")))
table("email_events", "Inbox", "user", "T-504", "18 months", U(
    ("gmail_message_id", "S2"), ("gmail_thread_id", "S2"), ("sender_domain", "S1"),
    ("sender_address", "S2", "N"), ("subject_hash", "S2", "H"),
    ("category", "S1"), ("confidence", "S1"), ("method", "S1", "", "rule | model"),
    ("action_taken", "S1"), ("linked_application_id", "S1"), ("received_at", "S1"), ("dry_run", "S1")),
    note="No bodies or subjects stored (D-16). Verification-code mail is categorised and never actioned.")
table("undo_log", "Inbox", "user", "T-504", "30 days", U(
    ("email_event_id", "S1"), ("action", "S1"), ("labels_before", "S1"), ("labels_after", "S1"),
    ("undone_at", "S1"), ("expires_at", "S1")))

# ---------------------------------------------------------------- Insights
table("outcome_facts", "Insights", "user", "T-507", KEEP, U(
    ("application_id", "S1"), ("profile_id", "S1"), ("lane", "S1"), ("title_family_id", "S0"),
    ("fit_band", "S1"), ("source", "S1"), ("posting_age_days", "S1"), ("resume_variant_id", "S1"),
    ("cover_letter", "S1"), ("response", "S1"), ("time_to_response_h", "S1"), ("stage_reached", "S1")),
    note="Cross-user aggregates (if ever) need k-anonymity >= 20 and an ADR.")
table("recommendations", "Insights", "user", "T-507", "1 year", U(
    ("rule_key", "S1"), ("payload", "S1"), ("stats_payload", "S1"), ("narrative", "S1", "F"),
    ("status", "S1")))

# ---------------------------------------------------------------- Interviews, coach, agents
table("interview_items", "Coach/agents", "user", "T-506", KEEP, U(
    ("application_id", "S1"), ("email_event_id", "S1"),
    ("scheduling_url", "S2", "U", "extracted link; opened by the user, never fetched by us"),
    ("deadline_at", "S1", "", "reply-by time from the email"), ("status", "S1"),
    ("scheduled_at", "S1"), ("thank_you_sent_at", "S1"), ("provider", "S0"), ("sender_verified", "S1")))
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

# ---------------------------------------------------------------- Platform
table("files", "Platform", "user", "T-109", "with the owning record", U(
    ("purpose", "S1", "", "resume | writing_sample | audio | artifact | trace | export"),
    ("object_key", "S2", "P", "users/<user_id>/...; class follows purpose (trace and export are S3)"),
    ("original_filename", "S2", "U", "never used in paths; sanitised in Content-Disposition"),
    ("mime_sniffed", "S1"), ("size_bytes", "S1"), ("sha256", "S1"),
    ("scan_status", "S1", "", "pending | clean | quarantined"), ("scan_engine_version", "S1"),
    ("scan_requested_at", "S1"), ("scan_version_id", "S1", "F", "S3 VersionId pinned at complete; opaque, never exposed, no analytics grant"),
    ("scan_attempts", "S1"),
    ("dek_encrypted", "S1", "", "true for S3 purposes")))
table("export_jobs", "Platform", "user", "T-210", "archive 7 days, row 1 year", U(
    ("status", "S1"), ("file_id", "S3", "P", "contains decrypted self-ID answers; signed URL 10 min"),
    ("expires_at", "S1")))
table("deletion_requests", "Platform", "system", "T-210", "3 years (proof of deletion)", G(
    ("user_id", "S1", "", "dangling after deletion; no other PII kept"), ("requested_at", "S0"),
    ("scheduled_for", "S0"), ("completed_at", "S0"), ("status", "S0"), ("proof", "S1")))
table("audit_events", "Platform", "user", "T-105", "3 years; user-subject rows deleted with the user except deletion proof", U(
    ("actor", "S1"), ("action", "S1"), ("target_type", "S1"), ("target_id", "S1"), ("reason", "S1", "F"),
    ("trace_id", "S1"), ("ip_hash", "S2", "H"),
    ("session_id", "S1", "", "provider session id of the acting web request (CO-22); NULL for system actors")),
    note="Append-only; users can read their own rows (T-512 transparency); no S2/S3 values in reason.")
table("llm_calls", "Platform", "user", "T-106", "18 months", U(
    ("route", "S1"), ("model", "S1"), ("effort", "S1"), ("input_tokens", "S1"), ("output_tokens", "S1"),
    ("cost_usd_micros", "S1"), ("prompt_version", "S1"), ("cache_hit", "S1"), ("outcome", "S1"),
    ("trace_id", "S1"), ("transport", "S1", "", "live | replay | record | scripted; scripted only in the system test, always cost 0")),
    note="No prompt or completion text in prod. user_id NULL for shared job-enrichment calls.")
table("job_runs", "Platform", "system", "T-703", "kept (one row per scheduled job)", [
    ("name", "S0", "", "scheduled job name (SCHEDULED_JOBS)"), ("due_at", "S0"), ("locked_by", "S0", "", "worker task id"),
    ("locked_until", "S0"), ("lease_id", "S0", "", "fencing token of the current claim"),
    ("last_started_at", "S0"), ("last_ok_at", "S0"),
    ("last_error_code", "S0", "", "error code token of the last failed run; never a message"),
    ("created_at", "S0"), ("updated_at", "S0")],
    rls=True, note="Scheduler leases (T-703): written only under system scope job_scheduler; no user data.")
table("worker_slots", "Platform", "system", "T-702", "kept (a handful of rows per worker role)", [
    ("role", "S0", "", "worker role token (general, privacy)"), ("slot", "S0"),
    ("holder", "S0", "", "worker task id holding the lease"), ("lease_id", "S0", "", "fencing token of the current lease"),
    ("lease_until", "S0"), ("last_seen_at", "S0"), ("swept_at", "S0", "", "when a sweep last recovered this slot's workflows"),
    ("created_at", "S0"), ("updated_at", "S0")],
    rls=False, note="Executor slots (T-702): no RLS and no privilege for the worker role; only the app_worker_slot_* SECURITY DEFINER functions under system scope worker_slots touch it. No user data.")
table("llm_spend_days", "Platform", "system", "T-712", "35 days (pruned by llm_budget_reserve)", G(
    ("user_id", "S1", "", "set for a user's daily total; NULL for a route's total"),
    ("route", "S0", "", "set for a route's daily total; NULL for a user's total"), ("day", "S0"),
    ("spent_micros", "S1")),
    note="Settled model spend per user per UTC day and per route per UTC day (T-712). Written only through the llm_budget_* definer functions.")
table("llm_reservations", "Platform", "system", "T-712", "2 days (pruned by llm_budget_reserve)", G(
    ("user_id", "S1", "", "NULL for shared job-enrichment calls"), ("route", "S0"), ("day", "S0"),
    ("worst_micros", "S1"), ("actual_micros", "S1"), ("state", "S0", "", "open | settled | released"),
    ("expires_at", "S0", "", "an open reservation stops counting after 15 minutes; a batch hold after up to 26 hours"),
    ("batch", "S0", "", "true for a batch hold (T-713 part 3): shared, at most 2 open per route")),
    note="Worst-case spend held for one in-flight model call (T-712). Written only through the llm_budget_* definer functions.")
table("llm_batches", "Platform", "system", "T-713", "30 days", G(
    ("route", "S0"), ("provider_batch_id", "S0", "", "the provider's batch id; no request body is kept"),
    ("reservation_id", "S0", "", "the budget hold the batch spends"),
    ("group_id", "S0", "", "batches submitted together for one set of jobs, one per route"), ("item_count", "S0"),
    ("state", "S0", "", "submitted | collected | expired"), ("collected_at", "S0")),
    note="One row per submitted Message Batch of an all-S0 route (T-713 part 3). System scope enrich_batch only; no app grant.")
table("llm_response_cache", "Platform", "system", "T-712", "30 days", G(
    ("cache_key", "S0", "", "shared:<24 hex>; user-scoped answers are never stored here"), ("route", "S0"),
    ("value", "S1", "", "gateway output for shared job-enrichment calls; built from public postings, never S2/S3"),
    ("expires_at", "S0")),
    note="Response cache shared across processes, for user-less calls only (T-712 AC 2/4).")
table("usage_ledger", "Platform", "user", "T-508", "7 years (billing records)", U(
    ("meter", "S1"), ("quantity", "S1"), ("period", "S1"), ("meter_state", "S1"),
    ("meter_sent_at", "S1"), ("source_id", "S1")))
table("subscriptions", "Platform", "user", "T-508", "7 years (billing records)", U(
    ("stripe_customer_id", "S2"), ("stripe_subscription_id", "S2"), ("plan", "S1"), ("status", "S1"),
    ("current_period_end", "S1", "", "superseded by period_end (T-508); dropped in a contract step"),
    ("price_lookup_key", "S1"), ("stripe_status", "S1"), ("cancel_at_period_end", "S1"),
    ("period_end", "S1"), ("blocked_reason", "S1"), ("synced_at", "S1")),
    note="Card data never touches our systems (Stripe Checkout/Elements). Written only by the billing worker (T-508).")
table("entitlements", "Platform", "user", "T-508", KEEP, U(
    ("plan_key", "S1"), ("catalog_version", "S1"), ("daily_cap", "S1"), ("weekly_cap", "S1"),
    ("voice_minutes_month", "S1"), ("agent_drafts_week", "S1"), ("stripe_subscription_id", "S2"),
    ("source", "S1"), ("computed_at", "S1")),
    note="The only plan state the API reads; written only by the billing worker from Stripe state (TM-BIL-02).")
table("billing_customers", "Platform", "system", "T-508", KEEP, G(
    ("user_id", "S1"), ("stripe_customer_id", "S2", "", "maps a webhook's customer to its user")))
table("payment_fingerprints", "Platform", "system", "T-508", KEEP, G(
    ("user_id", "S1"), ("stripe_subscription_id", "S2"),
    ("fingerprint_hmac", "S2", "H", "HMAC of Stripe card.fingerprint under K_billing (AB-06)"),
    ("key_version", "S0"), ("active", "S1")))
table("billing_card_exceptions", "Platform", "system", "T-508", KEEP, G(
    ("user_id", "S1"),
    ("fingerprint_hmac", "S2", "H", "HMAC of a card support cleared for this account (AB-06 exception)"),
    ("key_version", "S0"), ("ticket_ref", "S1", "", "support ticket reference"),
    ("granted_by", "S1", "", "staff user id")))
table("stripe_webhook_events", "Platform", "system", "T-508", "90 days", G(
    ("stripe_event_id", "S1", "", "idempotency key"), ("type", "S0"), ("payload_sha256", "S1"),
    ("processed_at", "S0"), ("stripe_created", "S0"), ("customer_id", "S2"), ("attempts", "S0")))
table("feature_flags", "Platform", "global", "T-111", "kept", G(
    ("key", "S0"), ("description", "S0"), ("default_value", "S0"), ("rollout", "S0")))
table("feature_flag_overrides", "Platform", "user", "T-111", KEEP, U(
    ("flag_key", "S0"), ("value", "S1"), ("set_by", "S1")))
table("outbox", "Platform", "system", "T-107", "7 days after delivery", G(
    ("user_id", "S1"), ("topic", "S0"), ("payload", "S1", "", "ids and enums only; never S2/S3 values (Zod-enforced)"),
    ("idempotency_key", "S1"), ("status", "S0"), ("attempts", "S0"), ("available_at", "S0"),
    ("last_error_code", "S0", "", "error code token of the last failed delivery (T-711); never a message"),
    ("lease_id", "S0", "", "fencing token of the current claim (T-711); NULL when unclaimed"),
    ("trace_id", "S0", "", "W3C trace id of the work that queued the row (T-805); generated from payload.trace; random, about no one")),
    rls=True, note="RLS on user_id for inserts from request transactions; drained by a system role with audited scope (T-102).")
table("dbos_workflow_state", "Platform", "system", "T-107", "30 days after completion", G(
    ("workflow_uuid", "S1"), ("inputs", "S1", "", "ids only; never S2/S3 values"), ("outputs", "S1"),
    ("status", "S0")),
    rls=False, note="Represents the DBOS system schema (D-06). Workflow arguments carry ids only, so the engine's own tables never hold S2/S3 data.")
table("notifications", "Platform", "user", "T-509", "90 days", U(
    ("channel", "S1"), ("kind", "S1"), ("payload", "S1", "", "no S2/S3 in push or email bodies"),
    ("dedupe_key", "S1"), ("sent_at", "S1"),
    ("push_sent_to", "S1", "", "push subscription ids that already accepted this notification, so a retry skips them (T-934)")))
table("push_subscriptions", "Platform", "user", "T-509", "until revoked or expired", U(
    ("endpoint", "S2"), ("p256dh", "S2"), ("enc_auth_secret", "S2", "K"),
    ("provider", "S0", "", "webpush | apns | fcm (T-934)"),
    ("pairing_id", "S1", "", "the phone pairing a native token belongs to (T-934); no FK, the column is not unique"),
    ("enc_device_token", "S2", "K", "APNs or FCM token sealed under the notify key (T-934)"),
    ("device_token_hash", "S2", "H", "keyed hash of the device token: dedupe and the cross-account claim (T-934)"),
    ("apns_env", "S0", "", "sandbox | production; apns rows only (T-934)")))
table("email_fingerprints", "Platform", "user", "T-510", "with the user; a contact row with its profile", U(
    ("kind", "S1", "", "account | contact"),
    ("source_id", "S1", "", "profile id for a contact row; null for the account email"),
    ("canon_hmac", "S2", "H", "HMAC-SHA-256 under K_email_fp of the canonical email; the address is never stored"),
    ("key_version", "S0", "", "K_email_fp version; rows are compared only within one version")),
    analytics=False, note="CO-24 (AB-06): cross-user reuse is asked only through app_email_fingerprint_elsewhere().")
table("account_flags", "Platform", "system", "T-510", "with the user", U(
    ("kind", "S1", "", "shared_mailbox"),
    ("cleared_at", "S1", "", "set when support clears the flag"),
    ("cleared_by", "S1", "", "support staff id"),
    ("cleared_ref", "S1", "", "support ticket reference")),
    analytics=False, note="CO-27 (AB-06): reachable only through definer functions behind the app.account_flags gate; a user never reads their own flag. owner=system keeps it out of the user's data export on purpose: an export would reveal that another account shares the mailbox.")
table("notification_unsubscribe_tokens", "Platform", "system", "T-717", "with the user (deleted with the account)", [
    ("id", "S0", "", "uuid v7"), ("user_id", "S1", "", "FK; reached only through the notify_* definer functions"),
    ("token_hash", "S2", "H", "HMAC-SHA-256 under K_notify of the derived token; the token is never stored"),
    ("generation", "S0", "", "bumped to invalidate the old link (email change)"), ("key_version", "S0"),
    ("created_at", "S0"), ("updated_at", "S0")], rls=True)
table("email_suppressions", "Platform", "system", "T-717", "kept indefinitely (delivery proof)", G(
    ("address_hash", "S2", "H", "HMAC of the normalised address; the address is never stored or logged"),
    ("reason", "S0", "", "hard_bounce | complaint | soft_bounce_repeat | staff"),
    ("source_message_id_hash", "S1", "H", "HMAC of the SES message id, for support lookups"),
    ("key_version", "S0")), rls=True)
table("email_soft_bounces", "Platform", "system", "T-717", "7 days (pruned on write)", G(
    ("address_hash", "S2", "H", "HMAC of the normalised address"),
    ("message_hash", "S1", "H", "HMAC of the SES message id: one count per message, so a redelivery cannot double-count"),
    ("key_version", "S0")), rls=True)
table("staff_users", "Platform", "system", "T-512", "employment + 1 year", G(
    ("auth_subject", "S2"), ("email", "S2"), ("role", "S0"), ("disabled_at", "S0"),
    ("session_epoch", "S0", "", "raised to end every session of the member"),
    ("terms_confirmer", "S0", "", "T-953: may confirm what a site's terms allow; only an admin sets it")))
table("staff_security_keys", "Platform", "system", "T-512", "employment + 1 year", G(
    ("staff_user_id", "S0"), ("credential_id", "S2"), ("public_key", "S2"), ("aaguid", "S0"),
    ("sign_count", "S0"), ("transports", "S0"), ("revoked_at", "S0")))
table("staff_enrolments", "Platform", "system", "T-512", "30 days after expiry", G(
    ("staff_user_id", "S0"), ("code_hash", "S2", "", "SHA-256 of a 128-bit random one-time code"), ("issued_by", "S0"), ("expires_at", "S0"),
    ("consumed_at", "S0")))
table("staff_audit_events", "Platform", "system", "T-512", "3 years", G(
    ("staff_user_id", "S0"), ("action", "S0"), ("detail", "S1", "", "closed-list reasons and hashed identifiers only"),
    ("trace_id", "S0")))
table("submission_terms_confirmations", "Platform", "system", "T-953", "kept (proof of what allowed a send)", G(
    ("system", "S0", "", "hiring system, closed list"), ("employer", "S0", "", "board token or null"),
    ("entry_hash", "S0", "", "sha256 of the register entry that was confirmed"), ("register_version", "S0"),
    ("capacity", "S0", "", "owner | counsel"), ("confirmed_by", "S0", "", "staff id taken from the staff session, never from a request body"),
    ("evidence", "S1", "", "a sentence or a counsel memo reference, at most 500 characters; no personal data"),
    ("withdrawn_at", "S0"), ("withdrawn_by", "S0")),
    note="T-953 D4. Written only by staff_terms_confirm for a staff member who holds terms_confirmer; no migration, seed or fixture inserts a row. Read by the API and workers only through terms_active_confirmations().")
table("terms_page_snapshots", "Platform", "system", "T-953", "newest 12 per page", G(
    ("url", "S0", "", "a register terms URL"), ("http_status", "S0"), ("text_hash", "S0", "", "sha256 of the normalised page text"),
    ("normalised_text", "S0", "", "public terms text, capped at 256 KB"), ("fetched_at", "S0")),
    note="T-953 D5. The weekly watcher's fetches of public terms pages. No personal data.")
table("terms_review_tasks", "Platform", "system", "T-953", "kept", G(
    ("url", "S0"), ("kind", "S0", "", "changed | unreachable | reread_due"), ("entries", "S0", "", "register entries the page belongs to"),
    ("old_hash", "S0"), ("new_hash", "S0"), ("opened_at", "S0"), ("closed_at", "S0"), ("closed_by", "S0", "", "staff id"),
    ("note", "S1", "", "why the task was closed, at most 500 characters")),
    note="T-953 D5. A reason for a person to re-read a terms page. Only staff close one; the watcher never changes an entry or a confirmation.")
table("user_audit_salts", "Platform", "system", "T-112", "deleted with the user (cascade)", G(
    ("user_id", "S1", "", "FK users, ON DELETE CASCADE; no end-user policy: only the export definer functions read this table"),
    ("salt", "S2", "N", "random 32 bytes; keys the audit-export pseudonym; no role but the export definer functions can read it")),
    note="Pseudonym salt for the audit export (CO-20). RLS opens only for the migrator role inside app_audit_export_*; erased with the account so the locked copy cannot be linked back.")
table("audit_export_cursor", "Platform", "system", "T-112", "kept", G(
    ("stream", "S0", "", "audit | staff"), ("seq", "S0", "", "fence: advance succeeds only from the expected value"),
    ("after_created_at", "S0"), ("after_id", "S0"), ("last_sha256", "S0", "", "hash of the last exported object (the prev_sha256 chain)")),
    note="Position of the audit export per stream (CO-20). No user data; the worker moves it only through app_audit_export_advance.")
table("audit_export_days", "Platform", "system", "T-112", "kept", G(
    ("stream", "S0"), ("day", "S0", "", "UTC day"), ("row_count", "S0", "", "rows exported for the day")),
    note="Exported row counts per day for the daily reconciliation (CO-20).")
table("support_access_grants", "Platform", "user", "T-512", "3 years", U(
    ("staff_user_id", "S1"), ("scope", "S1", "", "never includes S3 tables"), ("scopes", "S1"),
    ("ticket_ref", "S1"), ("reason", "S1", "F"), ("expires_at", "S1"), ("revoked_at", "S1")))

# ---------------------------------------------------------------- Employer (T-965, ADR-0035)
# Employer-side tables. No user_id and no key to any candidate table (T-965 D3); the employer role
# (autopilot_employer) holds the only grants, scoped by organisation (packages/db table-owners.ts).
EMPLOYER_KEEP = "until the organisation or the employer user is removed"
table("employer_users", "Employer", "system", "T-965", EMPLOYER_KEEP, [
    ("id", "S1", "", "uuid v7; no relation to users.id (a person who is also a candidate has two unrelated rows)"),
    ("provider_sub", "S2", "N", "subject of the separate employer WorkOS AuthKit client (D3)"),
    ("email", "S2", "N", "verified at the provider, case-folded; invitations match on it"),
    ("display_name", "S2", "N"),
    ("status", "S1", "", "active | disabled"),
    ("created_at", "S1"), ("updated_at", "S1")],
    rls=True, note="One row per employer person. RLS: own row, and the members of the current organisation.")
table("employer_orgs", "Employer", "system", "T-965", EMPLOYER_KEEP, [
    ("id", "S1"), ("name", "S1", "", "organisation name the employer typed"),
    ("verification_status", "S1", "", "unverified | pending | verified | rejected; shared reads need verified (D12, T-966)"),
    ("created_by", "S1"), ("created_at", "S1"), ("updated_at", "S1")],
    rls=True, note="RLS: the current organisation only, through app_current_employer_org().")
table("employer_memberships", "Employer", "system", "T-965", EMPLOYER_KEEP, [
    ("org_id", "S1"), ("employer_user_id", "S1"), ("role", "S1", "", "owner | recruiter | viewer; the last owner cannot be removed"),
    ("created_at", "S1"), ("updated_at", "S1")],
    rls=True, note="RLS: the current organisation. app_current_employer_org() requires a live row here.")
table("employer_invitations", "Employer", "system", "T-965", "7 days pending, then kept with the organisation", [
    ("id", "S1"), ("org_id", "S1"), ("email", "S2", "N", "invited address, case-folded"),
    ("role", "S1"), ("token_hash", "S2", "", "SHA-256 of a 32-byte random token shown once; never readable by the employer role"),
    ("expires_at", "S1"), ("accepted_at", "S1"), ("accepted_by", "S1"), ("revoked_at", "S1"), ("invited_by", "S1"),
    ("created_at", "S1"), ("updated_at", "S1")],
    rls=True, note="One pending invitation per organisation and email; accepted only through employer_accept_invitation.")
table("employer_audit_events", "Employer", "system", "T-965", "3 years", [
    ("id", "S1"), ("org_id", "S1"), ("employer_user_id", "S1"), ("action", "S1", "", "closed dotted names, e.g. shared.read"),
    ("subject_kind", "S1"), ("subject_id", "S1", "", "id of the subject; never a candidate account id"),
    ("trace_id", "S0"), ("created_at", "S1")],
    rls=True, note="Append-only. Written only by the employer definer functions; read by the organisation's members.")
table("shared_test_copies", "Employer", "system", "T-965", "none (no rows outside tests)", [
    ("id", "S0"), ("org_id", "S1"), ("share_state", "S1", "", "shared | revoked"),
    ("payload", "S1", "F", "stand-in for a candidate-shared copy"), ("created_at", "S0"), ("updated_at", "S0")],
    rls=True, note="Stand-in shared table (D9). No role holds a grant; read only through employer_read_shared. T-969 replaces it.")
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
table("job_roles", "Discovery", "global", "T-961", "kept; a merged role stays and points at its survivor", G(
    ("open", "S0", "", "open while a copy in the top tier is open"), ("primary_job_id", "S0", "", "the copy search shows"),
    ("merged_into", "S0", "", "the surviving role; never a chain"), ("split_from", "S0", "", "the role a copy left")),
    note="One row per copy group: a stable id that survives merges and a change of root (T-961).")
table("job_role_events", "Discovery", "global", "T-961", "kept as long as the role", [
    ("id", "S0", "", "uuid v7"), ("role_id", "S0"),
    ("kind", "S0", "", "created | merged | split | primary_changed | closed | reopened"),
    ("other_role_id", "S0"), ("other_job_id", "S0"), ("reason", "S0", "", "a closed code, never posting text"),
    ("trace_id", "S1"), ("occurred_at", "S0")],
    note="History of merges, splits and primary changes (T-961). Append-only.")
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



# ---------------------------------------------------------------- Employer verification (T-966, #744)
table("employer_domain_claims", "Employer", "system", "T-966", "until the organisation is removed", [
    ("id", "S1"), ("org_id", "S1"),
    ("domain", "S1", "", "registrable domain, lower case, A-labels; a company's own domain, not personal data"),
    ("method", "S1", "", "dns | file"),
    ("token_hash", "S2", "", "SHA-256 of a 32-byte random claim token shown once; never readable by the employer role"),
    ("status", "S1", "", "pending | review | verified | rejected | disputed | lapsed | expired"),
    ("flags", "S1", "", "free_mail, look_alike, new_domain, no_business_record, already_claimed"),
    ("evidence", "S1", "", "booleans and outcome codes only; no e-mail address and no DNS response"),
    ("fail_count", "S1"), ("last_checked_at", "S1"), ("verified_at", "S1"), ("expires_at", "S1"),
    ("created_at", "S1"), ("updated_at", "S1")],
    rls=True, note="One organisation's claim on one domain. A partial unique index allows one verified claim per domain. Written by the verifier role (D7).")
table("employer_verification_disputes", "Employer", "system", "T-966", "until the organisation is removed", [
    ("id", "S1"), ("domain", "S1"), ("holder_org_id", "S1"), ("claimant_org_id", "S1"),
    ("status", "S1", "", "open | resolved"),
    ("resolved_by", "S1", "", "a staff user id; no foreign key, staff is the system side"),
    ("reason", "S1", "", "a code from a closed list"),
    ("resolved_at", "S1"), ("created_at", "S1"), ("updated_at", "S1")],
    rls=True, note="Staff-only. The employer role holds no privilege on it; opened when a second organisation claims a verified domain.")
