-- CO-24 (AB-06): detect one mailbox used by more than one account. Expand only.
--
-- email_fingerprints: a keyed HMAC (K_email_fp) of the canonical form of an account email or a
-- profile's contact email. User-owned, RLS on user_id: an account reads and writes only its own
-- rows. Reuse across accounts is asked only through app_email_fingerprint_elsewhere(), a definer
-- function that opens its own gate (app.email_fingerprint) for one statement and returns, per kind
-- of the other rows, a count of OTHER users capped at 10. It returns no id, no hash and no row.
-- Rows carry the key version and are compared only within one version, so a key rotation cannot
-- turn a match into a silent miss. Detection only: nothing here blocks an account.
CREATE TABLE "email_fingerprints" (
	"id" uuid PRIMARY KEY DEFAULT uuid_generate_v7() NOT NULL,
	"user_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"source_id" uuid,
	"canon_hmac" bytea NOT NULL,
	"key_version" integer NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "email_fingerprints_kind_ck" CHECK ("email_fingerprints"."kind" in ('account', 'contact')),
	CONSTRAINT "email_fingerprints_source_ck" CHECK (("email_fingerprints"."kind" = 'contact') = ("email_fingerprints"."source_id" is not null))
);
--> statement-breakpoint
ALTER TABLE "email_fingerprints" ADD CONSTRAINT "email_fingerprints_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "email_fingerprints" ADD CONSTRAINT "email_fingerprints_source_id_profiles_id_fk" FOREIGN KEY ("source_id") REFERENCES "public"."profiles"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "email_fingerprints_account_key" ON "email_fingerprints" USING btree ("user_id","key_version") WHERE "email_fingerprints"."kind" = 'account';--> statement-breakpoint
CREATE UNIQUE INDEX "email_fingerprints_contact_key" ON "email_fingerprints" USING btree ("source_id","key_version") WHERE "email_fingerprints"."kind" = 'contact';--> statement-breakpoint
CREATE INDEX "email_fingerprints_lookup_idx" ON "email_fingerprints" USING btree ("canon_hmac","key_version");--> statement-breakpoint
CREATE INDEX "email_fingerprints_user_idx" ON "email_fingerprints" USING btree ("user_id");
--> statement-breakpoint
CREATE TRIGGER "email_fingerprints_set_updated_at" BEFORE UPDATE ON "email_fingerprints" FOR EACH ROW EXECUTE FUNCTION app_set_updated_at();--> statement-breakpoint
ALTER TABLE "email_fingerprints" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "email_fingerprints" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY "email_fingerprints_user_isolation" ON "email_fingerprints" FOR ALL TO autopilot_app, autopilot_worker USING ("user_id" = app_current_user_id()) WITH CHECK ("user_id" = app_current_user_id());--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE, DELETE ON "email_fingerprints" TO autopilot_app, autopilot_worker;--> statement-breakpoint
GRANT SELECT ("user_id", "kind", "canon_hmac", "key_version") ON "email_fingerprints" TO autopilot_migrator;--> statement-breakpoint
-- The only way the owning role reads the table, and only while the function below holds the gate.
CREATE POLICY "email_fingerprints_gate" ON "email_fingerprints" FOR SELECT TO autopilot_migrator
  USING (current_setting('app.email_fingerprint', true) = 'on');
--> statement-breakpoint
-- Cross-user question: how many OTHER accounts hold this mailbox, by the kind of their row? The
-- caller must be the user it asks for. The count is capped at 10 so it cannot size a population.
CREATE FUNCTION app_email_fingerprint_elsewhere(p_hmac bytea, p_version integer, p_user uuid)
  RETURNS TABLE ("other_kind" text, "others" integer)
  LANGUAGE plpgsql SECURITY DEFINER VOLATILE PARALLEL UNSAFE
  SET search_path = pg_catalog, public
  SET app.billing_lookup = '' SET app.gmail_lookup = '' SET app.auth_lookup = ''
  SET app.support_user = '' SET app.support_scope = '' SET app.support_check = ''
  SET app.audio_sweep = '' SET app.job_closure = '' SET app.llm_budget = '' SET app.notify_lookup = ''
  SET app.files_sweep = '' SET app.outbox_admin = '' SET app.match_fanout = '' SET app.enrich_demand = ''
  SET app.ops_metrics = '' SET app.audit_export = '' SET app.email_fingerprint = ''
AS $$
#variable_conflict use_column
BEGIN
  IF p_user IS NULL OR p_user IS DISTINCT FROM app_current_user_id() THEN
    RAISE EXCEPTION 'a fingerprint lookup is for the current user only' USING ERRCODE = 'insufficient_privilege';
  END IF;
  PERFORM set_config('app.email_fingerprint', 'on', true);
  RETURN QUERY
    SELECT f."kind", LEAST(count(DISTINCT f."user_id"), 10)::integer
      FROM "email_fingerprints" f
     WHERE f."canon_hmac" = p_hmac AND f."key_version" = p_version AND f."user_id" <> p_user
     GROUP BY f."kind";
  PERFORM set_config('app.email_fingerprint', '', true);
END $$;
--> statement-breakpoint
ALTER FUNCTION app_email_fingerprint_elsewhere(bytea, integer, uuid) OWNER TO autopilot_migrator;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app_email_fingerprint_elsewhere(bytea, integer, uuid) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app_email_fingerprint_elsewhere(bytea, integer, uuid) TO autopilot_app, autopilot_worker;
--> statement-breakpoint
-- Every other definer function pins the new gate, as the catalog test requires.
DO $$
DECLARE r record;
BEGIN
  FOR r IN
    SELECT p.oid::regprocedure::text AS fn
      FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
     WHERE n.nspname = 'public' AND p.prosecdef
       AND p.proname <> 'app_email_fingerprint_elsewhere'
       AND NOT EXISTS (SELECT 1 FROM pg_depend d WHERE d.objid = p.oid AND d.deptype = 'e')
  LOOP
    EXECUTE format('ALTER FUNCTION %s SET app.email_fingerprint = ''''', r.fn);
  END LOOP;
END $$;
--> statement-breakpoint
COMMENT ON TABLE "email_fingerprints" IS 'owner=user item=T-510';--> statement-breakpoint
COMMENT ON COLUMN "email_fingerprints"."id" IS 'class=S1 flags=';--> statement-breakpoint
COMMENT ON COLUMN "email_fingerprints"."user_id" IS 'class=S1 flags=';--> statement-breakpoint
COMMENT ON COLUMN "email_fingerprints"."kind" IS 'class=S1 flags=';--> statement-breakpoint
COMMENT ON COLUMN "email_fingerprints"."source_id" IS 'class=S1 flags=';--> statement-breakpoint
COMMENT ON COLUMN "email_fingerprints"."canon_hmac" IS 'class=S2 flags=H';--> statement-breakpoint
COMMENT ON COLUMN "email_fingerprints"."key_version" IS 'class=S0 flags=';--> statement-breakpoint
COMMENT ON COLUMN "email_fingerprints"."created_at" IS 'class=S1 flags=';--> statement-breakpoint
COMMENT ON COLUMN "email_fingerprints"."updated_at" IS 'class=S1 flags=';
