ALTER TABLE "support_access_grants" ADD COLUMN "scopes" text[];--> statement-breakpoint
ALTER TABLE "support_access_grants" ADD COLUMN "ticket_ref" text;--> statement-breakpoint
CREATE UNIQUE INDEX "staff_users_auth_subject_key" ON "staff_users" USING btree ("auth_subject");--> statement-breakpoint
ALTER TABLE "staff_users" ADD CONSTRAINT "staff_users_role_ck" CHECK ("staff_users"."role" in ('support', 'admin'));--> statement-breakpoint
-- T-512 part 1 (docs/design/T-512.md). Support reads user data only through SECURITY DEFINER functions
-- that check an active user grant and write the audit row in the same transaction. The support role
-- itself holds no table privilege at all. Functions run as autopilot_migrator, which (like every role)
-- is subject to FORCE RLS, so each table a scope reads gets one narrow policy for that role, open only
-- while the function has set the transaction-local subject and scope.
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'autopilot_support') THEN
    CREATE ROLE autopilot_support NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS;
  END IF;
END $$;
--> statement-breakpoint
GRANT USAGE ON SCHEMA public TO autopilot_support;
--> statement-breakpoint
UPDATE "support_access_grants" SET "scopes" = ARRAY["scope"]
  WHERE "scopes" IS NULL AND "scope" IN ('account', 'applications_summary', 'inbox_summary', 'agent_activity', 'profile_structure');
--> statement-breakpoint
ALTER TABLE "support_access_grants" ADD CONSTRAINT "support_access_grants_scopes_ck"
  CHECK ("scopes" IS NULL OR (cardinality("scopes") BETWEEN 1 AND 5
    AND "scopes" <@ ARRAY['account', 'applications_summary', 'inbox_summary', 'agent_activity', 'profile_structure']::text[]));
--> statement-breakpoint
GRANT SELECT ("scopes", "ticket_ref") ON "support_access_grants" TO autopilot_analytics;
--> statement-breakpoint
COMMENT ON COLUMN "support_access_grants"."scopes" IS 'class=S1 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "support_access_grants"."ticket_ref" IS 'class=S1 flags=';
--> statement-breakpoint
-- A grant is immutable once created, apart from being revoked (once). Support cannot widen or extend it.
CREATE OR REPLACE FUNCTION app_support_grant_guard() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public AS $$
BEGIN
  IF NEW."user_id" IS DISTINCT FROM OLD."user_id"
     OR NEW."staff_user_id" IS DISTINCT FROM OLD."staff_user_id"
     OR NEW."scope" IS DISTINCT FROM OLD."scope"
     OR NEW."scopes" IS DISTINCT FROM OLD."scopes"
     OR NEW."ticket_ref" IS DISTINCT FROM OLD."ticket_ref"
     OR NEW."reason" IS DISTINCT FROM OLD."reason"
     OR NEW."expires_at" IS DISTINCT FROM OLD."expires_at"
     OR NEW."created_at" IS DISTINCT FROM OLD."created_at" THEN
    RAISE EXCEPTION 'support grants are immutable' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF OLD."revoked_at" IS NOT NULL AND NEW."revoked_at" IS DISTINCT FROM OLD."revoked_at" THEN
    RAISE EXCEPTION 'support grant already revoked' USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN NEW;
END $$;
--> statement-breakpoint
CREATE TRIGGER "support_access_grants_immutable" BEFORE UPDATE ON "support_access_grants"
  FOR EACH ROW EXECUTE FUNCTION app_support_grant_guard();
--> statement-breakpoint
CREATE OR REPLACE FUNCTION app_support_subject() RETURNS uuid
LANGUAGE sql STABLE PARALLEL SAFE SET search_path = pg_catalog, public AS $$
  SELECT nullif(current_setting('app.support_user', true), '')::uuid
$$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION app_support_scope() RETURNS text
LANGUAGE sql STABLE PARALLEL SAFE SET search_path = pg_catalog, public AS $$
  SELECT nullif(current_setting('app.support_scope', true), '')
