-- T-836 part 1c (docs/design/T-835.md 3.2): a student organisation is verified by an affiliation to a
-- verified school organisation, confirmed by an owner of the school.
--   * org_affiliations: student_org_id, and either school_org_id (a school on Autopilot) or school_name (a
--     school that is not; staff confirm that one from the school's public list, a later part).
--   * Three definers: request (owner of a student organisation), confirm (owner of the school organisation;
--     turns the student organisation `verified` in the same transaction), end (owner of either side; a
--     confirmed affiliation that ends turns the student organisation `lapsed`).
--   * An affiliation lasts 12 months (ends_at); the sweep that ends expired ones is a later part.
CREATE TABLE "org_affiliations" (
	"id" uuid PRIMARY KEY DEFAULT uuid_generate_v7() NOT NULL,
	"student_org_id" uuid NOT NULL,
	"school_org_id" uuid,
	"school_name" text,
	"state" text DEFAULT 'requested' NOT NULL,
	"requested_by" uuid NOT NULL,
	"confirmed_by" uuid,
	"confirmed_at" timestamp with time zone,
	"ends_at" timestamp with time zone,
	"ended_at" timestamp with time zone,
	"end_reason" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "org_affiliations_state_ck" CHECK ("state" IN ('requested', 'confirmed', 'ended')),
	CONSTRAINT "org_affiliations_school_ck" CHECK (("school_org_id" IS NOT NULL) <> ("school_name" IS NOT NULL)),
	CONSTRAINT "org_affiliations_name_ck" CHECK ("school_name" IS NULL OR length(btrim("school_name")) BETWEEN 1 AND 200),
	CONSTRAINT "org_affiliations_reason_ck" CHECK ("end_reason" IS NULL OR "end_reason" ~ '^[a-z_]{1,40}$'),
	CONSTRAINT "org_affiliations_self_ck" CHECK ("school_org_id" IS NULL OR "school_org_id" <> "student_org_id")
);
--> statement-breakpoint
ALTER TABLE "org_affiliations" ADD CONSTRAINT "org_affiliations_student_org_id_employer_orgs_id_fk" FOREIGN KEY ("student_org_id") REFERENCES "public"."employer_orgs"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "org_affiliations" ADD CONSTRAINT "org_affiliations_school_org_id_employer_orgs_id_fk" FOREIGN KEY ("school_org_id") REFERENCES "public"."employer_orgs"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "org_affiliations" ADD CONSTRAINT "org_affiliations_requested_by_employer_users_id_fk" FOREIGN KEY ("requested_by") REFERENCES "public"."employer_users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "org_affiliations" ADD CONSTRAINT "org_affiliations_confirmed_by_employer_users_id_fk" FOREIGN KEY ("confirmed_by") REFERENCES "public"."employer_users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "org_affiliations_live_key" ON "org_affiliations" USING btree ("student_org_id") WHERE state IN ('requested', 'confirmed');--> statement-breakpoint
CREATE INDEX "org_affiliations_student_idx" ON "org_affiliations" USING btree ("student_org_id");--> statement-breakpoint
CREATE INDEX "org_affiliations_school_idx" ON "org_affiliations" USING btree ("school_org_id", "state");--> statement-breakpoint
CREATE INDEX "org_affiliations_requested_by_idx" ON "org_affiliations" USING btree ("requested_by");--> statement-breakpoint
CREATE INDEX "org_affiliations_confirmed_by_idx" ON "org_affiliations" USING btree ("confirmed_by");--> statement-breakpoint
CREATE TRIGGER "org_affiliations_set_updated_at" BEFORE UPDATE ON "org_affiliations" FOR EACH ROW EXECUTE FUNCTION app_set_updated_at();--> statement-breakpoint
-- Employer side: RLS in the same migration. Either organisation of the pair reads the row; the definers write it.
ALTER TABLE "org_affiliations" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "org_affiliations" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
GRANT SELECT ON "org_affiliations" TO autopilot_employer;--> statement-breakpoint
CREATE POLICY "org_affiliations_employer" ON "org_affiliations" AS PERMISSIVE FOR SELECT TO autopilot_employer USING (student_org_id = app_current_employer_org() OR school_org_id = app_current_employer_org());--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE ON "org_affiliations" TO autopilot_migrator;--> statement-breakpoint
CREATE POLICY "org_affiliations_definer" ON "org_affiliations" AS PERMISSIVE FOR ALL TO autopilot_migrator USING (student_org_id = app_current_employer_org() OR school_org_id = app_current_employer_org()) WITH CHECK (student_org_id = app_current_employer_org() OR school_org_id = app_current_employer_org());--> statement-breakpoint
-- The school's owner turns the student organisation verified (and lapsed when the affiliation ends): only for a
-- student organisation whose live affiliation names the caller's own organisation.
CREATE POLICY "employer_orgs_definer_affiliation" ON "employer_orgs" AS PERMISSIVE FOR ALL TO autopilot_migrator
  USING (EXISTS (SELECT 1 FROM org_affiliations a WHERE a.student_org_id = employer_orgs.id AND a.school_org_id = app_current_employer_org() AND a.state IN ('requested', 'confirmed')))
  WITH CHECK (EXISTS (SELECT 1 FROM org_affiliations a WHERE a.student_org_id = employer_orgs.id AND a.school_org_id = app_current_employer_org() AND a.state IN ('requested', 'confirmed')));
--> statement-breakpoint
-- A student organisation's request checks that the named school is a verified school organisation: a read of
-- that one fact, for a function that runs for an employer (a candidate definer has the employer settings pinned empty).
CREATE POLICY "employer_orgs_definer_school_read" ON "employer_orgs" AS PERMISSIVE FOR SELECT TO autopilot_migrator
  USING (kind = 'school' AND verification_status = 'verified' AND app_current_employer_org() IS NOT NULL);
--> statement-breakpoint
CREATE FUNCTION employer_affiliation_request(p_school_org uuid, p_school_name text, p_trace text) RETURNS TABLE (kind text, id uuid)
  LANGUAGE plpgsql SECURITY DEFINER VOLATILE PARALLEL UNSAFE
  SET search_path = pg_catalog, public
  SET app.billing_lookup = '' SET app.gmail_lookup = '' SET app.auth_lookup = ''
  SET app.support_user = '' SET app.support_scope = '' SET app.support_check = ''
  SET app.audio_sweep = '' SET app.job_closure = '' SET app.llm_budget = '' SET app.notify_lookup = ''
  SET app.files_sweep = '' SET app.outbox_admin = '' SET app.enrich_demand = ''
  SET app.match_fanout = '' SET app.ops_metrics = '' SET app.audit_export = ''
  SET app.email_fingerprint = '' SET app.account_flags = '' SET app.posting_clear = ''
  SET app.push_token_claim = '' SET app.send_pilot = '' SET app.drafted_recovery = '' SET app.employer_claims = '' SET app.employer_listing = '' SET app.mail_gate = ''
  SET app.employer_sign_in = '' SET app.send_health = ''
  SET app.crawl_demand = '' SET app.detail_request = '' SET app.job_archive = '' SET app.invite_redeem = ''
  SET app.user_id = '' SET app.system_scope = '' SET app.staff_id = '' SET app.state_transition = '' SET app.trace_id = ''
AS $$
#variable_conflict use_column
DECLARE
  v_org uuid := app_current_employer_org();
  v_user uuid := app_current_employer_user();
  v_id uuid;
BEGIN
  IF v_org IS NULL OR v_user IS NULL OR app_current_employer_role() IS DISTINCT FROM 'owner' THEN
    RAISE EXCEPTION 'an owner of the organisation is required' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF (SELECT o.kind FROM employer_orgs o WHERE o.id = v_org) IS DISTINCT FROM 'student_org' THEN
    RETURN QUERY SELECT 'not_student'::text, NULL::uuid;
    RETURN;
  END IF;
  IF (p_school_org IS NULL) = (p_school_name IS NULL) THEN
    RAISE EXCEPTION 'name a school organisation or a school, not both' USING ERRCODE = 'check_violation';
  END IF;
  IF p_school_org IS NOT NULL AND NOT EXISTS (SELECT 1 FROM employer_orgs s WHERE s.id = p_school_org AND s.kind = 'school' AND s.verification_status = 'verified') THEN
    RETURN QUERY SELECT 'school_unverified'::text, NULL::uuid;
    RETURN;
  END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('org_affiliation:' || v_org::text, 0));
  IF EXISTS (SELECT 1 FROM org_affiliations a WHERE a.student_org_id = v_org AND a.state IN ('requested', 'confirmed')) THEN
    RETURN QUERY SELECT 'exists'::text, NULL::uuid;
    RETURN;
  END IF;
  INSERT INTO org_affiliations (student_org_id, school_org_id, school_name, requested_by)
    VALUES (v_org, p_school_org, btrim(p_school_name), v_user) RETURNING id INTO v_id;
  UPDATE employer_orgs SET verification_status = 'pending' WHERE id = v_org AND verification_status IN ('unverified', 'lapsed');
  INSERT INTO employer_audit_events (org_id, employer_user_id, action, subject_kind, subject_id, trace_id)
    VALUES (v_org, v_user, 'affiliation.requested', 'affiliation', v_id::text, p_trace);
  RETURN QUERY SELECT 'created'::text, v_id;
