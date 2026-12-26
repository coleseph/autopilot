-- T-953 part 2a (docs/design/T-953.md D4, D5): storage for what each site's terms allow. Expand only.
-- - submission_terms_confirmations: a person's confirmation of one register entry, bound to its content
--   hash. There is no update except a withdrawal and no delete. Only staff_terms_confirm writes it, and only
--   for an active staff member who holds terms_confirmer; nothing in a migration, seed or fixture inserts a
--   row (watchdog condition 2, tools/ci/terms-grants.test.ts and terms-confirmations.int.test.ts).
-- - terms_page_snapshots and terms_review_tasks: the weekly watcher's records (part 2b adds the writers).
-- - staff_users.terms_confirmer: the grant. Only an admin sets it (staff_terms_grant), audited as terms.grant.
-- - The tables are system tables: RLS on, one policy for the definer owner, no grant to any other role. The
--   API and workers read confirmations only through terms_active_confirmations(), which returns a row only
--   while its confirmer is still active and still holds the grant. A function that cannot tell is no-row.
ALTER TABLE "staff_users" ADD COLUMN "terms_confirmer" boolean DEFAULT false NOT NULL
--> statement-breakpoint
COMMENT ON COLUMN "staff_users"."terms_confirmer" IS 'class=S0 flags='
--> statement-breakpoint
GRANT SELECT ("terms_confirmer"), UPDATE ("terms_confirmer") ON "staff_users" TO autopilot_migrator
--> statement-breakpoint
ALTER TABLE "staff_audit_events" DROP CONSTRAINT "staff_audit_events_action_ck"
--> statement-breakpoint
ALTER TABLE "staff_audit_events" ADD CONSTRAINT "staff_audit_events_action_ck" CHECK ("action" in ('staff.sign_in', 'staff.sign_in_failed', 'staff.create', 'staff.disable', 'staff.enrol.issue', 'staff.key.enroll', 'staff.key.clone_suspected', 'staff.session.revoke_all', 'breakglass.request', 'breakglass.approve', 'breakglass.issue', 'terms.confirm', 'terms.withdraw', 'terms.grant'))
--> statement-breakpoint
CREATE TABLE "submission_terms_confirmations" (
  "id" uuid PRIMARY KEY DEFAULT uuid_generate_v7() NOT NULL,
  "system" text NOT NULL,
  "employer" text,
  "entry_hash" text NOT NULL,
  "register_version" text NOT NULL,
  "capacity" text NOT NULL,
  "confirmed_by" uuid NOT NULL,
  "evidence" text NOT NULL,
  "withdrawn_at" timestamp with time zone,
  "withdrawn_by" uuid,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  "updated_at" timestamp with time zone DEFAULT now() NOT NULL,
  CONSTRAINT "submission_terms_confirmations_capacity_ck" CHECK ("capacity" in ('owner', 'counsel')),
  CONSTRAINT "submission_terms_confirmations_hash_ck" CHECK ("entry_hash" ~ '^[0-9a-f]{64}$' AND length("register_version") between 1 and 40),
  CONSTRAINT "submission_terms_confirmations_evidence_ck" CHECK (length("evidence") between 1 and 500),
  CONSTRAINT "submission_terms_confirmations_withdrawn_ck" CHECK (("withdrawn_at" IS NULL) = ("withdrawn_by" IS NULL))
)
--> statement-breakpoint
CREATE TABLE "terms_page_snapshots" (
  "id" uuid PRIMARY KEY DEFAULT uuid_generate_v7() NOT NULL,
  "url" text NOT NULL,
  "http_status" integer,
  "text_hash" text,
  "normalised_text" text,
  "fetched_at" timestamp with time zone NOT NULL,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  "updated_at" timestamp with time zone DEFAULT now() NOT NULL,
  CONSTRAINT "terms_page_snapshots_text_ck" CHECK (("text_hash" IS NULL) = ("normalised_text" IS NULL) AND length("normalised_text") <= 262144)
)
--> statement-breakpoint
CREATE TABLE "terms_review_tasks" (
  "id" uuid PRIMARY KEY DEFAULT uuid_generate_v7() NOT NULL,
  "url" text NOT NULL,
  "kind" text NOT NULL,
  "entries" text[] NOT NULL,
  "old_hash" text,
  "new_hash" text,
  "opened_at" timestamp with time zone NOT NULL,
  "closed_at" timestamp with time zone,
  "closed_by" uuid,
  "note" text,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  "updated_at" timestamp with time zone DEFAULT now() NOT NULL,
  CONSTRAINT "terms_review_tasks_kind_ck" CHECK ("kind" in ('changed', 'unreachable', 'reread_due')),
  CONSTRAINT "terms_review_tasks_closed_ck" CHECK (("closed_at" IS NULL) = ("closed_by" IS NULL) AND ("closed_at" IS NULL) = ("note" IS NULL) AND ("note" IS NULL OR length("note") between 1 and 500))
)
--> statement-breakpoint
ALTER TABLE "submission_terms_confirmations" ADD CONSTRAINT "submission_terms_confirmations_confirmed_by_staff_users_id_fk" FOREIGN KEY ("confirmed_by") REFERENCES "public"."staff_users"("id") ON DELETE no action ON UPDATE no action
--> statement-breakpoint
ALTER TABLE "submission_terms_confirmations" ADD CONSTRAINT "submission_terms_confirmations_withdrawn_by_staff_users_id_fk" FOREIGN KEY ("withdrawn_by") REFERENCES "public"."staff_users"("id") ON DELETE no action ON UPDATE no action
--> statement-breakpoint
ALTER TABLE "terms_review_tasks" ADD CONSTRAINT "terms_review_tasks_closed_by_staff_users_id_fk" FOREIGN KEY ("closed_by") REFERENCES "public"."staff_users"("id") ON DELETE no action ON UPDATE no action
--> statement-breakpoint
CREATE UNIQUE INDEX "submission_terms_confirmations_active_key" ON "submission_terms_confirmations" USING btree ("system", coalesce("employer", ''), "entry_hash") WHERE "withdrawn_at" IS NULL
--> statement-breakpoint
CREATE INDEX "submission_terms_confirmations_confirmed_by_idx" ON "submission_terms_confirmations" USING btree ("confirmed_by")
--> statement-breakpoint
CREATE INDEX "submission_terms_confirmations_withdrawn_by_idx" ON "submission_terms_confirmations" USING btree ("withdrawn_by")
--> statement-breakpoint
CREATE INDEX "terms_page_snapshots_url_idx" ON "terms_page_snapshots" USING btree ("url", "fetched_at")
--> statement-breakpoint
CREATE UNIQUE INDEX "terms_review_tasks_open_key" ON "terms_review_tasks" USING btree ("url", "kind") WHERE "closed_at" IS NULL
--> statement-breakpoint
CREATE INDEX "terms_review_tasks_closed_by_idx" ON "terms_review_tasks" USING btree ("closed_by")
--> statement-breakpoint
COMMENT ON COLUMN "submission_terms_confirmations"."id" IS 'class=S0 flags='
--> statement-breakpoint
COMMENT ON COLUMN "submission_terms_confirmations"."system" IS 'class=S0 flags='
--> statement-breakpoint
COMMENT ON COLUMN "submission_terms_confirmations"."employer" IS 'class=S0 flags='
--> statement-breakpoint
COMMENT ON COLUMN "submission_terms_confirmations"."entry_hash" IS 'class=S0 flags='
--> statement-breakpoint
COMMENT ON COLUMN "submission_terms_confirmations"."register_version" IS 'class=S0 flags='
--> statement-breakpoint
COMMENT ON COLUMN "submission_terms_confirmations"."capacity" IS 'class=S0 flags='
--> statement-breakpoint
COMMENT ON COLUMN "submission_terms_confirmations"."confirmed_by" IS 'class=S0 flags='
--> statement-breakpoint
COMMENT ON COLUMN "submission_terms_confirmations"."evidence" IS 'class=S1 flags='
--> statement-breakpoint
COMMENT ON COLUMN "submission_terms_confirmations"."withdrawn_at" IS 'class=S0 flags='
--> statement-breakpoint
COMMENT ON COLUMN "submission_terms_confirmations"."withdrawn_by" IS 'class=S0 flags='
--> statement-breakpoint
COMMENT ON COLUMN "submission_terms_confirmations"."created_at" IS 'class=S0 flags='
--> statement-breakpoint
COMMENT ON COLUMN "submission_terms_confirmations"."updated_at" IS 'class=S0 flags='
--> statement-breakpoint
CREATE TRIGGER "submission_terms_confirmations_set_updated_at" BEFORE UPDATE ON "submission_terms_confirmations" FOR EACH ROW EXECUTE FUNCTION app_set_updated_at()
--> statement-breakpoint
ALTER TABLE "submission_terms_confirmations" ENABLE ROW LEVEL SECURITY
--> statement-breakpoint
CREATE POLICY "submission_terms_confirmations_definer" ON "submission_terms_confirmations" AS PERMISSIVE FOR ALL TO autopilot_migrator USING (true) WITH CHECK (true)
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE ON "submission_terms_confirmations" TO autopilot_migrator
--> statement-breakpoint
COMMENT ON COLUMN "terms_page_snapshots"."id" IS 'class=S0 flags='
--> statement-breakpoint
COMMENT ON COLUMN "terms_page_snapshots"."url" IS 'class=S0 flags='
--> statement-breakpoint
COMMENT ON COLUMN "terms_page_snapshots"."http_status" IS 'class=S0 flags='
--> statement-breakpoint
COMMENT ON COLUMN "terms_page_snapshots"."text_hash" IS 'class=S0 flags='
--> statement-breakpoint
COMMENT ON COLUMN "terms_page_snapshots"."normalised_text" IS 'class=S0 flags='
--> statement-breakpoint
COMMENT ON COLUMN "terms_page_snapshots"."fetched_at" IS 'class=S0 flags='
--> statement-breakpoint
COMMENT ON COLUMN "terms_page_snapshots"."created_at" IS 'class=S0 flags='
--> statement-breakpoint
COMMENT ON COLUMN "terms_page_snapshots"."updated_at" IS 'class=S0 flags='
--> statement-breakpoint
CREATE TRIGGER "terms_page_snapshots_set_updated_at" BEFORE UPDATE ON "terms_page_snapshots" FOR EACH ROW EXECUTE FUNCTION app_set_updated_at()
--> statement-breakpoint
ALTER TABLE "terms_page_snapshots" ENABLE ROW LEVEL SECURITY
--> statement-breakpoint
CREATE POLICY "terms_page_snapshots_definer" ON "terms_page_snapshots" AS PERMISSIVE FOR ALL TO autopilot_migrator USING (true) WITH CHECK (true)
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE ON "terms_page_snapshots" TO autopilot_migrator
--> statement-breakpoint
COMMENT ON COLUMN "terms_review_tasks"."id" IS 'class=S0 flags='
--> statement-breakpoint
COMMENT ON COLUMN "terms_review_tasks"."url" IS 'class=S0 flags='
--> statement-breakpoint
COMMENT ON COLUMN "terms_review_tasks"."kind" IS 'class=S0 flags='
--> statement-breakpoint
COMMENT ON COLUMN "terms_review_tasks"."entries" IS 'class=S0 flags='
--> statement-breakpoint
COMMENT ON COLUMN "terms_review_tasks"."old_hash" IS 'class=S0 flags='
--> statement-breakpoint
COMMENT ON COLUMN "terms_review_tasks"."new_hash" IS 'class=S0 flags='
--> statement-breakpoint
COMMENT ON COLUMN "terms_review_tasks"."opened_at" IS 'class=S0 flags='
--> statement-breakpoint
COMMENT ON COLUMN "terms_review_tasks"."closed_at" IS 'class=S0 flags='
--> statement-breakpoint
COMMENT ON COLUMN "terms_review_tasks"."closed_by" IS 'class=S0 flags='
--> statement-breakpoint
COMMENT ON COLUMN "terms_review_tasks"."note" IS 'class=S1 flags='
--> statement-breakpoint
COMMENT ON COLUMN "terms_review_tasks"."created_at" IS 'class=S0 flags='
--> statement-breakpoint
COMMENT ON COLUMN "terms_review_tasks"."updated_at" IS 'class=S0 flags='
--> statement-breakpoint
CREATE TRIGGER "terms_review_tasks_set_updated_at" BEFORE UPDATE ON "terms_review_tasks" FOR EACH ROW EXECUTE FUNCTION app_set_updated_at()
--> statement-breakpoint
ALTER TABLE "terms_review_tasks" ENABLE ROW LEVEL SECURITY
--> statement-breakpoint
CREATE POLICY "terms_review_tasks_definer" ON "terms_review_tasks" AS PERMISSIVE FOR ALL TO autopilot_migrator USING (true) WITH CHECK (true)
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE ON "terms_review_tasks" TO autopilot_migrator
--> statement-breakpoint
CREATE FUNCTION staff_terms_confirmer(p_staff uuid) RETURNS boolean
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, public
  SET app.auth_lookup = ''
  SET app.billing_lookup = ''
  SET app.gmail_lookup = ''
  SET app.support_user = ''
  SET app.support_scope = ''
  SET app.support_check = ''
  SET app.audio_sweep = ''
  SET app.job_closure = ''
  SET app.llm_budget = ''
  SET app.enrich_demand = ''
  SET app.notify_lookup = ''
  SET app.files_sweep = ''
  SET app.outbox_admin = ''
  SET app.match_fanout = ''
  SET app.ops_metrics = ''
  SET app.email_fingerprint = ''
  SET app.audit_export = ''
  SET app.account_flags = ''
  SET app.posting_clear = ''
  SET app.push_token_claim = ''
  SET app.employer_user_id = ''
  SET app.employer_org_id = ''
  SET app.employer_sign_in = ''
  SET app.send_pilot = ''