$$;
--> statement-breakpoint
-- Column grants for the definer role: exactly what the five scope functions read (no S3, N, E, K or H column).
GRANT SELECT ("id", "created_at", "status", "deleted_at", "workos_user_id") ON "users" TO autopilot_migrator;
--> statement-breakpoint
GRANT SELECT ("user_id", "plan", "status", "current_period_end", "created_at") ON "subscriptions" TO autopilot_migrator;
--> statement-breakpoint
GRANT SELECT ("user_id", "status", "expires_at", "created_at") ON "export_jobs" TO autopilot_migrator;
--> statement-breakpoint
GRANT SELECT ("user_id", "status", "requested_at") ON "deletion_requests" TO autopilot_migrator;
--> statement-breakpoint
GRANT SELECT ("user_id", "pairing_id", "revoked_at", "expires_at") ON "extension_pairings" TO autopilot_migrator;
--> statement-breakpoint
GRANT UPDATE ("revoked_at") ON "extension_pairings" TO autopilot_migrator;
--> statement-breakpoint
GRANT SELECT ("id", "user_id", "job_id", "state", "lane", "ats", "state_changed_at", "submitted_at", "created_at") ON "applications" TO autopilot_migrator;
--> statement-breakpoint
GRANT SELECT ("id", "company_id", "title") ON "jobs" TO autopilot_migrator;
--> statement-breakpoint
GRANT SELECT ("id", "name") ON "companies" TO autopilot_migrator;
--> statement-breakpoint
GRANT SELECT ("id", "user_id", "category", "method", "action_taken", "received_at", "dry_run", "linked_application_id") ON "email_events" TO autopilot_migrator;
--> statement-breakpoint
GRANT SELECT ("id", "user_id", "agent_type", "status") ON "agent_runs" TO autopilot_migrator;
--> statement-breakpoint
GRANT SELECT ("id", "user_id", "run_id", "kind", "status", "approved_at", "executed_at", "created_at") ON "agent_actions" TO autopilot_migrator;
--> statement-breakpoint
GRANT SELECT ("id", "user_id", "name", "is_default", "autonomy", "archived_at", "created_at") ON "profiles" TO autopilot_migrator;
--> statement-breakpoint
GRANT SELECT ("user_id", "profile_id") ON "profile_titles" TO autopilot_migrator;
--> statement-breakpoint
GRANT SELECT ("user_id", "profile_id") ON "profile_answer_overrides" TO autopilot_migrator;
--> statement-breakpoint
GRANT SELECT ("user_id", "profile_id") ON "profile_resume_variants" TO autopilot_migrator;
--> statement-breakpoint
GRANT SELECT ("id", "user_id") ON "experience_facts" TO autopilot_migrator;
--> statement-breakpoint
GRANT SELECT ("id", "user_id", "staff_user_id", "scopes", "expires_at", "revoked_at", "ticket_ref") ON "support_access_grants" TO autopilot_migrator;
--> statement-breakpoint
GRANT SELECT ("id", "disabled_at", "role") ON "staff_users" TO autopilot_migrator;
--> statement-breakpoint
GRANT INSERT ("user_id", "actor", "action", "target_type", "target_id", "reason", "trace_id") ON "audit_events" TO autopilot_migrator;
--> statement-breakpoint
-- One policy per table the definer reads. Each is closed unless a scope function has opened it for exactly one user.
CREATE POLICY "users_support_definer" ON "users" FOR SELECT TO autopilot_migrator
  USING ("id" = app_support_subject() AND app_support_scope() = 'account');
--> statement-breakpoint
CREATE POLICY "subscriptions_support_definer" ON "subscriptions" FOR SELECT TO autopilot_migrator
  USING ("user_id" = app_support_subject() AND app_support_scope() = 'account');
--> statement-breakpoint
CREATE POLICY "export_jobs_support_definer" ON "export_jobs" FOR SELECT TO autopilot_migrator
  USING ("user_id" = app_support_subject() AND app_support_scope() = 'account');
--> statement-breakpoint
CREATE POLICY "deletion_requests_support_definer" ON "deletion_requests" FOR SELECT TO autopilot_migrator
  USING ("user_id" = app_support_subject() AND app_support_scope() = 'account');
--> statement-breakpoint
CREATE POLICY "extension_pairings_support_definer" ON "extension_pairings" FOR SELECT TO autopilot_migrator
  USING ("user_id" = app_support_subject() AND app_support_scope() IN ('account', 'sessions'));