END $$;
--> statement-breakpoint
ALTER FUNCTION employer_affiliation_request(uuid, text, text) OWNER TO autopilot_migrator;--> statement-breakpoint
REVOKE ALL ON FUNCTION employer_affiliation_request(uuid, text, text) FROM PUBLIC;--> statement-breakpoint
GRANT EXECUTE ON FUNCTION employer_affiliation_request(uuid, text, text) TO autopilot_employer;--> statement-breakpoint
CREATE FUNCTION employer_affiliation_confirm(p_id uuid, p_trace text) RETURNS text
  LANGUAGE plpgsql SECURITY DEFINER VOLATILE PARALLEL UNSAFE
  SET search_path = pg_catalog, public
  SET app.billing_lookup = '' SET app.gmail_lookup = '' SET app.auth_lookup = ''
  SET app.support_user = '' SET app.support_scope = '' SET app.support_check = ''
  SET app.audio_sweep = '' SET app.job_closure = '' SET app.llm_budget = '' SET app.notify_lookup = ''
  SET app.files_sweep = '' SET app.outbox_admin = '' SET app.enrich_demand = ''
  SET app.match_fanout = '' SET app.ops_metrics = '' SET app.audit_export = ''
  SET app.email_fingerprint = '' SET app.account_flags = '' SET app.posting_clear = ''
  SET app.push_token_claim = '' SET app.send_pilot = '' SET app.drafted_recovery = '' SET app.employer_claims = '' SET app.employer_listing = '' SET app.mail_gate = ''
  SET app.employer_sign_in = '' SET app.send_health = ''
  SET app.crawl_demand = '' SET app.detail_request = '' SET app.job_archive = '' SET app.invite_redeem = ''
  SET app.user_id = '' SET app.system_scope = '' SET app.staff_id = '' SET app.state_transition = '' SET app.trace_id = ''
