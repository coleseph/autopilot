-- T-754 part 2 (docs/design/T-754.md section 5, D14, D15, ADR-0040): who may be filled for on a hiring
-- system where the person sends. Expand only.
--
--   * submission_terms_confirmations.subject: `send` (default, every row so far) or `fill`. The readers
--     of T-953 now return `send` rows only, so a confirmation about filling is never read as one about
--     sending. Fill confirmations have their own writer and reader. Nothing in a migration, seed or
--     fixture inserts a confirmation.
--   * fill_switches: one row per system, seeded at `nobody`. No role reads or writes it directly. The
--     values route asks app_fill_switch_allows(); a missing row, an error or an unknown system is no.
--     It is not a row of send_routes: no fill switch can be read as permission to send.
--   * fill_pilot_results: the result of filling on our own vendor account (design section 9).
--     Append-only; only a definer writes it.
--   * Opening a switch needs, in the same call: a live `fill` confirmation of the named register
--     entry by the capacity the audience needs (counsel for everyone and always for Workday, Taleo,
--     Oracle Recruiting and iCIMS), a passed own-account result recorded after the last close, and for
--     everyone a deployed commit. The register's verdict and re-read date are code and are checked
--     by setFillSwitch before this call (packages/db/src/fill-switches.ts).
--   * A switch remembers the pilot owner it was opened under. After a change of owner it allows nobody
--     until staff set it again.
--   * Closing is narrow only and audited, by staff or by the monitor (`system:fill_monitor`).
ALTER TABLE "submission_terms_confirmations" ADD COLUMN "subject" text DEFAULT 'send' NOT NULL;
--> statement-breakpoint
ALTER TABLE "submission_terms_confirmations" ADD CONSTRAINT "submission_terms_confirmations_subject_ck" CHECK ("subject" in ('send', 'fill'));
--> statement-breakpoint
COMMENT ON COLUMN "submission_terms_confirmations"."subject" IS 'class=S0 flags=';
--> statement-breakpoint
CREATE TABLE "fill_switches" (
	"system" text NOT NULL,
	"audience" text DEFAULT 'nobody' NOT NULL,
	"entry_hash" text,
	"pilot_user_id" uuid,
	"closed_reason" text,
	"closed_at" timestamp with time zone,
	"changed_at" timestamp with time zone DEFAULT now() NOT NULL,
	"changed_by" text DEFAULT 'migration' NOT NULL,
	"trace_id" text,
	CONSTRAINT "fill_switches_pk" PRIMARY KEY ("system"),
	CONSTRAINT "fill_switches_system_ck" CHECK ("system" in ('smartrecruiters', 'workable', 'paylocity', 'workday', 'taleo', 'oracle_recruiting', 'icims')),
	CONSTRAINT "fill_switches_audience_ck" CHECK ("audience" in ('nobody', 'owner', 'everyone')),
	CONSTRAINT "fill_switches_entry_ck" CHECK (("audience" = 'nobody') = ("entry_hash" IS NULL) AND ("entry_hash" IS NULL OR "entry_hash" ~ '^[0-9a-f]{64}$')),
	CONSTRAINT "fill_switches_pilot_ck" CHECK (("audience" = 'nobody') = ("pilot_user_id" IS NULL)),
	CONSTRAINT "fill_switches_closed_reason_ck" CHECK ("closed_reason" IS NULL OR "closed_reason" in ('block_page', 'tool_tagged', 'checks_owner', 'checks_everyone_day', 'checks_everyone_week', 'terms', 'owner_changed', 'operator'))
);
--> statement-breakpoint
INSERT INTO "fill_switches" ("system") SELECT s FROM unnest(ARRAY['smartrecruiters', 'workable', 'paylocity', 'workday', 'taleo', 'oracle_recruiting', 'icims']) s;
--> statement-breakpoint
CREATE TABLE "fill_pilot_results" (
	"id" uuid PRIMARY KEY DEFAULT uuid_generate_v7() NOT NULL,
	"system" text NOT NULL,
	"result" text NOT NULL,
	"recorded_by" text NOT NULL,
	"trace_id" text NOT NULL,
	"recorded_at" timestamp with time zone DEFAULT clock_timestamp() NOT NULL,
	CONSTRAINT "fill_pilot_results_system_ck" CHECK ("system" in ('smartrecruiters', 'workable', 'paylocity', 'workday', 'taleo', 'oracle_recruiting', 'icims')),
	CONSTRAINT "fill_pilot_results_result_ck" CHECK ("result" in ('passed', 'blocked', 'tagged', 'unclear'))
);
--> statement-breakpoint
CREATE INDEX "fill_pilot_results_system_idx" ON "fill_pilot_results" USING btree ("system", "recorded_at");
--> statement-breakpoint
COMMENT ON COLUMN "fill_switches"."system" IS 'class=S0 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "fill_switches"."audience" IS 'class=S0 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "fill_switches"."entry_hash" IS 'class=S0 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "fill_switches"."pilot_user_id" IS 'class=S1 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "fill_switches"."closed_reason" IS 'class=S0 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "fill_switches"."closed_at" IS 'class=S0 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "fill_switches"."changed_at" IS 'class=S0 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "fill_switches"."changed_by" IS 'class=S1 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "fill_switches"."trace_id" IS 'class=S1 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "fill_pilot_results"."id" IS 'class=S0 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "fill_pilot_results"."system" IS 'class=S0 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "fill_pilot_results"."result" IS 'class=S0 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "fill_pilot_results"."recorded_by" IS 'class=S1 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "fill_pilot_results"."trace_id" IS 'class=S1 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "fill_pilot_results"."recorded_at" IS 'class=S0 flags=';
--> statement-breakpoint
CREATE TRIGGER "fill_pilot_results_append_only" BEFORE UPDATE OR DELETE ON "fill_pilot_results" FOR EACH ROW EXECUTE FUNCTION app_send_pilot_append_only();
--> statement-breakpoint
-- No role but the definers' owner touches these tables. RLS is on and forced; the only policy is the owner's.
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['fill_switches', 'fill_pilot_results']
  LOOP
    EXECUTE format('REVOKE ALL ON %I FROM PUBLIC', t);
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('GRANT SELECT, INSERT, UPDATE ON %I TO autopilot_migrator', t);
    EXECUTE format('CREATE POLICY %I ON %I FOR ALL TO autopilot_migrator USING (true) WITH CHECK (true)', t || '_definers', t);
  END LOOP;