AS $$
#variable_conflict use_column
BEGIN
  RETURN EXISTS (SELECT 1 FROM "staff_users" s
                  WHERE s."id" = p_staff AND s."disabled_at" IS NULL AND s."terms_confirmer");
END $$
--> statement-breakpoint
ALTER FUNCTION staff_terms_confirmer(uuid) OWNER TO autopilot_migrator
--> statement-breakpoint
REVOKE ALL ON FUNCTION staff_terms_confirmer(uuid) FROM PUBLIC
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION staff_terms_confirmer(uuid) TO autopilot_support
--> statement-breakpoint
CREATE FUNCTION staff_terms_grant(p_actor uuid, p_target uuid, p_on boolean) RETURNS void
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, public
  SET app.auth_lookup = ''
  SET app.billing_lookup = ''
  SET app.gmail_lookup = ''
  SET app.support_user = ''
  SET app.support_scope = ''
  SET app.support_check = ''
  SET app.audio_sweep = ''
  SET app.job_closure = ''
  SET app.llm_budget = ''
  SET app.enrich_demand = ''
  SET app.notify_lookup = ''
  SET app.files_sweep = ''
  SET app.outbox_admin = ''
  SET app.match_fanout = ''
  SET app.ops_metrics = ''
  SET app.email_fingerprint = ''
  SET app.audit_export = ''
  SET app.account_flags = ''
  SET app.posting_clear = ''
  SET app.push_token_claim = ''
  SET app.employer_user_id = ''
  SET app.employer_org_id = ''
  SET app.employer_sign_in = ''
  SET app.send_pilot = ''
