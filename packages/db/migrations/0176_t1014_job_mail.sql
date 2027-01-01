-- T-1014 part 3 (docs/design/T-1013.md sections 3.3 and 5): what the sorter writes, and its role.
-- Expand only: two columns, one new table, one new role pair, one new function.
--
-- - email_events.source and message_key: mail that came to an address of ours is stored beside the mail
--   read from Gmail. A copy is known by a keyed hash, once per source.
-- - inbound_messages: where the message itself stands. Way 2 (a copy of the person's own mail) ends as
--   'sorted' and nothing of it is left; way 1 (ours is the only one) waits for the forwarder (T-1016) or
--   is held. It names an object by its key and holds no sender, subject or text.
-- - autopilot_mail and its login: the sorter. The person's own rows only, each grant as narrow as the
--   Gmail fleet's or narrower. No Gmail connection, no schedule, no queue of others.
-- - app_mail_recipient: whose address a hash belongs to. Only the sorter may ask.
-- - autopilot_gmail reads the person's plan limits: since T-980 the gateway asks for them before every
--   model call, and without this grant it refused every call of the Gmail fleet.
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'autopilot_mail') THEN
    CREATE ROLE autopilot_mail NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'autopilot_mail_login') THEN
    CREATE ROLE autopilot_mail_login LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS INHERIT IN ROLE autopilot_mail;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'rds_iam') THEN
    GRANT rds_iam TO autopilot_mail_login;
  END IF;
