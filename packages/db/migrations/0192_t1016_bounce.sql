-- T-1016 section 8: one bounce for a closed address. The gate turns the mail away and stores nothing; when the
-- mail is plainly a person's or a hiring system's own, it asks for one bounce. The design put the ask on a
-- queue; a row written through a function of the database the gate already uses does the same without a new
-- network path (an SQS endpoint in the VPC), and it keeps the limits in the same place: one a day for each
-- sender, 500 a day for all. The row holds SES's id, our closed address and a keyed hash of the sender, and no
-- sender address. The closed address holds the person's name, so it is cleared when the ask ends and when
-- the 12 hours pass. SES takes SendBounce for 24 hours after the message came; a row is due for 12. Only the two
-- functions read or write it. Expand only.
CREATE TABLE "mail_bounce_asks" (
	"id" uuid PRIMARY KEY DEFAULT uuid_generate_v7() NOT NULL,
	"ses_id" text NOT NULL,
	"to_address" text,
	"sender_hash" text NOT NULL,
	"claimed_at" timestamp with time zone,
	"done_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "mail_bounce_asks_ses_key" UNIQUE ("ses_id"),
	CONSTRAINT "mail_bounce_asks_hash_ck" CHECK ("sender_hash" ~ '^[0-9a-f]{64}$'),
	CONSTRAINT "mail_bounce_asks_size_ck" CHECK (char_length("ses_id") <= 200 AND char_length("to_address") <= 320)
);
--> statement-breakpoint
CREATE INDEX "mail_bounce_asks_day_idx" ON "mail_bounce_asks" USING btree ("created_at");
--> statement-breakpoint
ALTER TABLE "mail_bounce_asks" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "mail_bounce_asks" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE, DELETE ON "mail_bounce_asks" TO autopilot_migrator;
--> statement-breakpoint
CREATE POLICY "mail_bounce_asks_mail_gate" ON "mail_bounce_asks" FOR ALL TO autopilot_migrator
  USING (current_setting('app.mail_gate', true) = 'on') WITH CHECK (current_setting('app.mail_gate', true) = 'on');
--> statement-breakpoint
CREATE POLICY "mail_bounce_asks_retention_select" ON "mail_bounce_asks" FOR SELECT TO autopilot_worker USING (app_current_system_scope() = 'retention_purge' AND ("mail_bounce_asks"."created_at" < now() - interval '2 days'));
--> statement-breakpoint
CREATE POLICY "mail_bounce_asks_retention_delete" ON "mail_bounce_asks" FOR DELETE TO autopilot_worker USING (app_current_system_scope() = 'retention_purge' AND ("mail_bounce_asks"."created_at" < now() - interval '2 days'));
--> statement-breakpoint
GRANT SELECT, DELETE ON "mail_bounce_asks" TO autopilot_worker;
--> statement-breakpoint
COMMENT ON TABLE "mail_bounce_asks" IS 'owner=system item=T-1016';
--> statement-breakpoint
COMMENT ON COLUMN "mail_bounce_asks"."id" IS 'class=S1 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "mail_bounce_asks"."ses_id" IS 'class=S1 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "mail_bounce_asks"."to_address" IS 'class=S2 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "mail_bounce_asks"."sender_hash" IS 'class=S2 flags=H';
--> statement-breakpoint
COMMENT ON COLUMN "mail_bounce_asks"."claimed_at" IS 'class=S1 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "mail_bounce_asks"."done_at" IS 'class=S1 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "mail_bounce_asks"."created_at" IS 'class=S1 flags=';
--> statement-breakpoint
-- The gate: one ask. False for a repeat of the message, a sender that was answered today, or the 500th of the day.
CREATE FUNCTION app_mail_gate_bounce(p_ses_id text, p_to text, p_sender_hash text) RETURNS boolean
  LANGUAGE plpgsql SECURITY DEFINER VOLATILE PARALLEL UNSAFE
  SET search_path = pg_catalog, public
  SET lock_timeout = '250ms'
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
DECLARE made integer;
BEGIN
  IF p_sender_hash IS NULL OR p_sender_hash !~ '^[0-9a-f]{64}$' THEN
    RAISE EXCEPTION 'a hash is 64 hex digits' USING ERRCODE = 'check_violation';
  END IF;
  PERFORM set_config('app.mail_gate', 'on', true);
  -- The gate waits 300 ms at most; lock_timeout (above) keeps a wait for the lock from holding its one connection longer.
  -- One at a time, so that two asks cannot both pass the limits.
  PERFORM pg_advisory_xact_lock(hashtext('mail_bounce_asks'));
  -- The name is cleared after 12 hours here too, so it stays no longer while bounces are off.
  UPDATE "mail_bounce_asks" SET "to_address" = NULL
   WHERE "to_address" IS NOT NULL AND "created_at" < now() - interval '12 hours';
  INSERT INTO "mail_bounce_asks" ("ses_id", "to_address", "sender_hash")
    SELECT p_ses_id, p_to, p_sender_hash
     WHERE (SELECT count(*) FROM "mail_bounce_asks" WHERE "created_at" >= date_trunc('day', now())) < 500
       AND NOT EXISTS (SELECT 1 FROM "mail_bounce_asks"
                        WHERE "sender_hash" = p_sender_hash AND "created_at" >= date_trunc('day', now()))
    ON CONFLICT DO NOTHING;
  GET DIAGNOSTICS made = ROW_COUNT;
  PERFORM set_config('app.mail_gate', '', true);
  RETURN made > 0;
