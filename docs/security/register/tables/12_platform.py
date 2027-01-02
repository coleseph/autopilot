# Platform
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
    ("spent_micros", "S1", "", "a user's people share (drafts someone waits for); a route's or pot's total"),
    ("background_micros", "S1", "", "a user's background share (T-980): match scoring, email reading")),
    note="Settled model spend per user per UTC day and per route per UTC day (T-712). Written only through the llm_budget_* definer functions.")
table("llm_reservations", "Platform", "system", "T-712", "2 days (pruned by llm_budget_reserve)", G(
    ("user_id", "S1", "", "NULL for shared job-enrichment calls"), ("route", "S0"), ("day", "S0"),
    ("worst_micros", "S1"), ("actual_micros", "S1"), ("state", "S0", "", "open | settled | released"),
    ("expires_at", "S0", "", "an open reservation stops counting after 15 minutes; a batch hold after up to 26 hours"),
    ("batch", "S0", "", "true for a batch hold (T-713 part 3): shared, at most 2 open per route"),
    ("share", "S0", "", "people | background (T-980): whose share of the user's day the hold counts against"),
    ("pot", "S0", "", "people | background | NULL (T-980): the pot it counts against; NULL for an older process's hold")),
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
    ("capacity", "S0", "", "owner | counsel"), ("subject", "S0", "", "send | fill: a fill row never counts for sending (T-754)"), ("confirmed_by", "S0", "", "staff id taken from the staff session, never from a request body"),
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
