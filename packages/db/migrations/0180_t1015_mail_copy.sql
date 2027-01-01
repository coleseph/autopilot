-- T-1015 part 2 (docs/design/T-1013.md section 5): the 7-day readable copy of a way 1 reply.
-- Expand only. The text itself is in a bucket of its own under a key of its own; the row holds the
-- wrapped per-message key, the object name and when the copy was made. RLS of inbound_messages
-- (0158) already limits every row to its owner. The sorter (autopilot_mail) may write these three
-- columns and never read the key; the person's own session (autopilot_app) reads them; the
-- hourly clean-up (autopilot_worker) clears them with the object.
ALTER TABLE "inbound_messages" ADD COLUMN "wrapped_key" bytea;--> statement-breakpoint
ALTER TABLE "inbound_messages" ADD COLUMN "copy_object" text;--> statement-breakpoint
ALTER TABLE "inbound_messages" ADD COLUMN "copy_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "inbound_messages" ADD CONSTRAINT "inbound_messages_copy_ck" CHECK (("wrapped_key" is null) = ("copy_object" is null) and ("copy_object" is null) = ("copy_at" is null));--> statement-breakpoint
GRANT UPDATE ("wrapped_key", "copy_object", "copy_at") ON "inbound_messages" TO autopilot_mail;--> statement-breakpoint
GRANT UPDATE ("wrapped_key", "copy_object", "copy_at") ON "inbound_messages" TO autopilot_worker;

--> statement-breakpoint
-- T-1015 part 2f: the hourly clean-up of readable copies. A copy may be read for 7 days; this function names
-- the copies whose 7 days are over, so that the mail service deletes their objects and clears the rows. Only
-- the mail service may ask, and it learns ids and object names, never a key or text.
CREATE FUNCTION app_mail_copies_due(p_before timestamptz, p_limit integer)
  RETURNS TABLE (id uuid, user_id uuid, copy_object text)
  LANGUAGE plpgsql SECURITY DEFINER VOLATILE PARALLEL UNSAFE
  SET search_path = pg_catalog, public
  SET app.auth_lookup = '' SET app.billing_lookup = '' SET app.gmail_lookup = '' SET app.support_user = ''
  SET app.support_scope = '' SET app.support_check = '' SET app.audio_sweep = '' SET app.job_closure = ''
  SET app.llm_budget = '' SET app.enrich_demand = '' SET app.notify_lookup = '' SET app.files_sweep = ''
  SET app.outbox_admin = '' SET app.match_fanout = '' SET app.ops_metrics = '' SET app.email_fingerprint = ''
  SET app.audit_export = '' SET app.account_flags = '' SET app.posting_clear = '' SET app.push_token_claim = ''
  SET app.employer_user_id = '' SET app.employer_org_id = '' SET app.employer_sign_in = '' SET app.send_pilot = ''
  SET app.send_health = '' SET app.crawl_demand = '' SET app.detail_request = '' SET app.invite_redeem = ''
  SET app.job_archive = ''
  SET app.mail_gate = ''
  SET app.employer_claims = ''
  SET app.drafted_recovery = ''
  SET app.route_views = ''
  SET app.employer_listing = ''
AS $$
#variable_conflict use_column
BEGIN
  PERFORM set_config('app.mail_gate', 'on', true);
  RETURN QUERY
    SELECT i."id", i."user_id", i."copy_object"
      FROM "inbound_messages" i
     WHERE i."copy_object" IS NOT NULL AND i."copy_at" <= p_before
     ORDER BY i."copy_at" LIMIT least(greatest(p_limit, 1), 1000);
  PERFORM set_config('app.mail_gate', '', true);
END $$;
--> statement-breakpoint
ALTER FUNCTION app_mail_copies_due(timestamptz, integer) OWNER TO autopilot_migrator;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app_mail_copies_due(timestamptz, integer) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app_mail_copies_due(timestamptz, integer) TO autopilot_mail;
--> statement-breakpoint
GRANT SELECT ("id", "copy_object", "copy_at") ON "inbound_messages" TO autopilot_migrator;
--> statement-breakpoint
COMMENT ON COLUMN "inbound_messages"."wrapped_key" IS 'class=S2 flags=K';
--> statement-breakpoint
COMMENT ON COLUMN "inbound_messages"."copy_object" IS 'class=S1 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "inbound_messages"."copy_at" IS 'class=S1 flags=';