AS $$
BEGIN
  IF p_on IS NULL OR NOT EXISTS (SELECT 1 FROM "staff_users" s WHERE s."id" = p_actor AND s."disabled_at" IS NULL AND s."role" = 'admin') THEN
    RAISE EXCEPTION 'admin staff member required' USING ERRCODE = 'insufficient_privilege';
  END IF;
  UPDATE "staff_users" SET "terms_confirmer" = p_on WHERE "id" = p_target AND "disabled_at" IS NULL;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'unknown or disabled staff member' USING ERRCODE = 'no_data_found';
  END IF;
  PERFORM app_staff_audit(p_actor, 'terms.grant', 'target=' || p_target::text || ' on=' || p_on::text);
END $$
--> statement-breakpoint
ALTER FUNCTION staff_terms_grant(uuid, uuid, boolean) OWNER TO autopilot_migrator
--> statement-breakpoint
REVOKE ALL ON FUNCTION staff_terms_grant(uuid, uuid, boolean) FROM PUBLIC
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION staff_terms_grant(uuid, uuid, boolean) TO autopilot_support
--> statement-breakpoint
CREATE FUNCTION staff_terms_confirm(p_actor uuid, p_system text, p_employer text, p_entry_hash text, p_register_version text, p_capacity text, p_evidence text) RETURNS uuid
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, public
  SET app.auth_lookup = ''
  SET app.billing_lookup = ''
  SET app.gmail_lookup = ''
  SET app.support_user = ''
  SET app.support_scope = ''
  SET app.support_check = ''
  SET app.audio_sweep = ''
  SET app.job_closure = ''
  SET app.llm_budget = ''
  SET app.enrich_demand = ''
  SET app.notify_lookup = ''
  SET app.files_sweep = ''
  SET app.outbox_admin = ''
  SET app.match_fanout = ''
  SET app.ops_metrics = ''
  SET app.email_fingerprint = ''
  SET app.audit_export = ''
  SET app.account_flags = ''
  SET app.posting_clear = ''
  SET app.push_token_claim = ''
  SET app.employer_user_id = ''
  SET app.employer_org_id = ''
  SET app.employer_sign_in = ''
  SET app.send_pilot = ''