END $$;
--> statement-breakpoint
CREATE POLICY "audit_events_fill_switch_insert" ON "audit_events" FOR INSERT TO autopilot_migrator
  WITH CHECK ("user_id" IS NULL AND ("actor" LIKE 'support:%' OR "actor" = 'system:fill_monitor')
    AND "action" IN ('fill.switch_changed', 'fill.switch_closed', 'fill.pilot_recorded'));
--> statement-breakpoint
CREATE FUNCTION app_fill_check_system(p_system text) RETURNS void
  LANGUAGE plpgsql IMMUTABLE SET search_path = pg_catalog, public AS $$
BEGIN
  IF p_system IS NULL OR p_system NOT IN ('smartrecruiters', 'workable', 'paylocity', 'workday', 'taleo', 'oracle_recruiting', 'icims') THEN
    RAISE EXCEPTION 'unknown person-sends system' USING ERRCODE = 'invalid_parameter_value';
  END IF;
END $$;
--> statement-breakpoint
-- The T-953 readers, now for `send` rows only. Same signatures, same grants.
CREATE OR REPLACE FUNCTION terms_active_confirmations() RETURNS TABLE (system text, employer text, entry_hash text, capacity text, confirmed_by uuid)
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
  SET app.send_health = ''
  SET app.crawl_demand = ''
  SET app.detail_request = ''
  SET app.invite_redeem = ''
  SET app.job_archive = ''
  SET app.drafted_recovery = ''
  SET app.employer_claims = ''