--> statement-breakpoint
CREATE POLICY "extension_pairings_support_revoke" ON "extension_pairings" FOR UPDATE TO autopilot_migrator
  USING ("user_id" = app_support_subject() AND app_support_scope() = 'sessions')
  WITH CHECK ("user_id" = app_support_subject() AND app_support_scope() = 'sessions');
--> statement-breakpoint
CREATE POLICY "applications_support_definer" ON "applications" FOR SELECT TO autopilot_migrator
  USING ("user_id" = app_support_subject() AND app_support_scope() = 'applications_summary');
--> statement-breakpoint
CREATE POLICY "email_events_support_definer" ON "email_events" FOR SELECT TO autopilot_migrator
  USING ("user_id" = app_support_subject() AND app_support_scope() = 'inbox_summary');
--> statement-breakpoint
CREATE POLICY "agent_runs_support_definer" ON "agent_runs" FOR SELECT TO autopilot_migrator
  USING ("user_id" = app_support_subject() AND app_support_scope() = 'agent_activity');
--> statement-breakpoint
CREATE POLICY "agent_actions_support_definer" ON "agent_actions" FOR SELECT TO autopilot_migrator
  USING ("user_id" = app_support_subject() AND app_support_scope() = 'agent_activity');
--> statement-breakpoint
CREATE POLICY "profiles_support_definer" ON "profiles" FOR SELECT TO autopilot_migrator
  USING ("user_id" = app_support_subject() AND app_support_scope() = 'profile_structure');
--> statement-breakpoint
CREATE POLICY "profile_titles_support_definer" ON "profile_titles" FOR SELECT TO autopilot_migrator
  USING ("user_id" = app_support_subject() AND app_support_scope() = 'profile_structure');
--> statement-breakpoint
CREATE POLICY "profile_answer_overrides_support_definer" ON "profile_answer_overrides" FOR SELECT TO autopilot_migrator
  USING ("user_id" = app_support_subject() AND app_support_scope() = 'profile_structure');
--> statement-breakpoint
CREATE POLICY "profile_resume_variants_support_definer" ON "profile_resume_variants" FOR SELECT TO autopilot_migrator
  USING ("user_id" = app_support_subject() AND app_support_scope() = 'profile_structure');
--> statement-breakpoint
CREATE POLICY "experience_facts_support_definer" ON "experience_facts" FOR SELECT TO autopilot_migrator
  USING ("user_id" = app_support_subject() AND app_support_scope() = 'profile_structure');
--> statement-breakpoint
-- Grants are readable only while a support function is validating one; audit rows only as support rows.
CREATE POLICY "support_access_grants_support_definer" ON "support_access_grants" FOR SELECT TO autopilot_migrator
  USING (nullif(current_setting('app.support_check', true), '') = 'on');
--> statement-breakpoint
CREATE POLICY "audit_events_support_insert" ON "audit_events" FOR INSERT TO autopilot_migrator
  WITH CHECK ("user_id" IS NOT NULL AND "actor" LIKE 'support:%'
    AND "action" IN ('support.data.view', 'support.sessions.revoke'));
--> statement-breakpoint
-- Validates the staff member and the grant, writes the audit row, then opens the policies for one user and scope.
CREATE OR REPLACE FUNCTION app_support_authorize(p_user uuid, p_grant uuid, p_scope text) RETURNS void
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, public AS $$
DECLARE
  v_staff uuid := nullif(current_setting('app.staff_id', true), '')::uuid;
  v_ok boolean;