AS $$
DECLARE v_id uuid;
BEGIN
  IF NOT EXISTS (SELECT s."id" FROM "staff_users" s
     WHERE s."id" = p_actor AND s."disabled_at" IS NULL AND s."terms_confirmer" AND EXISTS (SELECT 1 FROM "staff_security_keys" k WHERE k."staff_user_id" = s."id" AND k."revoked_at" IS NULL)) THEN
    RAISE EXCEPTION 'a staff member with the terms_confirmer grant and a security key is required' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF p_system IS NULL OR p_system !~ '^[a-z][a-z0-9_]{0,39}$'
     OR (p_employer IS NOT NULL AND p_employer !~ '^[a-z0-9][a-z0-9-]{0,63}$') THEN
    RAISE EXCEPTION 'invalid system or employer' USING ERRCODE = 'invalid_parameter_value';
  END IF;
  INSERT INTO "submission_terms_confirmations" ("system", "employer", "entry_hash", "register_version", "capacity", "confirmed_by", "evidence")
  VALUES (p_system, p_employer, p_entry_hash, p_register_version, p_capacity, p_actor, p_evidence)
  RETURNING "id" INTO v_id;
  PERFORM app_staff_audit(p_actor, 'terms.confirm',
    'id=' || v_id::text || ' system=' || p_system || ' employer=' || coalesce(p_employer, '-') || ' hash=' || left(p_entry_hash, 12) || ' capacity=' || p_capacity);
  RETURN v_id;