AS $$
#variable_conflict use_column
BEGIN
  RETURN QUERY
  SELECT c."system", c."employer", c."entry_hash", c."capacity", c."confirmed_by"
    FROM "submission_terms_confirmations" c JOIN "staff_users" u ON u."id" = c."confirmed_by"
   WHERE c."subject" = 'send' AND c."withdrawn_at" IS NULL AND u."disabled_at" IS NULL AND u."terms_confirmer"
   ORDER BY c."system", c."employer" NULLS FIRST, c."entry_hash";
END $$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION staff_terms_effective(p_actor uuid) RETURNS TABLE (system text, employer text, entry_hash text, capacity text, confirmed_by uuid)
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
  SET app.send_health = ''
  SET app.crawl_demand = ''
  SET app.detail_request = ''
  SET app.invite_redeem = ''
  SET app.job_archive = ''
  SET app.drafted_recovery = ''
  SET app.employer_claims = ''
AS $$
#variable_conflict use_column
BEGIN
  IF NOT EXISTS (SELECT s."id" FROM "staff_users" s
     WHERE s."id" = p_actor AND s."disabled_at" IS NULL AND (s."terms_confirmer" OR s."role" = 'admin')) THEN
    RAISE EXCEPTION 'a confirmer or an admin is required' USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN QUERY
  SELECT c."system", c."employer", c."entry_hash", c."capacity", c."confirmed_by"
    FROM "submission_terms_confirmations" c JOIN "staff_users" u ON u."id" = c."confirmed_by"
   WHERE c."subject" = 'send' AND c."withdrawn_at" IS NULL AND u."disabled_at" IS NULL AND u."terms_confirmer"
   ORDER BY c."system", c."employer" NULLS FIRST, c."entry_hash";
END $$;
--> statement-breakpoint
-- A confirmation of a fill entry. One live confirmation per entry, as for sending: counsel's takes the
-- place of the owner's (withdraw, then confirm) and serves both audiences. Only the admin console calls it; a build session cannot (T-953 condition 2).
CREATE FUNCTION staff_fill_terms_confirm(p_actor uuid, p_system text, p_entry_hash text, p_register_version text, p_capacity text, p_evidence text)
  RETURNS uuid
  LANGUAGE plpgsql SECURITY DEFINER VOLATILE PARALLEL UNSAFE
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
  SET app.send_health = ''
  SET app.crawl_demand = ''
  SET app.detail_request = ''
  SET app.invite_redeem = ''
  SET app.job_archive = ''
  SET app.drafted_recovery = ''
  SET app.employer_claims = ''
AS $$
#variable_conflict use_column
DECLARE v_id uuid;
BEGIN
  IF NOT EXISTS (SELECT s."id" FROM "staff_users" s
     WHERE s."id" = p_actor AND s."disabled_at" IS NULL AND s."terms_confirmer" AND EXISTS (SELECT 1 FROM "staff_security_keys" k WHERE k."staff_user_id" = s."id" AND k."revoked_at" IS NULL)) THEN
    RAISE EXCEPTION 'a staff member with the terms_confirmer grant and a security key is required' USING ERRCODE = 'insufficient_privilege';
  END IF;
  PERFORM app_fill_check_system(p_system);
  IF p_register_version IS NULL OR p_register_version !~ '^fill-terms-v[0-9]+$' THEN
    RAISE EXCEPTION 'not a fill register version' USING ERRCODE = 'invalid_parameter_value';
  END IF;
  INSERT INTO "submission_terms_confirmations" ("subject", "system", "employer", "entry_hash", "register_version", "capacity", "confirmed_by", "evidence")
  VALUES ('fill', p_system, NULL, p_entry_hash, p_register_version, p_capacity, p_actor, p_evidence)
  RETURNING "id" INTO v_id;
  PERFORM app_staff_audit(p_actor, 'terms.confirm',
    'id=' || v_id::text || ' subject=fill system=' || p_system || ' hash=' || left(p_entry_hash, 12) || ' capacity=' || p_capacity);
  RETURN v_id;