BEGIN
  IF v_staff IS NULL THEN
    RAISE EXCEPTION 'support access needs a staff identity' USING ERRCODE = 'insufficient_privilege';
  END IF;
  PERFORM set_config('app.support_check', 'on', true);
  SELECT true INTO v_ok FROM "staff_users" s
    WHERE s."id" = v_staff AND s."disabled_at" IS NULL AND s."role" IN ('support', 'admin');
  IF v_ok IS NOT TRUE THEN
    PERFORM set_config('app.support_check', '', true);
    RAISE EXCEPTION 'unknown or disabled staff member' USING ERRCODE = 'insufficient_privilege';
  END IF;
  v_ok := NULL;
  SELECT true INTO v_ok FROM "support_access_grants" g
    WHERE g."id" = p_grant AND g."user_id" = p_user AND g."revoked_at" IS NULL AND g."expires_at" > now()
      AND p_scope = ANY (g."scopes") AND (g."staff_user_id" IS NULL OR g."staff_user_id" = v_staff);
  PERFORM set_config('app.support_check', '', true);
  IF v_ok IS NOT TRUE THEN
    RAISE EXCEPTION 'no active support grant for this scope' USING ERRCODE = 'insufficient_privilege';
  END IF;
  INSERT INTO "audit_events" ("user_id", "actor", "action", "target_type", "target_id", "reason", "trace_id")
    VALUES (p_user, 'support:' || v_staff::text, 'support.data.view', 'support_grant', p_grant::text, p_scope,
            nullif(current_setting('app.trace_id', true), ''));
  PERFORM set_config('app.support_user', p_user::text, true);
  PERFORM set_config('app.support_scope', p_scope, true);
END $$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION app_support_close() RETURNS void
LANGUAGE sql VOLATILE SET search_path = pg_catalog, public AS $$
  SELECT set_config('app.support_user', '', true), set_config('app.support_scope', '', true)
$$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION support_read_account(p_user uuid, p_grant uuid) RETURNS TABLE (
  user_created_at timestamptz, user_status text, plan text, subscription_status text, current_period_end text,
  export_status text, deletion_status text, active_devices integer)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, public AS $$
#variable_conflict use_column
BEGIN
  PERFORM app_support_authorize(p_user, p_grant, 'account');
  RETURN QUERY
  SELECT u."created_at", u."status", s."plan", s."status", s."current_period_end",
    (SELECT e."status" FROM "export_jobs" e WHERE e."user_id" = p_user ORDER BY e."created_at" DESC LIMIT 1),
    (SELECT d."status" FROM "deletion_requests" d WHERE d."user_id" = p_user ORDER BY d."requested_at" DESC NULLS LAST LIMIT 1),
    (SELECT count(DISTINCT x."pairing_id")::integer FROM "extension_pairings" x
       WHERE x."user_id" = p_user AND x."revoked_at" IS NULL AND x."expires_at" > now())
  FROM "users" u
  LEFT JOIN LATERAL (SELECT sb."plan", sb."status", sb."current_period_end" FROM "subscriptions" sb
    WHERE sb."user_id" = u."id" ORDER BY sb."created_at" DESC LIMIT 1) s ON true
  WHERE u."id" = p_user;
  PERFORM app_support_close();
END $$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION support_read_applications_summary(p_user uuid, p_grant uuid) RETURNS TABLE (
  application_id uuid, company text, job_title text, ats text, state text, lane text,
  state_changed_at timestamptz, submitted_at timestamptz, created_at timestamptz)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, public AS $$
#variable_conflict use_column
BEGIN
  PERFORM app_support_authorize(p_user, p_grant, 'applications_summary');
  RETURN QUERY
  SELECT a."id", c."name", j."title", a."ats", a."state", a."lane", a."state_changed_at", a."submitted_at", a."created_at"
  FROM "applications" a
  LEFT JOIN "jobs" j ON j."id" = a."job_id"
  LEFT JOIN "companies" c ON c."id" = j."company_id"
  WHERE a."user_id" = p_user
  ORDER BY a."created_at" DESC
  LIMIT 200;
  PERFORM app_support_close();
END $$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION support_read_inbox_summary(p_user uuid, p_grant uuid) RETURNS TABLE (
  event_id uuid, category text, method text, action_taken text, received_at timestamptz, dry_run boolean,
  linked_application_id uuid)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, public AS $$
#variable_conflict use_column
BEGIN
  PERFORM app_support_authorize(p_user, p_grant, 'inbox_summary');
  RETURN QUERY
  SELECT m."id", m."category", m."method", m."action_taken", m."received_at", m."dry_run", m."linked_application_id"
  FROM "email_events" m
  WHERE m."user_id" = p_user
  ORDER BY m."received_at" DESC NULLS LAST
  LIMIT 200;
  PERFORM app_support_close();
END $$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION support_read_agent_activity(p_user uuid, p_grant uuid) RETURNS TABLE (
  action_id uuid, agent_type text, kind text, status text, created_at timestamptz, approved_at timestamptz,
  executed_at timestamptz)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, public AS $$
