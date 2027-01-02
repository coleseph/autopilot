-- T-1014 part 2 (docs/design/T-1013.md sections 3.1, 4 and 5): the addresses for employers' replies.
-- Expand only: three new tables, one new column, one new role pair.
--
-- - mail_addresses: the addresses we gave a person. The address is sealed with the person's key; the
--   gate finds it by a keyed hash. An old application address stays open after it is replaced, since
--   employers have it; an old forwarding address closes at once.
-- - mail_rule_targets: the +jobs addresses a forwarded copy may be addressed to, as keyed hashes. The
--   tag belongs to a profile and may change, and an employer answers to the tag it was given.
-- - mail_address_hashes: every address ever given, for good, so that nobody gets it a second time. It
--   names no person and holds no time. No application role reads it; app_mail_address_claim writes it.
-- - user_settings.reply_address: which address the person chose. Null is the plain one.
-- - autopilot_mail_gate and its login: the gate Lambda. It may run two functions and holds no table.
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'autopilot_mail_gate') THEN
    CREATE ROLE autopilot_mail_gate NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'autopilot_mail_gate_login') THEN
    CREATE ROLE autopilot_mail_gate_login LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS INHERIT IN ROLE autopilot_mail_gate;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'rds_iam') THEN
    GRANT rds_iam TO autopilot_mail_gate_login;
  END IF;
END $$;
--> statement-breakpoint
-- SES waits for the gate, so a question that takes seconds has failed.
ALTER ROLE autopilot_mail_gate_login SET statement_timeout = '5s';
--> statement-breakpoint
ALTER ROLE autopilot_mail_gate_login SET idle_in_transaction_session_timeout = '10s';
--> statement-breakpoint
GRANT USAGE ON SCHEMA public TO autopilot_mail_gate;
--> statement-breakpoint
ALTER TABLE "user_settings" ADD COLUMN "reply_address" text;
--> statement-breakpoint
ALTER TABLE "user_settings" ADD CONSTRAINT "user_settings_reply_address_ck" CHECK ("user_settings"."reply_address" in ('application', 'forwarding'));
--> statement-breakpoint
COMMENT ON COLUMN "user_settings"."reply_address" IS 'class=S1 flags=';
--> statement-breakpoint
GRANT SELECT ("reply_address") ON "user_settings" TO autopilot_analytics;
--> statement-breakpoint
CREATE TABLE "mail_address_hashes" (
	"address_hash" "bytea" PRIMARY KEY NOT NULL,
	CONSTRAINT "mail_address_hashes_hash_ck" CHECK (octet_length("mail_address_hashes"."address_hash") = 32)
);
--> statement-breakpoint
CREATE TABLE "mail_addresses" (
	"id" uuid PRIMARY KEY DEFAULT uuid_generate_v7() NOT NULL,
	"user_id" uuid NOT NULL,
	"way" text NOT NULL,
	"domain" text NOT NULL,
	"enc_address" "bytea" NOT NULL,
	"address_hash" "bytea" NOT NULL,
	"mailbox_hash" "bytea",
	"state" text DEFAULT 'active' NOT NULL,
	"replaced_at" timestamp with time zone,
	"closed_at" timestamp with time zone,
	"drop_day" date,
	"drops_own" integer DEFAULT 0 NOT NULL,
	"drops_other" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "mail_addresses_way_ck" CHECK ("mail_addresses"."way" in ('application', 'forwarding')),
	CONSTRAINT "mail_addresses_state_ck" CHECK ("mail_addresses"."state" in ('active', 'paused', 'closed')),
	CONSTRAINT "mail_addresses_closed_ck" CHECK (("mail_addresses"."state" = 'closed') = ("mail_addresses"."closed_at" is not null)),
	CONSTRAINT "mail_addresses_forwarding_ck" CHECK (("mail_addresses"."way" = 'forwarding') = ("mail_addresses"."mailbox_hash" is not null) and ("mail_addresses"."way" = 'application' or "mail_addresses"."replaced_at" is null or "mail_addresses"."state" = 'closed')),
	CONSTRAINT "mail_addresses_hash_ck" CHECK (octet_length("mail_addresses"."address_hash") = 32 and octet_length("mail_addresses"."mailbox_hash") = 32),
	CONSTRAINT "mail_addresses_drops_ck" CHECK ("mail_addresses"."drops_own" >= 0 and "mail_addresses"."drops_other" >= 0)
);
--> statement-breakpoint
CREATE TABLE "mail_rule_targets" (
	"id" uuid PRIMARY KEY DEFAULT uuid_generate_v7() NOT NULL,
	"user_id" uuid NOT NULL,
	"jobs_hash" "bytea" NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "mail_rule_targets_hash_ck" CHECK (octet_length("mail_rule_targets"."jobs_hash") = 32)
);
--> statement-breakpoint
ALTER TABLE "mail_addresses" ADD CONSTRAINT "mail_addresses_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "mail_rule_targets" ADD CONSTRAINT "mail_rule_targets_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "mail_addresses" ADD CONSTRAINT "mail_addresses_address_hash_mail_address_hashes_address_hash_fk" FOREIGN KEY ("address_hash") REFERENCES "public"."mail_address_hashes"("address_hash") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
CREATE UNIQUE INDEX "mail_addresses_hash_key" ON "mail_addresses" USING btree ("address_hash");
--> statement-breakpoint
CREATE UNIQUE INDEX "mail_addresses_current_key" ON "mail_addresses" USING btree ("user_id","way") WHERE replaced_at IS NULL AND state <> 'closed';
--> statement-breakpoint
CREATE INDEX "mail_addresses_user_idx" ON "mail_addresses" USING btree ("user_id","created_at");
--> statement-breakpoint
CREATE UNIQUE INDEX "mail_rule_targets_user_hash_key" ON "mail_rule_targets" USING btree ("user_id","jobs_hash");
--> statement-breakpoint
CREATE TRIGGER "mail_addresses_set_updated_at" BEFORE UPDATE ON "mail_addresses" FOR EACH ROW EXECUTE FUNCTION app_set_updated_at();
--> statement-breakpoint
CREATE TRIGGER "mail_rule_targets_set_updated_at" BEFORE UPDATE ON "mail_rule_targets" FOR EACH ROW EXECUTE FUNCTION app_set_updated_at();
--> statement-breakpoint
-- The gate trusts a row's state, so no writer may take back what ended: a closed address stays closed,
-- and what an address is never changes.
CREATE FUNCTION app_mail_addresses_guard() RETURNS trigger
  LANGUAGE plpgsql SET search_path = pg_catalog, public