END $$;
--> statement-breakpoint
CREATE FUNCTION terms_active_fill_confirmations()
  RETURNS TABLE (system text, entry_hash text, capacity text, confirmed_by uuid)
  LANGUAGE plpgsql SECURITY DEFINER VOLATILE PARALLEL UNSAFE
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
  SET app.send_health = ''
  SET app.crawl_demand = ''
  SET app.detail_request = ''
  SET app.invite_redeem = ''
  SET app.job_archive = ''
  SET app.drafted_recovery = ''
  SET app.employer_claims = ''
AS $$
#variable_conflict use_column
BEGIN
  -- Counts only while it is not withdrawn and its confirmer is still active and still holds the grant.
  RETURN QUERY
  SELECT c."system", c."entry_hash", c."capacity", c."confirmed_by"
    FROM "submission_terms_confirmations" c JOIN "staff_users" u ON u."id" = c."confirmed_by"
   WHERE c."subject" = 'fill' AND c."withdrawn_at" IS NULL AND u."disabled_at" IS NULL AND u."terms_confirmer"
   ORDER BY c."system", c."entry_hash";
END $$;
--> statement-breakpoint
CREATE FUNCTION app_record_fill_pilot(p_system text, p_result text, p_staff uuid, p_trace text)
  RETURNS void
  LANGUAGE plpgsql SECURITY DEFINER VOLATILE PARALLEL UNSAFE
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
  SET app.send_health = ''
  SET app.crawl_demand = ''
  SET app.detail_request = ''
  SET app.invite_redeem = ''
  SET app.job_archive = ''
  SET app.drafted_recovery = ''
  SET app.employer_claims = ''
AS $$
#variable_conflict use_column
BEGIN
  PERFORM app_send_check_ops(p_staff, p_trace);
  PERFORM app_fill_check_system(p_system);
  IF p_result IS NULL OR p_result NOT IN ('passed', 'blocked', 'tagged', 'unclear') THEN
    RAISE EXCEPTION 'unknown result' USING ERRCODE = 'invalid_parameter_value';
  END IF;
  INSERT INTO "fill_pilot_results" ("system", "result", "recorded_by", "trace_id")
    VALUES (p_system, p_result, 'support:' || p_staff::text, p_trace);
  INSERT INTO "audit_events" ("user_id", "actor", "action", "target_type", "target_id", "reason", "trace_id")
    VALUES (NULL, 'support:' || p_staff::text, 'fill.pilot_recorded', 'fill_switch', p_system, p_result, p_trace);
END $$;
--> statement-breakpoint
-- True when the newest own-account result for the system is `passed` and was recorded after its last close.
CREATE FUNCTION fill_pilot_passed(p_system text)
  RETURNS boolean
  LANGUAGE plpgsql SECURITY DEFINER STABLE PARALLEL UNSAFE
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
  SET app.send_health = ''
  SET app.crawl_demand = ''
  SET app.detail_request = ''
  SET app.invite_redeem = ''
  SET app.job_archive = ''
  SET app.drafted_recovery = ''
  SET app.employer_claims = ''
AS $$
#variable_conflict use_column
DECLARE
  v_closed timestamptz;
  v_result text;
BEGIN
  SELECT "closed_at" INTO v_closed FROM "fill_switches" WHERE "system" = p_system;
  SELECT "result" INTO v_result FROM "fill_pilot_results"
   WHERE "system" = p_system AND (v_closed IS NULL OR "recorded_at" > v_closed)
   ORDER BY "recorded_at" DESC, "id" DESC LIMIT 1;
  RETURN coalesce(v_result = 'passed', false);