END $$
--> statement-breakpoint
ALTER FUNCTION staff_terms_confirm(uuid, text, text, text, text, text, text) OWNER TO autopilot_migrator
--> statement-breakpoint
REVOKE ALL ON FUNCTION staff_terms_confirm(uuid, text, text, text, text, text, text) FROM PUBLIC
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION staff_terms_confirm(uuid, text, text, text, text, text, text) TO autopilot_support
--> statement-breakpoint
CREATE FUNCTION staff_terms_withdraw(p_actor uuid, p_id uuid) RETURNS void
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, public
  SET app.auth_lookup = ''
  SET app.billing_lookup = ''
  SET app.gmail_lookup = ''
  SET app.support_user = ''
  SET app.support_scope = ''
  SET app.support_check = ''
  SET app.audio_sweep = ''
  SET app.job_closure = ''
  SET app.llm_budget = ''
  SET app.enrich_demand = ''
  SET app.notify_lookup = ''
  SET app.files_sweep = ''
  SET app.outbox_admin = ''
  SET app.match_fanout = ''
  SET app.ops_metrics = ''
  SET app.email_fingerprint = ''
  SET app.audit_export = ''
  SET app.account_flags = ''
  SET app.posting_clear = ''
  SET app.push_token_claim = ''
  SET app.employer_user_id = ''
  SET app.employer_org_id = ''
  SET app.employer_sign_in = ''
  SET app.send_pilot = ''
AS $$
BEGIN
  IF NOT EXISTS (SELECT s."id" FROM "staff_users" s
     WHERE s."id" = p_actor AND s."disabled_at" IS NULL AND (s."terms_confirmer" OR s."role" = 'admin') AND EXISTS (SELECT 1 FROM "staff_security_keys" k WHERE k."staff_user_id" = s."id" AND k."revoked_at" IS NULL)) THEN
    RAISE EXCEPTION 'a confirmer or an admin with a security key is required' USING ERRCODE = 'insufficient_privilege';
  END IF;
  UPDATE "submission_terms_confirmations" SET "withdrawn_at" = now(), "withdrawn_by" = p_actor
   WHERE "id" = p_id AND "withdrawn_at" IS NULL;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'no active confirmation with that id' USING ERRCODE = 'no_data_found';
  END IF;
  PERFORM app_staff_audit(p_actor, 'terms.withdraw', 'id=' || p_id::text);
