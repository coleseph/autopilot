-- T-991: sign-up is by invitation while the launch gate is not go. Expand only: one new table.
-- Only a keyed hash of a code is stored, so a read of this table gives out no usable code.
CREATE TABLE "invites" (
  "id" uuid PRIMARY KEY NOT NULL,
  "code_hash" "bytea" NOT NULL,
  "created_by" uuid,
  "staff_id" uuid,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  "expires_at" timestamp with time zone NOT NULL,
  "used_at" timestamp with time zone,
  "used_by" uuid,
  "cancelled_at" timestamp with time zone
);--> statement-breakpoint
ALTER TABLE "invites" ADD CONSTRAINT "invites_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "invites" ADD CONSTRAINT "invites_used_by_users_id_fk" FOREIGN KEY ("used_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "invites_code_hash_key" ON "invites" USING btree ("code_hash");--> statement-breakpoint
CREATE INDEX "invites_created_by_idx" ON "invites" USING btree ("created_by");--> statement-breakpoint
CREATE INDEX "invites_used_by_idx" ON "invites" USING btree ("used_by");--> statement-breakpoint
ALTER TABLE "invites" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "invites" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
-- A user sees the codes they made. Who used one is not granted to them.
CREATE POLICY "invites_own" ON "invites" FOR SELECT TO autopilot_app USING ("created_by" = app_current_user_id());--> statement-breakpoint
GRANT SELECT ("id", "created_by", "created_at", "expires_at", "used_at", "cancelled_at") ON "invites" TO autopilot_app;--> statement-breakpoint
-- Spending a code. The person signing up owns no row here, so the app role has no UPDATE at all:
-- this function marks one unused, live code as used by the caller's own new account. The row lock
-- makes two sign-ups racing on one code take turns, and the second finds it used.
GRANT SELECT, UPDATE ON "invites" TO autopilot_migrator;--> statement-breakpoint
CREATE POLICY "invites_redeem" ON "invites" FOR ALL TO autopilot_migrator
  USING (current_setting('app.invite_redeem', true) = 'on')
  WITH CHECK (current_setting('app.invite_redeem', true) = 'on');--> statement-breakpoint
CREATE FUNCTION app_invite_redeem(p_code_hash bytea) RETURNS boolean
  LANGUAGE plpgsql SECURITY DEFINER VOLATILE
  SET search_path = pg_catalog, public
  SET app.billing_lookup = '' SET app.gmail_lookup = '' SET app.auth_lookup = ''
  SET app.support_user = '' SET app.support_scope = '' SET app.support_check = ''
  SET app.audio_sweep = '' SET app.job_closure = '' SET app.llm_budget = '' SET app.notify_lookup = ''
  SET app.files_sweep = '' SET app.outbox_admin = '' SET app.enrich_demand = ''
  SET app.match_fanout = '' SET app.ops_metrics = '' SET app.audit_export = ''
  SET app.email_fingerprint = '' SET app.account_flags = '' SET app.posting_clear = ''
  SET app.push_token_claim = '' SET app.send_pilot = ''
  SET app.employer_user_id = '' SET app.employer_org_id = '' SET app.employer_sign_in = '' SET app.send_health = ''
  SET app.crawl_demand = ''
  SET app.invite_redeem = '' SET app.detail_request = ''
AS $$
DECLARE
  v_count integer;
BEGIN
  IF app_current_user_id() IS NULL THEN
    RETURN false;
  END IF;
  PERFORM set_config('app.invite_redeem', 'on', true);
  UPDATE "invites" SET "used_at" = now(), "used_by" = app_current_user_id()
   WHERE "code_hash" = p_code_hash AND "used_at" IS NULL AND "cancelled_at" IS NULL
     AND "expires_at" > now();
  GET DIAGNOSTICS v_count = ROW_COUNT;
  PERFORM set_config('app.invite_redeem', '', true);
  RETURN v_count = 1;
END;
$$;--> statement-breakpoint
ALTER FUNCTION app_invite_redeem(bytea) OWNER TO autopilot_migrator;--> statement-breakpoint
REVOKE ALL ON FUNCTION app_invite_redeem(bytea) FROM PUBLIC;--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app_invite_redeem(bytea) TO autopilot_app;--> statement-breakpoint
-- The new gate is pinned on every definer function, this one included: it opens it in its own body.
DO $$
DECLARE r record;
BEGIN
  FOR r IN
    SELECT p.oid::regprocedure::text AS fn
      FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
     WHERE n.nspname = 'public' AND p.prosecdef
       AND NOT EXISTS (SELECT 1 FROM pg_depend d WHERE d.objid = p.oid AND d.deptype = 'e')
  LOOP
    EXECUTE format('ALTER FUNCTION %s SET app.invite_redeem = ''''', r.fn);
  END LOOP;
END $$;
--> statement-breakpoint
COMMENT ON COLUMN "invites"."id" IS 'class=S1 flags=';--> statement-breakpoint
COMMENT ON COLUMN "invites"."code_hash" IS 'class=S2 flags=H';--> statement-breakpoint
COMMENT ON COLUMN "invites"."created_by" IS 'class=S1 flags=';--> statement-breakpoint
COMMENT ON COLUMN "invites"."staff_id" IS 'class=S1 flags=';--> statement-breakpoint
COMMENT ON COLUMN "invites"."created_at" IS 'class=S1 flags=';--> statement-breakpoint
COMMENT ON COLUMN "invites"."expires_at" IS 'class=S1 flags=';--> statement-breakpoint
COMMENT ON COLUMN "invites"."used_at" IS 'class=S1 flags=';--> statement-breakpoint
COMMENT ON COLUMN "invites"."used_by" IS 'class=S1 flags=';--> statement-breakpoint
COMMENT ON COLUMN "invites"."cancelled_at" IS 'class=S1 flags=';