END $$;
--> statement-breakpoint
CREATE FUNCTION app_set_fill_switch(p_system text, p_audience text, p_entry_hash text, p_staff uuid, p_trace text)
  RETURNS void
  LANGUAGE plpgsql SECURITY DEFINER VOLATILE PARALLEL UNSAFE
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
  SET app.send_health = ''
  SET app.crawl_demand = ''
  SET app.detail_request = ''
  SET app.invite_redeem = ''
  SET app.job_archive = ''
  SET app.drafted_recovery = ''
  SET app.employer_claims = ''
AS $$
#variable_conflict use_column
DECLARE
  v_old "fill_switches"%ROWTYPE;
  v_rank_old integer;
  v_rank_new integer;
  v_counsel boolean;
BEGIN
  PERFORM app_send_check_ops(p_staff, p_trace);
  PERFORM app_fill_check_system(p_system);
  IF p_audience IS NULL OR p_audience NOT IN ('nobody', 'owner', 'everyone') THEN
    RAISE EXCEPTION 'unknown audience' USING ERRCODE = 'invalid_parameter_value';
  END IF;
  SELECT * INTO v_old FROM "fill_switches" WHERE "system" = p_system FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'no switch for %', p_system USING ERRCODE = 'check_violation';
  END IF;
  v_rank_old := array_position(ARRAY['nobody', 'owner', 'everyone'], v_old."audience");
  v_rank_new := array_position(ARRAY['nobody', 'owner', 'everyone'], p_audience);
  IF p_audience <> 'nobody' THEN
    IF p_entry_hash IS NULL OR p_entry_hash !~ '^[0-9a-f]{64}$' THEN
      RAISE EXCEPTION 'the register entry hash is required' USING ERRCODE = 'invalid_parameter_value';
    END IF;
    IF NOT EXISTS (SELECT 1 FROM "send_pilot_owner") THEN
      RAISE EXCEPTION 'no pilot owner is set' USING ERRCODE = 'check_violation';
    END IF;
    -- Counsel for everyone, and always for the four systems of ADR-0040; else the owner is enough.
    v_counsel := p_audience = 'everyone' OR p_system IN ('workday', 'taleo', 'oracle_recruiting', 'icims');
    IF NOT EXISTS (
      SELECT 1 FROM "submission_terms_confirmations" c JOIN "staff_users" u ON u."id" = c."confirmed_by"
       WHERE c."subject" = 'fill' AND c."system" = p_system AND c."entry_hash" = p_entry_hash
         AND c."withdrawn_at" IS NULL AND u."disabled_at" IS NULL AND u."terms_confirmer"
         AND (c."capacity" = 'counsel' OR NOT v_counsel)) THEN
      RAISE EXCEPTION 'no live confirmation of the fill terms for % by the capacity needed', p_system USING ERRCODE = 'check_violation';
    END IF;
    IF NOT fill_pilot_passed(p_system) THEN
      RAISE EXCEPTION 'no passed own-account result for % since its last close', p_system USING ERRCODE = 'check_violation';
    END IF;
    IF p_audience = 'everyone' AND NOT EXISTS (SELECT 1 FROM "deploy_state") THEN
      RAISE EXCEPTION 'the deployed commit is not known' USING ERRCODE = 'check_violation';
    END IF;
  END IF;
  UPDATE "fill_switches"
     SET "audience" = p_audience, "entry_hash" = CASE WHEN p_audience = 'nobody' THEN NULL ELSE p_entry_hash END,
         "pilot_user_id" = CASE WHEN p_audience = 'nobody' THEN NULL ELSE (SELECT o."pilot_user_id" FROM "send_pilot_owner" o) END,
         "changed_at" = now(), "changed_by" = 'support:' || p_staff::text, "trace_id" = p_trace
   WHERE "system" = p_system;
  INSERT INTO "audit_events" ("user_id", "actor", "action", "target_type", "target_id", "reason", "trace_id")
    VALUES (NULL, 'support:' || p_staff::text, 'fill.switch_changed', 'fill_switch', p_system || '=' || p_audience,
            CASE WHEN v_rank_new > v_rank_old THEN 'widen' ELSE 'narrow' END, p_trace);