AS $$
#variable_conflict use_column
DECLARE
  v_org uuid := app_current_employer_org();
  v_user uuid := app_current_employer_user();
  v_student uuid;
  v_ends timestamptz := now() + interval '12 months';
BEGIN
  IF v_org IS NULL OR v_user IS NULL OR app_current_employer_role() IS DISTINCT FROM 'owner' THEN
    RAISE EXCEPTION 'an owner of the organisation is required' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM employer_orgs s WHERE s.id = v_org AND s.kind = 'school' AND s.verification_status = 'verified') THEN
    RETURN 'not_school';
  END IF;
  UPDATE org_affiliations SET state = 'confirmed', confirmed_by = v_user, confirmed_at = now(), ends_at = v_ends
   WHERE id = p_id AND school_org_id = v_org AND state = 'requested'
   RETURNING student_org_id INTO v_student;
  IF v_student IS NULL THEN
    RETURN 'not_found';
  END IF;
  UPDATE employer_orgs SET verification_status = 'verified' WHERE id = v_student AND kind = 'student_org';
  INSERT INTO employer_audit_events (org_id, employer_user_id, action, subject_kind, subject_id, trace_id)
    VALUES (v_org, v_user, 'affiliation.confirmed', 'affiliation', p_id::text, p_trace);
  RETURN 'confirmed';
END $$;
--> statement-breakpoint
ALTER FUNCTION employer_affiliation_confirm(uuid, text) OWNER TO autopilot_migrator;--> statement-breakpoint
REVOKE ALL ON FUNCTION employer_affiliation_confirm(uuid, text) FROM PUBLIC;--> statement-breakpoint
GRANT EXECUTE ON FUNCTION employer_affiliation_confirm(uuid, text) TO autopilot_employer;--> statement-breakpoint
CREATE FUNCTION employer_affiliation_end(p_id uuid, p_reason text, p_trace text) RETURNS boolean
  LANGUAGE plpgsql SECURITY DEFINER VOLATILE PARALLEL UNSAFE
  SET search_path = pg_catalog, public
  SET app.billing_lookup = '' SET app.gmail_lookup = '' SET app.auth_lookup = ''
  SET app.support_user = '' SET app.support_scope = '' SET app.support_check = ''
  SET app.audio_sweep = '' SET app.job_closure = '' SET app.llm_budget = '' SET app.notify_lookup = ''
  SET app.files_sweep = '' SET app.outbox_admin = '' SET app.enrich_demand = ''
  SET app.match_fanout = '' SET app.ops_metrics = '' SET app.audit_export = ''
  SET app.email_fingerprint = '' SET app.account_flags = '' SET app.posting_clear = ''
  SET app.push_token_claim = '' SET app.send_pilot = '' SET app.drafted_recovery = '' SET app.employer_claims = '' SET app.employer_listing = '' SET app.mail_gate = ''
  SET app.employer_sign_in = '' SET app.send_health = ''
  SET app.crawl_demand = '' SET app.detail_request = '' SET app.job_archive = '' SET app.invite_redeem = ''
  SET app.user_id = '' SET app.system_scope = '' SET app.staff_id = '' SET app.state_transition = '' SET app.trace_id = ''