END $$
--> statement-breakpoint
ALTER FUNCTION staff_terms_withdraw(uuid, uuid) OWNER TO autopilot_migrator
--> statement-breakpoint
REVOKE ALL ON FUNCTION staff_terms_withdraw(uuid, uuid) FROM PUBLIC
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION staff_terms_withdraw(uuid, uuid) TO autopilot_support
--> statement-breakpoint
CREATE FUNCTION staff_terms_confirmations(p_actor uuid) RETURNS TABLE (id uuid, system text, employer text, entry_hash text, register_version text, capacity text, confirmed_by uuid, confirmed_by_email text, evidence text, created_at timestamptz, withdrawn_at timestamptz)
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, public
  SET app.auth_lookup = ''
  SET app.billing_lookup = ''
  SET app.gmail_lookup = ''
  SET app.support_user = ''
  SET app.support_scope = ''
  SET app.support_check = ''
  SET app.audio_sweep = ''
  SET app.job_closure = ''
  SET app.llm_budget = ''
  SET app.enrich_demand = ''
  SET app.notify_lookup = ''
  SET app.files_sweep = ''
  SET app.outbox_admin = ''
  SET app.match_fanout = ''
  SET app.ops_metrics = ''
  SET app.email_fingerprint = ''
  SET app.audit_export = ''
  SET app.account_flags = ''
  SET app.posting_clear = ''
  SET app.push_token_claim = ''
  SET app.employer_user_id = ''
  SET app.employer_org_id = ''
  SET app.employer_sign_in = ''
  SET app.send_pilot = ''
AS $$
#variable_conflict use_column
BEGIN
  IF NOT EXISTS (SELECT s."id" FROM "staff_users" s
     WHERE s."id" = p_actor AND s."disabled_at" IS NULL AND (s."terms_confirmer" OR s."role" = 'admin')) THEN
    RAISE EXCEPTION 'a confirmer or an admin is required' USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN QUERY
  SELECT c."id", c."system", c."employer", c."entry_hash", c."register_version", c."capacity", c."confirmed_by",
         u."email", c."evidence", c."created_at", c."withdrawn_at"
    FROM "submission_terms_confirmations" c JOIN "staff_users" u ON u."id" = c."confirmed_by"
   ORDER BY c."created_at" DESC, c."id" LIMIT 500;
END $$
--> statement-breakpoint
ALTER FUNCTION staff_terms_confirmations(uuid) OWNER TO autopilot_migrator
--> statement-breakpoint
REVOKE ALL ON FUNCTION staff_terms_confirmations(uuid) FROM PUBLIC
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION staff_terms_confirmations(uuid) TO autopilot_support
--> statement-breakpoint
CREATE FUNCTION terms_active_confirmations() RETURNS TABLE (system text, employer text, entry_hash text, capacity text, confirmed_by uuid)
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, public
  SET app.auth_lookup = ''
  SET app.billing_lookup = ''
  SET app.gmail_lookup = ''
  SET app.support_user = ''
  SET app.support_scope = ''
  SET app.support_check = ''
  SET app.audio_sweep = ''
  SET app.job_closure = ''
  SET app.llm_budget = ''
  SET app.enrich_demand = ''
  SET app.notify_lookup = ''
  SET app.files_sweep = ''
  SET app.outbox_admin = ''
  SET app.match_fanout = ''
  SET app.ops_metrics = ''
  SET app.email_fingerprint = ''
  SET app.audit_export = ''
  SET app.account_flags = ''
  SET app.posting_clear = ''
  SET app.push_token_claim = ''
  SET app.employer_user_id = ''
  SET app.employer_org_id = ''
  SET app.employer_sign_in = ''
  SET app.send_pilot = ''
AS $$
#variable_conflict use_column
BEGIN
  -- A confirmation counts only while it is not withdrawn and its confirmer is still active and still
  -- holds terms_confirmer (watchdog note, T-953 part 2). Anything else is no confirmation: one click.
  RETURN QUERY
  SELECT c."system", c."employer", c."entry_hash", c."capacity", c."confirmed_by"
    FROM "submission_terms_confirmations" c JOIN "staff_users" u ON u."id" = c."confirmed_by"
   WHERE c."withdrawn_at" IS NULL AND u."disabled_at" IS NULL AND u."terms_confirmer"
   ORDER BY c."system", c."employer" NULLS FIRST, c."entry_hash";
END $$
--> statement-breakpoint
ALTER FUNCTION terms_active_confirmations() OWNER TO autopilot_migrator
--> statement-breakpoint
REVOKE ALL ON FUNCTION terms_active_confirmations() FROM PUBLIC
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION terms_active_confirmations() TO autopilot_app
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION terms_active_confirmations() TO autopilot_worker