END $$;
--> statement-breakpoint
-- Narrow only. Own-account results recorded before this moment no longer count toward a re-opening.
CREATE FUNCTION app_close_fill_switch(p_system text, p_reason text, p_actor text, p_trace text)
  RETURNS void
  LANGUAGE plpgsql SECURITY DEFINER VOLATILE PARALLEL UNSAFE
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
  SET app.send_health = ''
  SET app.crawl_demand = ''
  SET app.detail_request = ''
  SET app.invite_redeem = ''
  SET app.job_archive = ''
  SET app.drafted_recovery = ''
  SET app.employer_claims = ''
AS $$
#variable_conflict use_column
BEGIN
  PERFORM app_fill_check_system(p_system);
  IF p_reason IS NULL OR p_reason NOT IN ('block_page', 'tool_tagged', 'checks_owner', 'checks_everyone_day', 'checks_everyone_week', 'terms', 'owner_changed', 'operator') THEN
    RAISE EXCEPTION 'unknown close reason' USING ERRCODE = 'invalid_parameter_value';
  END IF;
  IF p_actor IS NULL OR p_actor !~ '^(system:fill_monitor|support:[0-9a-f-]{36})$' THEN
    RAISE EXCEPTION 'invalid actor' USING ERRCODE = 'invalid_parameter_value';
  END IF;
  IF p_trace IS NULL OR p_trace !~ '^[A-Za-z0-9:._-]{1,128}$' THEN
    RAISE EXCEPTION 'invalid trace id' USING ERRCODE = 'invalid_parameter_value';
  END IF;
  UPDATE "fill_switches"
     SET "audience" = 'nobody', "entry_hash" = NULL, "pilot_user_id" = NULL, "closed_reason" = p_reason, "closed_at" = clock_timestamp(),
         "changed_at" = now(), "changed_by" = p_actor, "trace_id" = p_trace
   WHERE "system" = p_system;
  INSERT INTO "audit_events" ("user_id", "actor", "action", "target_type", "target_id", "reason", "trace_id")
    VALUES (NULL, p_actor, 'fill.switch_closed', 'fill_switch', p_system || '=nobody', p_reason, p_trace);
END $$;
--> statement-breakpoint
-- May the signed-in user be filled for on this system now, and on which register entry? No row: no. The caller
-- must still resolve the terms for that entry; a switch is never the only yes.
CREATE FUNCTION app_fill_switch_allows(p_system text)
  RETURNS TABLE (allowed boolean, audience text, entry_hash text)
  LANGUAGE plpgsql SECURITY DEFINER STABLE PARALLEL UNSAFE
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
  SET app.send_health = ''
  SET app.crawl_demand = ''
  SET app.detail_request = ''
  SET app.invite_redeem = ''
  SET app.job_archive = ''
  SET app.drafted_recovery = ''
  SET app.employer_claims = ''
AS $$
#variable_conflict use_column
BEGIN
  RETURN QUERY
  -- The owner the switch was opened under must still be the owner: after a change of owner a switch
  -- allows nobody until staff set it again.
  SELECT (EXISTS (SELECT 1 FROM "send_pilot_owner" o WHERE o."pilot_user_id" = s."pilot_user_id")
          AND app_current_user_id() IS NOT NULL
          AND (s."audience" = 'everyone' OR (s."audience" = 'owner' AND app_current_user_id() = s."pilot_user_id"))) AS allowed,
         s."audience", s."entry_hash"
    FROM "fill_switches" s
   WHERE s."system" = p_system AND s."audience" <> 'nobody';
