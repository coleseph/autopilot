# Discovery (public, integrity matters)
table("companies", "Discovery", "global", "T-304", "kept; retired flag", G(
    ("name", "S0"), ("normalized_name", "S0"), ("domain", "S0"), ("size_band", "S0"), ("industry", "S0"),
    ("added_by_user_id", "S1", "", "never exposed to other users or in public APIs")))
table("company_boards", "Discovery", "global", "T-304", "kept; retired flag", G(
    ("company_id", "S0"), ("ats", "S0"), ("slug", "S0"), ("url", "S0"), ("health", "S0"),
    ("last_checked_at", "S0"), ("etag", "S0"), ("failure_count", "S0"), ("retired_at", "S0"),
    ("discovered_via", "S0"),
    ("listing_held_at", "S0", "", "set when a listing would have closed over half the board's jobs"),
    ("listed_at", "S0", "", "the last complete listing; the last-seen time of every open job on it (T-826)"),
    ("refresh_interval_s", "S0", "", "adaptive cadence, 1 h to 24 h (T-714)"), ("due_at", "S0"),
    ("claim_previous_interval_s", "S0", "", "the cadence before the first live employer claim on the board; restored when the last claim ends (T-967)"),
    ("listing_hash", "S0", "", "hash of the last listing (T-714)"), ("last_changed_at", "S0"),
    ("last_modified", "S0", "", "HTTP Last-Modified for If-Modified-Since"),
    ("detail_refreshed_at", "S0"), ("detail_sweep_seq", "S0"),
    ("crawl_lane", "S0", "", "ats_feed, company_site, job_board or source_finding (T-950)"),
    ("host_key", "S0", "", "the host the board is fetched from, for the shared budget (T-950)"),
    ("lease_seq", "S0", "", "numbered lease: a write with an older number is refused (T-950)"),
    ("leased_by", "S0", "", "worker id holding the lease"), ("lease_until", "S0"),
    ("paused_until", "S0", "", "a bot check or robots.txt refusal pauses the board until this time (T-950)"),
    ("paused_reason", "S0", "", "robots_disallowed, bot_check or terms_withdrawn"),
    ("pause_count", "S0", "", "consecutive pauses; doubles the next pause, zero after a clean review"),
    ("confirmed_via", "S0", "", "import, domain_link or staff; null means not confirmed (T-894)"),
    ("confirm_checked_at", "S0", "", "the weekly domain check"),
    ("confirm_blocked_at", "S0", "", "set by a staff withdrawal; import and domain_link may not confirm while set"),
    ("confirm_pending_at", "S0", "", "a staff decision whose jobs the worker has not moved yet"),
    ("confirm_company_id", "S0", "", "the company a staff confirm names, until the worker applies it"),
    ("gone_count", "S0", "", "reads in a row that found the board gone (404 or 410); a clean read clears it (T-829)"),
    ("gone_first_at", "S0", "", "when the first of those reads happened"),
    ("retired_reason", "S0", "", "gone or errors; null for a board retired before T-829"),
    ("retired_by", "S0", "", "health, feed_off or operator; only an operator restore brings an operator retirement back"),
    ("read_ok_at", "S0", "", "when a listing of this board was last read well; never set by a claim or a probe (T-828)"),
    ("fail_reason", "S0", "", "reason of the last failed check, a code from the closed list, never text (T-828)"),
    ("failing_since", "S0", "", "when the current run of failed checks began (T-828)"),
    ("listed_count", "S0", "", "postings the last full listing named; unchanged by an unchanged answer (T-828)"),
    ("elsewhere_count", "S0", "", "of those, postings whose job belongs to another active board"),
    ("listing_complete", "S0", "", "false when the last listing was cut off"),
    ("move_checked_at", "S0", "", "when the search for an employer that moved ran for this retired board (T-829)"),
    ("source_key", "S0", "", "the one key of the source, derived from ats, slug and url by a trigger (T-971)")))
table("board_proposals", "Discovery", "global", "T-829", "kept", [
    ("id", "S0", "", "uuid v7"), ("retired_board_id", "S0"), ("company_id", "S0"),
    ("ats", "S0"), ("slug", "S0"), ("evidence", "S0", "", "same_slug or careers_link"),
    ("detail", "S0", "", "where the careers link was found; no page content"),
    ("status", "S0", "", "open, accepted or dismissed"), ("created_at", "S0"), ("updated_at", "S0")],
    note="A proposal only: nothing registers or crawls the board. Holds no user data.")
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
table("crawl_board_runs", "Discovery", "global", "T-828", "30 days", [
    ("id", "S0", "", "uuid v7; the retention job deletes by id"), ("board_id", "S0"), ("lease_seq", "S0", "", "a lease number is never used twice for a board, so a run is written once"),
    ("ats", "S0"), ("ended_at", "S0"), ("trace_id", "S0"), ("outcome", "S0", "", "ok, failed or paused"),
    ("reason", "S0", "", "a closed-list code, only and always for a failed run"),
    ("listed", "S0", "", "distinct postings the listing named, with those that could not be read"),
    ("elsewhere", "S0"), ("written", "S0"), ("unchanged", "S0"), ("quarantined", "S0"),
    ("details_queued", "S0"), ("marked_missing", "S0"), ("closed", "S0"), ("held", "S0"),
    ("complete", "S0", "", "false when the listing was cut off")],
    note="Append-only (no UPDATE or TRUNCATE; DELETE only by retention). Holds no user data.")