AS $$
BEGIN
  IF OLD."state" = 'closed' AND NEW."state" <> 'closed' THEN
    RAISE EXCEPTION 'a closed mail address stays closed' USING ERRCODE = 'check_violation';
  END IF;
  IF (OLD."closed_at" IS NOT NULL AND NEW."closed_at" IS DISTINCT FROM OLD."closed_at")
     OR (OLD."replaced_at" IS NOT NULL AND NEW."replaced_at" IS DISTINCT FROM OLD."replaced_at") THEN
    RAISE EXCEPTION 'the end of a mail address is set once' USING ERRCODE = 'check_violation';
  END IF;
  IF (NEW."id", NEW."user_id", NEW."way", NEW."domain", NEW."address_hash", NEW."mailbox_hash")
     IS DISTINCT FROM
     (OLD."id", OLD."user_id", OLD."way", OLD."domain", OLD."address_hash", OLD."mailbox_hash") THEN
    RAISE EXCEPTION 'a mail address never becomes another one' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;
--> statement-breakpoint
CREATE TRIGGER "mail_addresses_guard" BEFORE UPDATE ON "mail_addresses" FOR EACH ROW EXECUTE FUNCTION app_mail_addresses_guard();
--> statement-breakpoint
ALTER TABLE "mail_addresses" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "mail_addresses" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "mail_rule_targets" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "mail_rule_targets" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "mail_address_hashes" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "mail_address_hashes" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY "mail_addresses_user_isolation" ON "mail_addresses" FOR ALL TO autopilot_app, autopilot_worker USING ("user_id" = app_current_user_id()) WITH CHECK ("user_id" = app_current_user_id());
--> statement-breakpoint
CREATE POLICY "mail_rule_targets_user_isolation" ON "mail_rule_targets" FOR ALL TO autopilot_app, autopilot_worker USING ("user_id" = app_current_user_id()) WITH CHECK ("user_id" = app_current_user_id());
--> statement-breakpoint
-- No INSERT: a row is made by app_mail_address_claim only, together with the hash that keeps it single.
GRANT SELECT ON "mail_addresses" TO autopilot_app;
--> statement-breakpoint
GRANT UPDATE ("state", "replaced_at", "closed_at") ON "mail_addresses" TO autopilot_app;
--> statement-breakpoint
GRANT SELECT, INSERT ON "mail_rule_targets" TO autopilot_app;
--> statement-breakpoint
GRANT SELECT ON "mail_addresses", "mail_rule_targets" TO autopilot_worker;
--> statement-breakpoint
-- The three functions below run as autopilot_migrator, behind a gate that every other definer pins.
GRANT SELECT ("user_id", "way", "state", "replaced_at", "address_hash", "mailbox_hash", "drop_day", "drops_own", "drops_other") ON "mail_addresses" TO autopilot_migrator;
--> statement-breakpoint
GRANT UPDATE ("state", "replaced_at", "closed_at", "drop_day", "drops_own", "drops_other", "updated_at") ON "mail_addresses" TO autopilot_migrator;
--> statement-breakpoint
GRANT INSERT ("id", "user_id", "way", "domain", "enc_address", "address_hash", "mailbox_hash") ON "mail_addresses" TO autopilot_migrator;
--> statement-breakpoint
GRANT SELECT ("user_id", "jobs_hash") ON "mail_rule_targets" TO autopilot_migrator;
--> statement-breakpoint
GRANT SELECT, INSERT ON "mail_address_hashes" TO autopilot_migrator;
--> statement-breakpoint
CREATE POLICY "mail_addresses_mail_gate" ON "mail_addresses" FOR ALL TO autopilot_migrator
  USING (current_setting('app.mail_gate', true) = 'on') WITH CHECK (current_setting('app.mail_gate', true) = 'on');