END $$;
--> statement-breakpoint
-- For the admin page: every switch, read only.
CREATE FUNCTION app_fill_switches(p_staff uuid, p_trace text)
  RETURNS TABLE (system text, audience text, closed_reason text, closed_at timestamptz, changed_at timestamptz, changed_by text, pilot_passed boolean)
  LANGUAGE plpgsql SECURITY DEFINER STABLE PARALLEL UNSAFE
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
  SET app.send_health = ''
  SET app.crawl_demand = ''
  SET app.detail_request = ''
  SET app.invite_redeem = ''
  SET app.job_archive = ''
  SET app.drafted_recovery = ''
  SET app.employer_claims = ''
AS $$
#variable_conflict use_column
BEGIN
  PERFORM app_send_check_ops(p_staff, p_trace);
  RETURN QUERY
  SELECT s."system", s."audience", s."closed_reason", s."closed_at", s."changed_at", s."changed_by",
         fill_pilot_passed(s."system")
    FROM "fill_switches" s ORDER BY s."system";
END $$;
--> statement-breakpoint
-- The same list for the support console's terms page: a confirmer or an admin, read only.
CREATE FUNCTION staff_fill_switches(p_actor uuid)
  RETURNS TABLE (system text, audience text, closed_reason text, closed_at timestamptz, changed_at timestamptz, changed_by text, pilot_passed boolean)
  LANGUAGE plpgsql SECURITY DEFINER STABLE PARALLEL UNSAFE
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
  SET app.send_health = ''
  SET app.crawl_demand = ''
  SET app.detail_request = ''
  SET app.invite_redeem = ''
  SET app.job_archive = ''
  SET app.drafted_recovery = ''
  SET app.employer_claims = ''
AS $$
#variable_conflict use_column
BEGIN
  IF NOT EXISTS (SELECT u."id" FROM "staff_users" u
     WHERE u."id" = p_actor AND u."disabled_at" IS NULL AND (u."terms_confirmer" OR u."role" = 'admin')) THEN
    RAISE EXCEPTION 'a confirmer or an admin is required' USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN QUERY
  SELECT s."system", s."audience", s."closed_reason", s."closed_at", s."changed_at", s."changed_by",
         fill_pilot_passed(s."system")
    FROM "fill_switches" s ORDER BY s."system";
END $$;
--> statement-breakpoint
DO $$
DECLARE f text;
BEGIN
  FOREACH f IN ARRAY ARRAY['staff_fill_terms_confirm(uuid, text, text, text, text, text)', 'terms_active_fill_confirmations()', 'app_record_fill_pilot(text, text, uuid, text)', 'fill_pilot_passed(text)', 'app_set_fill_switch(text, text, text, uuid, text)', 'app_close_fill_switch(text, text, text, text)', 'app_fill_switch_allows(text)', 'app_fill_switches(uuid, text)', 'staff_fill_switches(uuid)', 'app_fill_check_system(text)']
  LOOP
    EXECUTE format('ALTER FUNCTION %s OWNER TO autopilot_migrator', f);
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC', f);
  END LOOP;
END $$;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION staff_fill_terms_confirm(uuid, text, text, text, text, text) TO autopilot_support;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION terms_active_fill_confirmations() TO autopilot_app, autopilot_ops;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app_record_fill_pilot(text, text, uuid, text) TO autopilot_ops;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION fill_pilot_passed(text) TO autopilot_ops;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app_set_fill_switch(text, text, text, uuid, text) TO autopilot_ops;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app_close_fill_switch(text, text, text, text) TO autopilot_ops, autopilot_worker;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app_fill_switch_allows(text) TO autopilot_app;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app_fill_switches(uuid, text) TO autopilot_ops;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION staff_fill_switches(uuid) TO autopilot_support;