table("crawl_latency_hourly", "Discovery", "global", "T-828", "90 days", [
    ("hour", "S0"), ("ats", "S0"), ("kind", "S0", "", "searchable or closed"),
    ("within_n", "S0", "", "finished within the threshold"), ("over_n", "S0", "", "finished over it")],
    note="Counts only. Holds no user data.")
table("crawl_measures", "Discovery", "global", "T-828", "400 days", [
    ("hour", "S0"), ("ats", "S0"),
    ("boards_active", "S0"),
    ("boards_never_read", "S0"),
    ("boards_fresh", "S0"),
    ("boards_paused", "S0"),
    ("boards_failing", "S0"),
    ("boards_cut_off", "S0"),
    ("listed", "S0"),
    ("elsewhere", "S0"),
    ("stored", "S0"),
    ("covered", "S0"),
    ("leftover", "S0"),
    ("jobs_open", "S0"),
    ("jobs_unconfirmed", "S0"),
    ("quarantined", "S0"),
    ("details_waiting", "S0"),
    ("searchable_within", "S0"),
    ("searchable_over", "S0"),
    ("searchable_waiting", "S0"),
    ("closed_within", "S0"),
    ("closed_over", "S0"),
    ("closed_waiting", "S0"),
    ("listed_now_cohort", "S0", "", "postings listed now by boards that also had a complete listing a day ago"),
    ("listed_then_cohort", "S0", "", "what those same boards listed a day ago (from the ledger)"),
    ("measured_at", "S0")],
    note="Counts only, never ratios: whoever reads it divides. Holds no user data.")
table("job_sources", "Discovery", "global", "T-301", "kept", G(
    ("key", "S0"), ("name", "S0"), ("terms_flags", "S0", "", "attribution, call limits, commercial use"),
    ("licence_note", "S0"), ("enabled", "S0")))
table("jobs", "Discovery", "global", "T-306", "closed jobs kept 2 years for analytics; the text of one nobody uses goes 30 days after it closed (T-827)", G(
    ("source_id", "S0"), ("company_id", "S0"), ("board_id", "S0"), ("external_id", "S0"),
    ("canonical_url", "S0", "U"), ("title", "S0", "U"), ("title_id", "S0"), ("seniority", "S0"),
    ("location", "S0", "U"), ("remote_type", "S0"), ("comp_min", "S0"), ("comp_max", "S0"),
    ("pay_min", "S0", "", "pay range in whole currency units, bigint (T-822); replaces comp_min"),
    ("pay_max", "S0", "", "replaces comp_max"),
    ("comp_currency", "S0"), ("description_text", "S0", "U", "prompt-injection carrier"),
    ("posted_at", "S0"), ("first_seen_at", "S0"), ("last_seen_at", "S0"), ("closed_at", "S0"),
    ("closed_reason", "S0", "", "board_gone when the board was retired; null when its listing closed it (T-829)"),
    ("missing_count", "S0", "", "consecutive complete listings without the job"), ("first_missing_at", "S0"),
    ("content_hash", "S0"), ("version", "S0"), ("terms_flags", "S0"), ("ghost_score", "S0"),
    ("dedupe_fingerprint", "S0"), ("form_schema_id", "S0"),
    ("normalized_title", "S0", "U", "derived from the posting title"), ("title_match_score", "S0"),
    ("seniority_source", "S0"), ("comp_period", "S0"), ("comp_source", "S0"),
    ("employment_type", "S0", "", "full_time, part_time, contract, internship or temporary, as stated or read from the title (T-830)"), ("employment_type_source", "S0", "", "ats when the hiring system states the type, title when its words were read (T-830)"),
    ("early_career_kind", "S0", "", "internship, co_op, graduate_program or entry_level, as the rules read the posting (T-854)"), ("early_career_asked_too_much", "S0", "", "an entry level posting that asks for three years or more (T-854)"),
    ("pay_orig_min", "S0", "", "the pay figure as the posting wrote it, per its period (T-830)"), ("pay_orig_max", "S0", "", "the pay figure as the posting wrote it, per its period (T-830)"),
    ("description_hash", "S0"), ("enrich_status", "S0"), ("enrich_attempts", "S0"),
    ("enriched_hash", "S0"), ("enriched_at", "S0"), ("enrich_claimed_at", "S0"),
    ("embed_claimed_at", "S0", "", "lease while the text is at the embedding provider (T-824)"), ("enrich_level", "S0"), ("enrich_batch_id", "S0"),
    ("duplicate_of", "S0", "", "canonical job this posting repeats (T-307)"), ("repost_count", "S0"),
    ("role_id", "S0", "", "the role (copy group) this posting belongs to (T-961)"),
    ("source_tier", "S0", "", "employer_posted, employer_claimed, company_site or job_board; derived, never typed in (T-961)"),
    ("content_changed_at", "S0", "", "when the posting text or facts last changed; a crawl touch never moves it (T-961)"),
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
      "unreferenced rows deleted after 90 days (T-827)", G(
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
    ("job_id", "S0"), ("model", "S0"), ("vector", "S0"),
    ("half", "S0", "", "the vector at half precision, filled by the database (T-886)"),
    ("content_hash", "S0")))
table("saved_links", "Discovery", "user", "T-408", KEEP, U(
    ("url", "S1", "UF", "saved from any site; resolved without fetching LinkedIn (D-11)"),
    ("title", "S1", "UF"), ("resolved_job_id", "S0"), ("resolution_status", "S1")))