--> statement-breakpoint
CREATE POLICY "mail_rule_targets_mail_gate" ON "mail_rule_targets" FOR SELECT TO autopilot_migrator
  USING (current_setting('app.mail_gate', true) = 'on');
--> statement-breakpoint
CREATE POLICY "mail_address_hashes_mail_gate" ON "mail_address_hashes" FOR ALL TO autopilot_migrator
  USING (current_setting('app.mail_gate', true) = 'on') WITH CHECK (current_setting('app.mail_gate', true) = 'on');
--> statement-breakpoint
-- What the gate may know of one address: its kind, its state and hashes to compare with.
CREATE FUNCTION app_mail_gate(p_hash text) RETURNS TABLE (way text, state text, jobs_hashes text[], mailbox_hash text)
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
    SELECT a."way", a."state",
           ARRAY(SELECT encode(t."jobs_hash", 'hex') FROM "mail_rule_targets" t
                  WHERE a."way" = 'forwarding' AND t."user_id" = a."user_id" ORDER BY 1),
           encode(a."mailbox_hash", 'hex')
      FROM "mail_addresses" a WHERE a."address_hash" = decode(p_hash, 'hex');
  PERFORM set_config('app.mail_gate', '', true);
END $$;
--> statement-breakpoint
ALTER FUNCTION app_mail_gate(text) OWNER TO autopilot_migrator;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app_mail_gate(text) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app_mail_gate(text) TO autopilot_mail_gate;
--> statement-breakpoint
-- One forwarded copy was dropped. Counted by UTC day, and apart when the person's own mailbox sent it.
CREATE FUNCTION app_mail_gate_drop(p_hash text, p_own boolean) RETURNS void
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
  PERFORM set_config('app.mail_gate', '', true);
END $$;
--> statement-breakpoint
ALTER FUNCTION app_mail_gate_drop(text, boolean) OWNER TO autopilot_migrator;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app_mail_gate_drop(text, boolean) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app_mail_gate_drop(text, boolean) TO autopilot_mail_gate;
--> statement-breakpoint
-- Gives the caller an address, for good: takes its hash, puts the one before it aside and stores the
-- row, all or nothing. False when anybody ever had it; then nothing changed.
--
-- Employers have the old application address, so it stays open. A forwarding address is known to one
-- mail rule, which the person changes, so the old one closes at once.
CREATE FUNCTION app_mail_address_claim(p_id uuid, p_way text, p_domain text, p_address bytea, p_hash text, p_mailbox_hash text) RETURNS boolean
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
DECLARE
  v_user uuid := app_current_user_id();
  v_taken boolean;