END $$;
--> statement-breakpoint
ALTER FUNCTION app_mail_gate_bounce(text, text, text) OWNER TO autopilot_migrator;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app_mail_gate_bounce(text, text, text) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app_mail_gate_bounce(text, text, text) TO autopilot_mail_gate;
--> statement-breakpoint
-- The forwarder: the next ask that is due (under 12 hours old, not done, not claimed in the last 2 minutes).
-- Also forgets what is over 2 days old.
CREATE FUNCTION app_mail_bounce_next() RETURNS TABLE (id uuid, ses_id text, to_address text)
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
  DELETE FROM "mail_bounce_asks" WHERE "created_at" < now() - interval '2 days';
  UPDATE "mail_bounce_asks" SET "to_address" = NULL
   WHERE "to_address" IS NOT NULL AND "created_at" < now() - interval '12 hours';
  RETURN QUERY
    UPDATE "mail_bounce_asks" a SET "claimed_at" = now()
     WHERE a."id" = (SELECT b."id" FROM "mail_bounce_asks" b
                      WHERE b."done_at" IS NULL AND b."created_at" > now() - interval '12 hours'
                        AND (b."claimed_at" IS NULL OR b."claimed_at" < now() - interval '2 minutes')
                      ORDER BY b."created_at" LIMIT 1 FOR UPDATE SKIP LOCKED)
    RETURNING a."id", a."ses_id", a."to_address";
  PERFORM set_config('app.mail_gate', '', true);
END $$;
--> statement-breakpoint
ALTER FUNCTION app_mail_bounce_next() OWNER TO autopilot_migrator;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app_mail_bounce_next() FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app_mail_bounce_next() TO autopilot_forward;
--> statement-breakpoint
CREATE FUNCTION app_mail_bounce_done(p_id uuid) RETURNS void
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
BEGIN
  PERFORM set_config('app.mail_gate', 'on', true);
  UPDATE "mail_bounce_asks" SET "done_at" = now(), "to_address" = NULL WHERE "id" = p_id AND "done_at" IS NULL;
  PERFORM set_config('app.mail_gate', '', true);
END $$;
--> statement-breakpoint
ALTER FUNCTION app_mail_bounce_done(uuid) OWNER TO autopilot_migrator;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app_mail_bounce_done(uuid) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app_mail_bounce_done(uuid) TO autopilot_forward;