AS $$
#variable_conflict use_column
DECLARE
  v_org uuid := app_current_employer_org();
  v_user uuid := app_current_employer_user();
  v_student uuid;
  v_was text;
BEGIN
  IF v_org IS NULL OR v_user IS NULL OR app_current_employer_role() IS DISTINCT FROM 'owner' THEN
    RAISE EXCEPTION 'an owner of the organisation is required' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF p_reason IS NULL OR p_reason !~ '^[a-z_]{1,40}$' THEN
    RAISE EXCEPTION 'the reason is a code' USING ERRCODE = 'check_violation';
  END IF;
  SELECT a.student_org_id, a.state INTO v_student, v_was FROM org_affiliations a
   WHERE a.id = p_id AND a.state IN ('requested', 'confirmed') AND (a.student_org_id = v_org OR a.school_org_id = v_org) FOR UPDATE;
  IF v_student IS NULL THEN
    RETURN false;
  END IF;
  -- An ended confirmed affiliation takes the verification away; a declined request leaves the student organisation as it was, unverified.
  IF v_was = 'confirmed' THEN
    UPDATE employer_orgs SET verification_status = 'lapsed' WHERE id = v_student AND verification_status = 'verified';
  ELSE
    UPDATE employer_orgs SET verification_status = 'unverified' WHERE id = v_student AND verification_status = 'pending';
  END IF;
  -- The state changes last: the policy that lets a school's owner update the student organisation reads a live affiliation.
  UPDATE org_affiliations SET state = 'ended', ended_at = now(), end_reason = p_reason WHERE id = p_id;
  INSERT INTO employer_audit_events (org_id, employer_user_id, action, subject_kind, subject_id, trace_id)
    VALUES (v_org, v_user, 'affiliation.ended', 'affiliation', p_id::text, p_trace);
  RETURN true;
END $$;
--> statement-breakpoint
ALTER FUNCTION employer_affiliation_end(uuid, text, text) OWNER TO autopilot_migrator;--> statement-breakpoint
REVOKE ALL ON FUNCTION employer_affiliation_end(uuid, text, text) FROM PUBLIC;--> statement-breakpoint
GRANT EXECUTE ON FUNCTION employer_affiliation_end(uuid, text, text) TO autopilot_employer;--> statement-breakpoint
COMMENT ON COLUMN "org_affiliations"."id" IS 'class=S1 flags=';--> statement-breakpoint
COMMENT ON COLUMN "org_affiliations"."student_org_id" IS 'class=S1 flags=';--> statement-breakpoint
COMMENT ON COLUMN "org_affiliations"."school_org_id" IS 'class=S1 flags=';--> statement-breakpoint
COMMENT ON COLUMN "org_affiliations"."school_name" IS 'class=S1 flags=';--> statement-breakpoint
COMMENT ON COLUMN "org_affiliations"."state" IS 'class=S1 flags=';--> statement-breakpoint
COMMENT ON COLUMN "org_affiliations"."requested_by" IS 'class=S1 flags=';--> statement-breakpoint
COMMENT ON COLUMN "org_affiliations"."confirmed_by" IS 'class=S1 flags=';--> statement-breakpoint
COMMENT ON COLUMN "org_affiliations"."confirmed_at" IS 'class=S1 flags=';--> statement-breakpoint
COMMENT ON COLUMN "org_affiliations"."ends_at" IS 'class=S1 flags=';--> statement-breakpoint
COMMENT ON COLUMN "org_affiliations"."ended_at" IS 'class=S1 flags=';--> statement-breakpoint
COMMENT ON COLUMN "org_affiliations"."end_reason" IS 'class=S1 flags=';--> statement-breakpoint
COMMENT ON COLUMN "org_affiliations"."created_at" IS 'class=S1 flags=';--> statement-breakpoint
COMMENT ON COLUMN "org_affiliations"."updated_at" IS 'class=S1 flags=';