END $$;
--> statement-breakpoint
ALTER ROLE autopilot_mail_login SET statement_timeout = '30s';
--> statement-breakpoint
ALTER ROLE autopilot_mail_login SET idle_in_transaction_session_timeout = '60s';
--> statement-breakpoint
GRANT USAGE ON SCHEMA public TO autopilot_mail;
--> statement-breakpoint
CREATE TABLE "inbound_messages" (
	"id" uuid PRIMARY KEY DEFAULT uuid_generate_v7() NOT NULL,
	"user_id" uuid NOT NULL,
	"email_event_id" uuid NOT NULL,
	"mail_address_id" uuid NOT NULL,
	"state" text NOT NULL,
	"held_reason" text,
	"object_key" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "inbound_messages_state_ck" CHECK ("inbound_messages"."state" in ('sorted', 'waiting', 'held')),
	CONSTRAINT "inbound_messages_held_ck" CHECK (("inbound_messages"."state" = 'held') = ("inbound_messages"."held_reason" is not null) and "inbound_messages"."held_reason" in ('spam', 'virus', 'old_address')),
	CONSTRAINT "inbound_messages_object_ck" CHECK (("inbound_messages"."state" = 'sorted') = ("inbound_messages"."object_key" is null))
);
--> statement-breakpoint
ALTER TABLE "email_events" ADD COLUMN "source" text DEFAULT 'gmail' NOT NULL;
--> statement-breakpoint
ALTER TABLE "email_events" ADD COLUMN "message_key" "bytea";
--> statement-breakpoint
ALTER TABLE "inbound_messages" ADD CONSTRAINT "inbound_messages_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "inbound_messages" ADD CONSTRAINT "inbound_messages_email_event_id_email_events_id_fk" FOREIGN KEY ("email_event_id") REFERENCES "public"."email_events"("id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "inbound_messages" ADD CONSTRAINT "inbound_messages_mail_address_id_mail_addresses_id_fk" FOREIGN KEY ("mail_address_id") REFERENCES "public"."mail_addresses"("id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
CREATE UNIQUE INDEX "inbound_messages_event_key" ON "inbound_messages" USING btree ("email_event_id");
--> statement-breakpoint
CREATE INDEX "inbound_messages_user_idx" ON "inbound_messages" USING btree ("user_id","created_at");
--> statement-breakpoint
CREATE INDEX "inbound_messages_address_idx" ON "inbound_messages" USING btree ("mail_address_id");
--> statement-breakpoint
CREATE UNIQUE INDEX "email_events_source_key" ON "email_events" USING btree ("user_id","source","message_key") WHERE message_key IS NOT NULL;
--> statement-breakpoint
ALTER TABLE "email_events" ADD CONSTRAINT "email_events_source_ck" CHECK ("email_events"."source" in ('gmail', 'address', 'forwarded'));
--> statement-breakpoint
ALTER TABLE "email_events" ADD CONSTRAINT "email_events_message_key_ck" CHECK (("email_events"."source" = 'gmail') = ("email_events"."message_key" is null) and octet_length("email_events"."message_key") = 32);
--> statement-breakpoint
CREATE TRIGGER "inbound_messages_set_updated_at" BEFORE UPDATE ON "inbound_messages" FOR EACH ROW EXECUTE FUNCTION app_set_updated_at();
--> statement-breakpoint
ALTER TABLE "inbound_messages" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "inbound_messages" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY "inbound_messages_user_isolation" ON "inbound_messages" FOR ALL TO autopilot_app, autopilot_worker, autopilot_mail USING ("user_id" = app_current_user_id()) WITH CHECK ("user_id" = app_current_user_id());
--> statement-breakpoint
GRANT SELECT ON "inbound_messages" TO autopilot_app;
--> statement-breakpoint
GRANT SELECT, DELETE ON "inbound_messages" TO autopilot_worker;
--> statement-breakpoint
GRANT SELECT, INSERT ON "inbound_messages" TO autopilot_mail;
--> statement-breakpoint
GRANT SELECT ("source") ON "email_events" TO autopilot_analytics;
--> statement-breakpoint
CREATE POLICY "inbound_messages_retention_select" ON "inbound_messages" FOR SELECT TO autopilot_worker USING (app_current_system_scope() = 'retention_purge' AND ("inbound_messages"."created_at" < now() - interval '18 months'));
--> statement-breakpoint
CREATE POLICY "inbound_messages_retention_delete" ON "inbound_messages" FOR DELETE TO autopilot_worker USING (app_current_system_scope() = 'retention_purge' AND ("inbound_messages"."created_at" < now() - interval '18 months'));
--> statement-breakpoint
-- The sorter's rights, table by table.
GRANT SELECT ("id", "user_id", "source", "message_key", "linked_application_id"), INSERT ON "email_events" TO autopilot_mail;
--> statement-breakpoint
GRANT UPDATE ("linked_application_id") ON "email_events" TO autopilot_mail;
--> statement-breakpoint
GRANT INSERT ON "undo_log" TO autopilot_mail;
--> statement-breakpoint
GRANT SELECT, INSERT ON "interview_items" TO autopilot_mail;
--> statement-breakpoint
GRANT UPDATE ("scheduled_at", "status", "cancelled_at") ON "interview_items" TO autopilot_mail;
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE ON "interview_invitations" TO autopilot_mail;
--> statement-breakpoint
GRANT INSERT ON "audit_events" TO autopilot_mail;
--> statement-breakpoint
GRANT SELECT, INSERT ON "llm_calls" TO autopilot_mail;
--> statement-breakpoint
GRANT SELECT ("id", "company_id") ON "jobs" TO autopilot_mail;
--> statement-breakpoint
GRANT SELECT ("id", "name", "normalized_name", "domain") ON "companies" TO autopilot_mail;
--> statement-breakpoint
GRANT SELECT ON "applications" TO autopilot_mail;
--> statement-breakpoint
GRANT UPDATE ("state") ON "applications" TO autopilot_mail;
--> statement-breakpoint
GRANT SELECT, INSERT ON "application_events" TO autopilot_mail;
--> statement-breakpoint
GRANT SELECT, INSERT ON "outbox" TO autopilot_mail;
--> statement-breakpoint
GRANT SELECT ("user_id", "timezone") ON "user_settings" TO autopilot_mail;
--> statement-breakpoint
GRANT SELECT ("id", "ai_consent", "ai_consent_version", "ai_consent_at") ON "users" TO autopilot_mail;
--> statement-breakpoint
GRANT SELECT ON "entitlements" TO autopilot_mail, autopilot_gmail;
--> statement-breakpoint
CREATE POLICY "email_events_user_isolation_mail" ON "email_events" FOR ALL TO autopilot_mail USING ("user_id" = app_current_user_id()) WITH CHECK ("user_id" = app_current_user_id());
--> statement-breakpoint
CREATE POLICY "undo_log_user_isolation_mail" ON "undo_log" FOR ALL TO autopilot_mail USING ("user_id" = app_current_user_id()) WITH CHECK ("user_id" = app_current_user_id());
--> statement-breakpoint
CREATE POLICY "interview_items_user_isolation_mail" ON "interview_items" FOR ALL TO autopilot_mail USING ("user_id" = app_current_user_id()) WITH CHECK ("user_id" = app_current_user_id());
--> statement-breakpoint
CREATE POLICY "interview_invitations_user_isolation_mail" ON "interview_invitations" FOR ALL TO autopilot_mail USING ("user_id" = app_current_user_id()) WITH CHECK ("user_id" = app_current_user_id());
--> statement-breakpoint
CREATE POLICY "applications_user_isolation_mail" ON "applications" FOR ALL TO autopilot_mail USING ("user_id" = app_current_user_id()) WITH CHECK ("user_id" = app_current_user_id());
--> statement-breakpoint
CREATE POLICY "application_events_user_isolation_mail" ON "application_events" FOR ALL TO autopilot_mail USING ("user_id" = app_current_user_id()) WITH CHECK ("user_id" = app_current_user_id());
--> statement-breakpoint
CREATE POLICY "llm_calls_user_isolation_mail" ON "llm_calls" FOR ALL TO autopilot_mail USING ("user_id" = app_current_user_id()) WITH CHECK ("user_id" = app_current_user_id());
--> statement-breakpoint
CREATE POLICY "outbox_user_select_mail" ON "outbox" FOR SELECT TO autopilot_mail USING ("user_id" = app_current_user_id());
--> statement-breakpoint
CREATE POLICY "outbox_user_insert_mail" ON "outbox" FOR INSERT TO autopilot_mail WITH CHECK ("user_id" = app_current_user_id());
--> statement-breakpoint
CREATE POLICY "audit_events_user_insert_mail" ON "audit_events" FOR INSERT TO autopilot_mail WITH CHECK ("user_id" = app_current_user_id());
--> statement-breakpoint
CREATE POLICY "audit_events_system_insert_mail" ON "audit_events" FOR INSERT TO autopilot_mail WITH CHECK ("user_id" IS NULL AND app_current_system_scope() = 'job_mail_lookup');
--> statement-breakpoint
CREATE POLICY "user_settings_timezone_mail" ON "user_settings" FOR SELECT TO autopilot_mail USING ("user_id" = app_current_user_id());
--> statement-breakpoint
CREATE POLICY "users_ai_consent_mail" ON "users" FOR SELECT TO autopilot_mail USING ("id" = app_current_user_id());
--> statement-breakpoint
CREATE POLICY "entitlements_read_mail" ON "entitlements" FOR SELECT TO autopilot_mail, autopilot_gmail USING ("user_id" = app_current_user_id());
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION llm_budget_settle(uuid, bigint), llm_budget_release(uuid) TO autopilot_mail;
--> statement-breakpoint
-- T-980 moved every user's hold to these two, and the role of the Gmail worker never got them.
GRANT EXECUTE ON FUNCTION llm_budget_reserve_v2(text, bigint, bigint, bigint, text, bigint), llm_active_users() TO autopilot_mail, autopilot_gmail;
--> statement-breakpoint
GRANT SELECT ("id", "replaced_at") ON "mail_addresses" TO autopilot_migrator;
--> statement-breakpoint
-- Whose address is it? The sorter hears of a message before it knows a person.
CREATE FUNCTION app_mail_recipient(p_hash text)
  RETURNS TABLE (user_id uuid, address_id uuid, way text, state text, replaced boolean, jobs_hashes text[], mailbox_hash text)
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
  IF p_hash IS NULL OR p_hash !~ '^[0-9a-f]{64}$' THEN
    RAISE EXCEPTION 'a hash is 64 hex digits' USING ERRCODE = 'check_violation';
  END IF;
  PERFORM set_config('app.mail_gate', 'on', true);
  RETURN QUERY
    SELECT a."user_id", a."id", a."way", a."state", a."replaced_at" IS NOT NULL,
           ARRAY(SELECT encode(t."jobs_hash", 'hex') FROM "mail_rule_targets" t
                  WHERE a."way" = 'forwarding' AND t."user_id" = a."user_id" ORDER BY 1),
           encode(a."mailbox_hash", 'hex')
      FROM "mail_addresses" a WHERE a."address_hash" = decode(p_hash, 'hex');
  PERFORM set_config('app.mail_gate', '', true);
END $$;
--> statement-breakpoint
ALTER FUNCTION app_mail_recipient(text) OWNER TO autopilot_migrator;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app_mail_recipient(text) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app_mail_recipient(text) TO autopilot_mail;
--> statement-breakpoint
COMMENT ON TABLE "inbound_messages" IS 'owner=user item=T-1014';
--> statement-breakpoint
COMMENT ON COLUMN "inbound_messages"."id" IS 'class=S1 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "inbound_messages"."user_id" IS 'class=S1 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "inbound_messages"."email_event_id" IS 'class=S1 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "inbound_messages"."mail_address_id" IS 'class=S1 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "inbound_messages"."state" IS 'class=S1 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "inbound_messages"."held_reason" IS 'class=S1 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "inbound_messages"."object_key" IS 'class=S1 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "inbound_messages"."created_at" IS 'class=S1 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "inbound_messages"."updated_at" IS 'class=S1 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "email_events"."source" IS 'class=S1 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "email_events"."message_key" IS 'class=S2 flags=H';