BEGIN
  IF v_user IS NULL THEN
    RAISE EXCEPTION 'an address is made for a signed-in user' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF p_hash IS NULL OR p_hash !~ '^[0-9a-f]{64}$' THEN
    RAISE EXCEPTION 'a hash is 64 hex digits' USING ERRCODE = 'check_violation';
  END IF;
  PERFORM set_config('app.mail_gate', 'on', true);
  INSERT INTO "mail_address_hashes" ("address_hash") VALUES (decode(p_hash, 'hex')) ON CONFLICT DO NOTHING;
  v_taken := FOUND;
  IF v_taken THEN
    UPDATE "mail_addresses" a
       SET "replaced_at" = now(),
           "state" = CASE WHEN p_way = 'forwarding' THEN 'closed' ELSE a."state" END,
           "closed_at" = CASE WHEN p_way = 'forwarding' THEN now() END
     WHERE a."user_id" = v_user AND a."way" = p_way AND a."state" <> 'closed' AND a."replaced_at" IS NULL;
    INSERT INTO "mail_addresses" ("id", "user_id", "way", "domain", "enc_address", "address_hash", "mailbox_hash")
    VALUES (p_id, v_user, p_way, p_domain, p_address, decode(p_hash, 'hex'), decode(p_mailbox_hash, 'hex'));
  END IF;
  PERFORM set_config('app.mail_gate', '', true);
  RETURN v_taken;
END $$;
--> statement-breakpoint
ALTER FUNCTION app_mail_address_claim(uuid, text, text, bytea, text, text) OWNER TO autopilot_migrator;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app_mail_address_claim(uuid, text, text, bytea, text, text) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app_mail_address_claim(uuid, text, text, bytea, text, text) TO autopilot_app;
--> statement-breakpoint
DO $$
DECLARE r record;
BEGIN
  FOR r IN
    SELECT p.oid::regprocedure::text AS fn
      FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
     WHERE n.nspname = 'public' AND p.prosecdef
       AND NOT EXISTS (SELECT 1 FROM pg_depend d WHERE d.objid = p.oid AND d.deptype = 'e')
  LOOP
    EXECUTE format('ALTER FUNCTION %s SET app.mail_gate = ''''', r.fn);
  END LOOP;
END $$;
--> statement-breakpoint
COMMENT ON TABLE "mail_addresses" IS 'owner=user item=T-1014';--> statement-breakpoint
COMMENT ON COLUMN "mail_addresses"."id" IS 'class=S1 flags=';--> statement-breakpoint
COMMENT ON COLUMN "mail_addresses"."user_id" IS 'class=S1 flags=';--> statement-breakpoint
COMMENT ON COLUMN "mail_addresses"."way" IS 'class=S1 flags=';--> statement-breakpoint
COMMENT ON COLUMN "mail_addresses"."domain" IS 'class=S1 flags=';--> statement-breakpoint
COMMENT ON COLUMN "mail_addresses"."enc_address" IS 'class=S2 flags=EN';--> statement-breakpoint
COMMENT ON COLUMN "mail_addresses"."address_hash" IS 'class=S2 flags=H';--> statement-breakpoint
COMMENT ON COLUMN "mail_addresses"."mailbox_hash" IS 'class=S2 flags=H';--> statement-breakpoint
COMMENT ON COLUMN "mail_addresses"."state" IS 'class=S1 flags=';--> statement-breakpoint
COMMENT ON COLUMN "mail_addresses"."replaced_at" IS 'class=S1 flags=';--> statement-breakpoint
COMMENT ON COLUMN "mail_addresses"."closed_at" IS 'class=S1 flags=';--> statement-breakpoint
COMMENT ON COLUMN "mail_addresses"."drop_day" IS 'class=S1 flags=';--> statement-breakpoint
COMMENT ON COLUMN "mail_addresses"."drops_own" IS 'class=S1 flags=';--> statement-breakpoint
COMMENT ON COLUMN "mail_addresses"."drops_other" IS 'class=S1 flags=';--> statement-breakpoint
COMMENT ON COLUMN "mail_addresses"."created_at" IS 'class=S1 flags=';--> statement-breakpoint
COMMENT ON COLUMN "mail_addresses"."updated_at" IS 'class=S1 flags=';
--> statement-breakpoint
COMMENT ON TABLE "mail_rule_targets" IS 'owner=user item=T-1014';--> statement-breakpoint
COMMENT ON COLUMN "mail_rule_targets"."id" IS 'class=S1 flags=';--> statement-breakpoint
COMMENT ON COLUMN "mail_rule_targets"."user_id" IS 'class=S1 flags=';--> statement-breakpoint
COMMENT ON COLUMN "mail_rule_targets"."jobs_hash" IS 'class=S2 flags=H';--> statement-breakpoint
COMMENT ON COLUMN "mail_rule_targets"."created_at" IS 'class=S1 flags=';--> statement-breakpoint
COMMENT ON COLUMN "mail_rule_targets"."updated_at" IS 'class=S1 flags=';
--> statement-breakpoint
COMMENT ON TABLE "mail_address_hashes" IS 'owner=system item=T-1014';--> statement-breakpoint
COMMENT ON COLUMN "mail_address_hashes"."address_hash" IS 'class=S2 flags=H';