#variable_conflict use_column
BEGIN
  PERFORM app_support_authorize(p_user, p_grant, 'agent_activity');
  RETURN QUERY
  SELECT a."id", r."agent_type", a."kind", a."status", a."created_at", a."approved_at", a."executed_at"
  FROM "agent_actions" a
  LEFT JOIN "agent_runs" r ON r."id" = a."run_id"
  WHERE a."user_id" = p_user
  ORDER BY a."created_at" DESC
  LIMIT 200;
  PERFORM app_support_close();
END $$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION support_read_profile_structure(p_user uuid, p_grant uuid) RETURNS TABLE (
  profile_id uuid, name text, is_default boolean, autonomy text, archived boolean, title_count integer,
  override_count integer, resume_variant_count integer, fact_count integer)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, public AS $$
#variable_conflict use_column
BEGIN
  PERFORM app_support_authorize(p_user, p_grant, 'profile_structure');
  RETURN QUERY
  SELECT p."id", p."name", p."is_default", p."autonomy", (p."archived_at" IS NOT NULL),
    (SELECT count(*)::integer FROM "profile_titles" t WHERE t."profile_id" = p."id"),
    (SELECT count(*)::integer FROM "profile_answer_overrides" o WHERE o."profile_id" = p."id"),
    (SELECT count(*)::integer FROM "profile_resume_variants" v WHERE v."profile_id" = p."id"),
    (SELECT count(*)::integer FROM "experience_facts" f WHERE f."user_id" = p_user)
  FROM "profiles" p
  WHERE p."user_id" = p_user
  ORDER BY p."created_at" DESC
  LIMIT 200;
  PERFORM app_support_close();
END $$;
--> statement-breakpoint
-- The inbox: grants that any on-duty agent (or this agent) may use now. Reveals a user id, a grant id, scopes and expiry, nothing else.
CREATE OR REPLACE FUNCTION support_list_grants() RETURNS TABLE (
  grant_id uuid, user_id uuid, scopes text[], expires_at timestamptz, ticket_ref text)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, public AS $$
#variable_conflict use_column
DECLARE
  v_staff uuid := nullif(current_setting('app.staff_id', true), '')::uuid;
  v_ok boolean;
BEGIN
  PERFORM set_config('app.support_check', 'on', true);
  SELECT true INTO v_ok FROM "staff_users" s
    WHERE s."id" = v_staff AND s."disabled_at" IS NULL AND s."role" IN ('support', 'admin');
  IF v_ok IS NOT TRUE THEN
    PERFORM set_config('app.support_check', '', true);
    RAISE EXCEPTION 'unknown or disabled staff member' USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN QUERY
  SELECT g."id", g."user_id", g."scopes", g."expires_at", g."ticket_ref" FROM "support_access_grants" g
  WHERE g."revoked_at" IS NULL AND g."expires_at" > now() AND (g."staff_user_id" IS NULL OR g."staff_user_id" = v_staff)
  ORDER BY g."expires_at" LIMIT 200;
  PERFORM set_config('app.support_check', '', true);
END $$;
--> statement-breakpoint
-- Session termination (V7.4.5) needs no grant: it reveals nothing and protects the user. Audits, then revokes extension tokens.
-- The provider (WorkOS) sessions are revoked by apps/admin through the auth provider.
CREATE OR REPLACE FUNCTION support_revoke_sessions(p_user uuid, p_reason text) RETURNS integer
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, public AS $$
#variable_conflict use_column
DECLARE
  v_staff uuid := nullif(current_setting('app.staff_id', true), '')::uuid;
  v_ok boolean;
  v_count integer;
