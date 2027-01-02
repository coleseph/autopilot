-- T-1014 part 4 (docs/design/T-1013.md sections 3.5 and 7): limits, the pause and the clean-up.
-- Expand only: columns, wider checks, one new function, one function restated.
--
-- - inbound_messages.sender_key: a keyed hash of the person, the sender and whether SES vouches for
--   them, for "20 an hour from one sender". forward_after: a hiring system over that waits an hour.
-- - told_at: when the person was told that a message is held. The clock of its deletion starts there.
-- - A row without an event is a message that was never sorted. It is held, so that nobody loses it.
-- - 'deleted' keeps the object key, so that a clean-up which stopped half way deletes it the next hour.
-- - app_mail_gate_drop pauses an address whose rule forwards everything.
-- - app_mail_objects: what the rows say of objects in the bucket. Only the mail service may ask.
ALTER TABLE "inbound_messages" ALTER COLUMN "email_event_id" DROP NOT NULL;
--> statement-breakpoint
ALTER TABLE "inbound_messages" ADD COLUMN "sender_key" "bytea";
--> statement-breakpoint
ALTER TABLE "inbound_messages" ADD COLUMN "forward_after" timestamp with time zone;
--> statement-breakpoint
ALTER TABLE "inbound_messages" ADD COLUMN "told_at" timestamp with time zone;
--> statement-breakpoint
ALTER TABLE "inbound_messages" DROP CONSTRAINT "inbound_messages_state_ck";
--> statement-breakpoint
ALTER TABLE "inbound_messages" DROP CONSTRAINT "inbound_messages_held_ck";
--> statement-breakpoint
ALTER TABLE "inbound_messages" ADD CONSTRAINT "inbound_messages_state_ck" CHECK ("inbound_messages"."state" in ('sorted', 'waiting', 'held', 'deleted'));
--> statement-breakpoint
ALTER TABLE "inbound_messages" ADD CONSTRAINT "inbound_messages_held_ck" CHECK (("inbound_messages"."state" in ('held', 'deleted')) = ("inbound_messages"."held_reason" is not null) and "inbound_messages"."held_reason" in ('spam', 'virus', 'old_address', 'too_many', 'one_sender', 'unhandled'));
--> statement-breakpoint
ALTER TABLE "inbound_messages" ADD CONSTRAINT "inbound_messages_event_ck" CHECK ("inbound_messages"."email_event_id" is not null or "inbound_messages"."held_reason" is not distinct from 'unhandled');
--> statement-breakpoint
ALTER TABLE "inbound_messages" ADD CONSTRAINT "inbound_messages_sender_ck" CHECK (octet_length("inbound_messages"."sender_key") = 32);
--> statement-breakpoint
ALTER TABLE "inbound_messages" ADD CONSTRAINT "inbound_messages_told_ck" CHECK ("inbound_messages"."state" <> 'deleted' or "inbound_messages"."told_at" is not null);
--> statement-breakpoint
CREATE UNIQUE INDEX "inbound_messages_object_key" ON "inbound_messages" USING btree ("object_key","mail_address_id") WHERE object_key IS NOT NULL;
--> statement-breakpoint
-- The late sorting of a held message, and the clean-up. When the person was told is not the sorter's to say.
GRANT UPDATE ("email_event_id", "state", "held_reason", "sender_key", "forward_after") ON "inbound_messages" TO autopilot_mail;
--> statement-breakpoint
GRANT SELECT ("mail_address_id", "user_id", "state", "object_key", "told_at", "created_at") ON "inbound_messages" TO autopilot_migrator;
--> statement-breakpoint
GRANT SELECT ("id"), UPDATE ("state") ON "mail_addresses" TO autopilot_migrator;
--> statement-breakpoint
CREATE POLICY "inbound_messages_mail_gate" ON "inbound_messages" FOR SELECT TO autopilot_migrator
  USING (current_setting('app.mail_gate', true) = 'on');
--> statement-breakpoint
CREATE OR REPLACE FUNCTION app_mail_gate_drop(p_hash text, p_own boolean) RETURNS void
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
  IF p_hash IS NULL OR p_hash !~ '^[0-9a-f]{64}$' THEN
    RAISE EXCEPTION 'a hash is 64 hex digits' USING ERRCODE = 'check_violation';
  END IF;
  PERFORM set_config('app.mail_gate', 'on', true);
  UPDATE "mail_addresses" a
     SET "drops_own" = CASE WHEN a."drop_day" = d.today THEN a."drops_own" ELSE 0 END + (p_own IS TRUE)::integer,
         "drops_other" = CASE WHEN a."drop_day" = d.today THEN a."drops_other" ELSE 0 END + (p_own IS NOT TRUE)::integer,
         "drop_day" = d.today
    FROM (SELECT (now() AT TIME ZONE 'UTC')::date AS today) d
   WHERE a."address_hash" = decode(p_hash, 'hex') AND a."way" = 'forwarding' AND a."state" = 'active';
  -- A rule that forwards everything: over ten in a day, and more than what was rightly addressed. Only
  -- drops that the person's own mailbox provably sent are counted here, so a stranger cannot stop it.
  UPDATE "mail_addresses" a SET "state" = 'paused'
   WHERE a."address_hash" = decode(p_hash, 'hex') AND a."way" = 'forwarding' AND a."state" = 'active'
     AND p_own IS TRUE AND a."drops_own" > 10
     AND a."drops_own" > (SELECT count(*) FROM "inbound_messages" i
                           WHERE i."mail_address_id" = a."id"
                             AND i."created_at" >= (now() AT TIME ZONE 'UTC')::date AT TIME ZONE 'UTC');
  PERFORM set_config('app.mail_gate', '', true);
END $$;
--> statement-breakpoint
CREATE FUNCTION app_mail_objects(p_keys text[])
  RETURNS TABLE (object_key text, user_id uuid, address_id uuid, state text, told_at timestamptz, created_at timestamptz)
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
    SELECT i."object_key", i."user_id", i."mail_address_id", i."state", i."told_at", i."created_at"
      FROM "inbound_messages" i WHERE i."object_key" = ANY (p_keys);
  PERFORM set_config('app.mail_gate', '', true);
END $$;
--> statement-breakpoint
ALTER FUNCTION app_mail_objects(text[]) OWNER TO autopilot_migrator;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app_mail_objects(text[]) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app_mail_objects(text[]) TO autopilot_mail;
--> statement-breakpoint
COMMENT ON COLUMN "inbound_messages"."sender_key" IS 'class=S2 flags=H';
--> statement-breakpoint
COMMENT ON COLUMN "inbound_messages"."forward_after" IS 'class=S1 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "inbound_messages"."told_at" IS 'class=S1 flags=';