BEGIN
  IF p_reason NOT IN ('user_request', 'suspected_compromise', 'abuse') THEN
    RAISE EXCEPTION 'unknown revoke reason' USING ERRCODE = 'check_violation';
  END IF;
  PERFORM set_config('app.support_check', 'on', true);
  SELECT true INTO v_ok FROM "staff_users" s
    WHERE s."id" = v_staff AND s."disabled_at" IS NULL AND s."role" IN ('support', 'admin');
  PERFORM set_config('app.support_check', '', true);
  IF v_ok IS NOT TRUE THEN
    RAISE EXCEPTION 'unknown or disabled staff member' USING ERRCODE = 'insufficient_privilege';
  END IF;
  INSERT INTO "audit_events" ("user_id", "actor", "action", "target_type", "target_id", "reason", "trace_id")
    VALUES (p_user, 'support:' || v_staff::text, 'support.sessions.revoke', 'user', p_user::text, p_reason,
            nullif(current_setting('app.trace_id', true), ''));
  PERFORM set_config('app.support_user', p_user::text, true);
  PERFORM set_config('app.support_scope', 'sessions', true);
  UPDATE "extension_pairings" SET "revoked_at" = now() WHERE "user_id" = p_user AND "revoked_at" IS NULL;
  GET DIAGNOSTICS v_count = ROW_COUNT;
  PERFORM app_support_close();
  RETURN v_count;
END $$;
--> statement-breakpoint
-- Ownership, execute rights and the review follow-ups for app_auth_user_id (T-103): owned by the definer role, VOLATILE.
ALTER FUNCTION app_auth_user_id(text) OWNER TO autopilot_migrator;
--> statement-breakpoint
ALTER FUNCTION app_auth_user_id(text) VOLATILE;
--> statement-breakpoint
ALTER FUNCTION app_support_grant_guard() OWNER TO autopilot_migrator;
--> statement-breakpoint
ALTER FUNCTION app_support_authorize(uuid, uuid, text) OWNER TO autopilot_migrator;
--> statement-breakpoint
ALTER FUNCTION app_support_close() OWNER TO autopilot_migrator;
--> statement-breakpoint
ALTER FUNCTION support_read_account(uuid, uuid) OWNER TO autopilot_migrator;
--> statement-breakpoint
ALTER FUNCTION support_read_applications_summary(uuid, uuid) OWNER TO autopilot_migrator;
--> statement-breakpoint
ALTER FUNCTION support_read_inbox_summary(uuid, uuid) OWNER TO autopilot_migrator;
--> statement-breakpoint
ALTER FUNCTION support_read_agent_activity(uuid, uuid) OWNER TO autopilot_migrator;
--> statement-breakpoint
ALTER FUNCTION support_read_profile_structure(uuid, uuid) OWNER TO autopilot_migrator;
--> statement-breakpoint
ALTER FUNCTION support_list_grants() OWNER TO autopilot_migrator;
--> statement-breakpoint
ALTER FUNCTION support_revoke_sessions(uuid, text) OWNER TO autopilot_migrator;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app_support_authorize(uuid, uuid, text), app_support_close(),
  support_read_account(uuid, uuid), support_read_applications_summary(uuid, uuid),
  support_read_inbox_summary(uuid, uuid), support_read_agent_activity(uuid, uuid),
  support_read_profile_structure(uuid, uuid), support_list_grants(), support_revoke_sessions(uuid, text) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION support_read_account(uuid, uuid), support_read_applications_summary(uuid, uuid),
  support_read_inbox_summary(uuid, uuid), support_read_agent_activity(uuid, uuid),
  support_read_profile_structure(uuid, uuid), support_list_grants(), support_revoke_sessions(uuid, text) TO autopilot_support;

--> statement-breakpoint
-- The support gates are transaction-local settings that any role can set, and the policies above apply
-- to every function owned by autopilot_migrator. So every OTHER migrator-owned SECURITY DEFINER function
-- pins the gates closed for its own duration (a function-level SET overrides the caller's value). A catalog
-- test fails CI for any definer function that forgets.
ALTER FUNCTION app_auth_user_id(text) SET app.support_user TO '';
--> statement-breakpoint
ALTER FUNCTION app_auth_user_id(text) SET app.support_scope TO '';
--> statement-breakpoint
ALTER FUNCTION app_auth_user_id(text) SET app.support_check TO '';
--> statement-breakpoint
ALTER FUNCTION app_intent_exemplar_candidates(timestamptz, integer, integer, integer) SET app.support_user TO '';
--> statement-breakpoint
ALTER FUNCTION app_intent_exemplar_candidates(timestamptz, integer, integer, integer) SET app.support_scope TO '';
--> statement-breakpoint
ALTER FUNCTION app_intent_exemplar_candidates(timestamptz, integer, integer, integer) SET app.support_check TO '';
