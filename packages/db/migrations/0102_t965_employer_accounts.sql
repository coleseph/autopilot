-- T-965 part 1 (docs/design/T-965.md, ADR-0035): employer accounts, kept apart from candidate data.
-- Expand only: new roles, tables, functions and policies. No existing table, policy or grant of a
-- candidate role changes, except that every existing SECURITY DEFINER function gets the two employer
-- GUCs pinned to '' (the last statement), so no candidate definer can see an employer row.
--
-- The wall:
-- - autopilot_employer (NOLOGIN, NOBYPASSRLS) is granted only the employer tables below. Grants in
--   this repo are written per migration (no ALTER DEFAULT PRIVILEGES), so a new candidate table is
--   closed to it by default. employer-role.int.test.ts holds the exact allowlist and fails on any
--   table that table-owners.ts does not place on one side.
-- - autopilot_employer_login is a member of autopilot_employer and of nothing else.
-- - Every employer table is scoped by organisation. The organisation comes from
--   app_current_employer_org(), a STABLE definer that returns app.employer_org_id only while a live
--   membership row exists for (app.employer_user_id, that organisation), so a GUC set without a
--   membership opens nothing, whoever sets it (review condition, #741). withEmployerTx is the only
--   code that sets the two GUCs (lint rule TENANT_GUC).
-- - The migrator policies below key on the same functions, so a candidate definer (which pins the
--   employer GUCs to '') sees no employer row, and an employer definer pins every candidate GUC and
--   gate to ''.
-- - Candidate-shared copies are read only through employer_read_shared, which audits in the same
--   statement and refuses an unverified organisation. shared_test_copies is a stand-in with no grant
--   to any role and no row: it proves the mechanism until T-969 adds the first real shared table.
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'autopilot_employer') THEN
    CREATE ROLE autopilot_employer NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'autopilot_employer_login') THEN
    CREATE ROLE autopilot_employer_login LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS INHERIT IN ROLE autopilot_employer;
  END IF;
END $$;
--> statement-breakpoint
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'rds_iam') THEN
    GRANT rds_iam TO autopilot_employer_login;
  END IF;
END $$;
--> statement-breakpoint
ALTER ROLE autopilot_employer_login SET statement_timeout = '30s';
--> statement-breakpoint
ALTER ROLE autopilot_employer_login SET idle_in_transaction_session_timeout = '60s';
--> statement-breakpoint
GRANT USAGE ON SCHEMA public TO autopilot_employer;
--> statement-breakpoint
CREATE TABLE "employer_users" (
	"id" uuid PRIMARY KEY DEFAULT uuid_generate_v7() NOT NULL,
	"provider_sub" text NOT NULL,
	"email" text NOT NULL,
	"display_name" text,
	"status" text DEFAULT 'active' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "employer_users_provider_sub_unique" UNIQUE ("provider_sub"),
	CONSTRAINT "employer_users_email_ck" CHECK ("email" = lower("email") AND "email" LIKE '%_@_%' AND length("email") <= 320),
	CONSTRAINT "employer_users_status_ck" CHECK ("status" IN ('active', 'disabled'))
);
--> statement-breakpoint
CREATE TABLE "employer_orgs" (
	"id" uuid PRIMARY KEY DEFAULT uuid_generate_v7() NOT NULL,
	"name" text NOT NULL,
	"verification_status" text DEFAULT 'unverified' NOT NULL,
	"created_by" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "employer_orgs_name_ck" CHECK (length(btrim("name")) BETWEEN 1 AND 200),
	CONSTRAINT "employer_orgs_verification_ck" CHECK ("verification_status" IN ('unverified', 'pending', 'verified', 'rejected'))
);
--> statement-breakpoint
CREATE TABLE "employer_memberships" (
	"org_id" uuid NOT NULL,
	"employer_user_id" uuid NOT NULL,
	"role" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "employer_memberships_pk" PRIMARY KEY ("org_id", "employer_user_id"),
	CONSTRAINT "employer_memberships_role_ck" CHECK ("role" IN ('owner', 'recruiter', 'viewer'))
);
--> statement-breakpoint
CREATE TABLE "employer_invitations" (
	"id" uuid PRIMARY KEY DEFAULT uuid_generate_v7() NOT NULL,
	"org_id" uuid NOT NULL,
	"email" text NOT NULL,
	"role" text NOT NULL,
	"token_hash" bytea NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"accepted_at" timestamp with time zone,
	"accepted_by" uuid,
	"revoked_at" timestamp with time zone,
	"invited_by" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "employer_invitations_token_hash_unique" UNIQUE ("token_hash"),
	CONSTRAINT "employer_invitations_email_ck" CHECK ("email" = lower("email") AND "email" LIKE '%_@_%' AND length("email") <= 320),
	CONSTRAINT "employer_invitations_role_ck" CHECK ("role" IN ('owner', 'recruiter', 'viewer')),
	CONSTRAINT "employer_invitations_hash_ck" CHECK (octet_length("token_hash") = 32),
	CONSTRAINT "employer_invitations_expiry_ck" CHECK ("expires_at" > "created_at" AND "expires_at" <= "created_at" + interval '7 days'),
	CONSTRAINT "employer_invitations_used_ck" CHECK (("accepted_at" IS NULL) = ("accepted_by" IS NULL) AND NOT ("accepted_at" IS NOT NULL AND "revoked_at" IS NOT NULL))
);
--> statement-breakpoint
CREATE TABLE "employer_audit_events" (
	"id" uuid PRIMARY KEY DEFAULT uuid_generate_v7() NOT NULL,
	"org_id" uuid,
	"employer_user_id" uuid NOT NULL,
	"action" text NOT NULL,
	"subject_kind" text,
	"subject_id" text,
	"trace_id" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "employer_audit_events_action_ck" CHECK ("action" ~ '^[a-z][a-z_]*(\.[a-z][a-z_]*){1,3}$'),
	CONSTRAINT "employer_audit_events_subject_ck" CHECK (("subject_kind" IS NULL) = ("subject_id" IS NULL) AND ("subject_kind" IS NULL OR "subject_kind" ~ '^[a-z][a-z_]{0,40}$') AND ("subject_id" IS NULL OR length("subject_id") <= 128)),
	CONSTRAINT "employer_audit_events_trace_ck" CHECK ("trace_id" ~ '^[A-Za-z0-9:._-]{1,128}$')
);
--> statement-breakpoint
-- Stand-in for the shared copies T-969 and T-977 add (D9). No role holds a grant on it, and nothing
-- writes it outside tests. T-969 replaces it with the first real shared_* table.
CREATE TABLE "shared_test_copies" (
	"id" uuid PRIMARY KEY DEFAULT uuid_generate_v7() NOT NULL,
	"org_id" uuid NOT NULL,
	"share_state" text DEFAULT 'shared' NOT NULL,
	"payload" jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "shared_test_copies_state_ck" CHECK ("share_state" IN ('shared', 'revoked'))
);
--> statement-breakpoint
ALTER TABLE "employer_orgs" ADD CONSTRAINT "employer_orgs_created_by_employer_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."employer_users"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "employer_memberships" ADD CONSTRAINT "employer_memberships_org_id_employer_orgs_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."employer_orgs"("id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "employer_memberships" ADD CONSTRAINT "employer_memberships_employer_user_id_employer_users_id_fk" FOREIGN KEY ("employer_user_id") REFERENCES "public"."employer_users"("id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "employer_invitations" ADD CONSTRAINT "employer_invitations_org_id_employer_orgs_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."employer_orgs"("id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "employer_invitations" ADD CONSTRAINT "employer_invitations_invited_by_employer_users_id_fk" FOREIGN KEY ("invited_by") REFERENCES "public"."employer_users"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "employer_invitations" ADD CONSTRAINT "employer_invitations_accepted_by_employer_users_id_fk" FOREIGN KEY ("accepted_by") REFERENCES "public"."employer_users"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "shared_test_copies" ADD CONSTRAINT "shared_test_copies_org_id_employer_orgs_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."employer_orgs"("id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
CREATE INDEX "employer_memberships_user_idx" ON "employer_memberships" USING btree ("employer_user_id");
--> statement-breakpoint
CREATE INDEX "employer_orgs_created_by_idx" ON "employer_orgs" USING btree ("created_by");
--> statement-breakpoint
CREATE INDEX "employer_invitations_org_idx" ON "employer_invitations" USING btree ("org_id");
--> statement-breakpoint
CREATE INDEX "employer_invitations_invited_by_idx" ON "employer_invitations" USING btree ("invited_by");
--> statement-breakpoint
CREATE INDEX "employer_invitations_accepted_by_idx" ON "employer_invitations" USING btree ("accepted_by");
--> statement-breakpoint
-- At most one pending invitation per organisation and email (review condition, #741).
CREATE UNIQUE INDEX "employer_invitations_pending_key" ON "employer_invitations" USING btree ("org_id", "email") WHERE "accepted_at" IS NULL AND "revoked_at" IS NULL;
--> statement-breakpoint
CREATE INDEX "employer_audit_events_org_idx" ON "employer_audit_events" USING btree ("org_id", "created_at");
--> statement-breakpoint
CREATE INDEX "shared_test_copies_org_idx" ON "shared_test_copies" USING btree ("org_id");
--> statement-breakpoint
CREATE TRIGGER "employer_users_set_updated_at" BEFORE UPDATE ON "employer_users" FOR EACH ROW EXECUTE FUNCTION app_set_updated_at();
--> statement-breakpoint
CREATE TRIGGER "employer_orgs_set_updated_at" BEFORE UPDATE ON "employer_orgs" FOR EACH ROW EXECUTE FUNCTION app_set_updated_at();
--> statement-breakpoint
CREATE TRIGGER "employer_memberships_set_updated_at" BEFORE UPDATE ON "employer_memberships" FOR EACH ROW EXECUTE FUNCTION app_set_updated_at();
--> statement-breakpoint
CREATE TRIGGER "employer_invitations_set_updated_at" BEFORE UPDATE ON "employer_invitations" FOR EACH ROW EXECUTE FUNCTION app_set_updated_at();
--> statement-breakpoint
CREATE TRIGGER "shared_test_copies_set_updated_at" BEFORE UPDATE ON "shared_test_copies" FOR EACH ROW EXECUTE FUNCTION app_set_updated_at();
--> statement-breakpoint
-- Append-only (D10): no UPDATE, DELETE or TRUNCATE by anyone, cascades included (no foreign key
-- points from here, so an organisation's audit outlives it).
CREATE TRIGGER "employer_audit_events_no_update" BEFORE UPDATE OR DELETE ON "employer_audit_events" FOR EACH ROW EXECUTE FUNCTION app_reject_mutation();
--> statement-breakpoint
CREATE TRIGGER "employer_audit_events_no_truncate" BEFORE TRUNCATE ON "employer_audit_events" FOR EACH STATEMENT EXECUTE FUNCTION app_reject_mutation();
--> statement-breakpoint
-- The employer user of this transaction, set only by withEmployerTx. NULL when unset.
CREATE FUNCTION app_current_employer_user() RETURNS uuid
  LANGUAGE sql STABLE PARALLEL SAFE SET search_path = pg_catalog, public AS $$
  SELECT nullif(current_setting('app.employer_user_id', true), '')::uuid
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app_current_employer_user() FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app_current_employer_user() TO autopilot_employer, autopilot_migrator;
--> statement-breakpoint
ALTER TABLE "employer_users" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "employer_users" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "employer_orgs" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "employer_orgs" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "employer_memberships" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "employer_memberships" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "employer_invitations" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "employer_invitations" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "employer_audit_events" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "employer_audit_events" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "shared_test_copies" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "shared_test_copies" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
-- The definer functions run as the migrator. Its policies open only the current employer user's own
-- rows, so a candidate definer (employer GUCs pinned to '') reads nothing here.
GRANT SELECT ON "employer_users" TO autopilot_migrator;
--> statement-breakpoint
GRANT SELECT, INSERT ON "employer_memberships" TO autopilot_migrator;
--> statement-breakpoint
GRANT SELECT, INSERT ON "employer_orgs" TO autopilot_migrator;
--> statement-breakpoint
GRANT SELECT, UPDATE ("accepted_at", "accepted_by") ON "employer_invitations" TO autopilot_migrator;
--> statement-breakpoint
GRANT INSERT ON "employer_audit_events" TO autopilot_migrator;
--> statement-breakpoint
GRANT SELECT ON "shared_test_copies" TO autopilot_migrator;
--> statement-breakpoint
CREATE POLICY "employer_users_definer" ON "employer_users" AS PERMISSIVE FOR SELECT TO autopilot_migrator
  USING (id = app_current_employer_user());
--> statement-breakpoint
CREATE POLICY "employer_memberships_definer" ON "employer_memberships" AS PERMISSIVE FOR ALL TO autopilot_migrator
  USING (employer_user_id = app_current_employer_user())
  WITH CHECK (employer_user_id = app_current_employer_user());
--> statement-breakpoint
-- Creating an organisation: the definer inserts it with the caller as its creator and reads it back.
CREATE POLICY "employer_orgs_definer" ON "employer_orgs" AS PERMISSIVE FOR ALL TO autopilot_migrator
  USING (created_by = app_current_employer_user()
         OR EXISTS (SELECT 1 FROM employer_memberships m WHERE m.org_id = employer_orgs.id AND m.employer_user_id = app_current_employer_user()))
  WITH CHECK (created_by = app_current_employer_user());
--> statement-breakpoint
-- Accepting an invitation looks it up by token hash; the caller is identified by app.employer_user_id.
CREATE POLICY "employer_invitations_definer" ON "employer_invitations" AS PERMISSIVE FOR ALL TO autopilot_migrator
  USING (app_current_employer_user() IS NOT NULL)
  WITH CHECK (accepted_by = app_current_employer_user());
--> statement-breakpoint
CREATE POLICY "employer_audit_events_definer" ON "employer_audit_events" AS PERMISSIVE FOR INSERT TO autopilot_migrator
  WITH CHECK (employer_user_id = app_current_employer_user());
--> statement-breakpoint
-- The organisation of this transaction, only while the employer user holds a live membership in it
-- and is active. NULL otherwise, so every employer policy returns no row (review condition, #741).
CREATE FUNCTION app_current_employer_org() RETURNS uuid
  LANGUAGE sql STABLE SECURITY DEFINER PARALLEL SAFE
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
  SET app.user_id = ''
  SET app.system_scope = ''
  SET app.staff_id = ''
  SET app.state_transition = ''
  SET app.trace_id = ''
AS $$
  SELECT m.org_id
    FROM employer_memberships m JOIN employer_users u ON u.id = m.employer_user_id
   WHERE m.org_id = nullif(current_setting('app.employer_org_id', true), '')::uuid
     AND m.employer_user_id = app_current_employer_user()
     AND u.status = 'active'
$$;
--> statement-breakpoint
ALTER FUNCTION app_current_employer_org() OWNER TO autopilot_migrator;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app_current_employer_org() FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app_current_employer_org() TO autopilot_employer, autopilot_migrator;
--> statement-breakpoint
-- The shared stand-in opens to the migrator for the caller's own organisation only.
CREATE POLICY "shared_test_copies_definer" ON "shared_test_copies" AS PERMISSIVE FOR SELECT TO autopilot_migrator
  USING (org_id = app_current_employer_org());
--> statement-breakpoint
-- The employer role. Every policy keys on app_current_employer_org() or app_current_employer_user().
GRANT SELECT ("id", "email", "display_name", "status", "created_at") ON "employer_users" TO autopilot_employer;
--> statement-breakpoint
GRANT UPDATE ("display_name") ON "employer_users" TO autopilot_employer;
--> statement-breakpoint
-- A member sees their own row, and the rows of the members of the current organisation.
CREATE POLICY "employer_users_employer" ON "employer_users" AS PERMISSIVE FOR SELECT TO autopilot_employer
  USING (id = app_current_employer_user()
         OR EXISTS (SELECT 1 FROM employer_memberships m WHERE m.employer_user_id = employer_users.id AND m.org_id = app_current_employer_org()));
--> statement-breakpoint
CREATE POLICY "employer_users_employer_update" ON "employer_users" AS PERMISSIVE FOR UPDATE TO autopilot_employer
  USING (id = app_current_employer_user()) WITH CHECK (id = app_current_employer_user());
--> statement-breakpoint
GRANT SELECT ("id", "name", "verification_status", "created_by", "created_at", "updated_at") ON "employer_orgs" TO autopilot_employer;
--> statement-breakpoint
-- UPDATE (name) also lets the last-owner trigger lock the organisation row (SELECT ... FOR UPDATE).
GRANT UPDATE ("name") ON "employer_orgs" TO autopilot_employer;
--> statement-breakpoint
CREATE POLICY "employer_orgs_employer" ON "employer_orgs" AS PERMISSIVE FOR ALL TO autopilot_employer
  USING (id = app_current_employer_org()) WITH CHECK (id = app_current_employer_org());
--> statement-breakpoint
GRANT SELECT, DELETE ON "employer_memberships" TO autopilot_employer;
--> statement-breakpoint
GRANT UPDATE ("role") ON "employer_memberships" TO autopilot_employer;
--> statement-breakpoint
CREATE POLICY "employer_memberships_employer" ON "employer_memberships" AS PERMISSIVE FOR ALL TO autopilot_employer
  USING (org_id = app_current_employer_org()) WITH CHECK (org_id = app_current_employer_org());
--> statement-breakpoint
GRANT SELECT ("id", "org_id", "email", "role", "expires_at", "accepted_at", "accepted_by", "revoked_at", "invited_by", "created_at", "updated_at") ON "employer_invitations" TO autopilot_employer;
--> statement-breakpoint
GRANT INSERT ("org_id", "email", "role", "token_hash", "expires_at", "invited_by") ON "employer_invitations" TO autopilot_employer;
--> statement-breakpoint
GRANT UPDATE ("revoked_at") ON "employer_invitations" TO autopilot_employer;
--> statement-breakpoint
CREATE POLICY "employer_invitations_employer" ON "employer_invitations" AS PERMISSIVE FOR ALL TO autopilot_employer
  USING (org_id = app_current_employer_org())
  WITH CHECK (org_id = app_current_employer_org() AND invited_by = app_current_employer_user());
--> statement-breakpoint
-- Read only, for the current organisation. Only the definer functions write audit rows, with the
-- organisation and user taken from the GUCs, so a handler cannot write another organisation's row.
GRANT SELECT ON "employer_audit_events" TO autopilot_employer;
--> statement-breakpoint
CREATE POLICY "employer_audit_events_employer" ON "employer_audit_events" AS PERMISSIVE FOR SELECT TO autopilot_employer
  USING (org_id = app_current_employer_org());
--> statement-breakpoint
-- An organisation always keeps an owner (D7). The organisation row is locked first, so two
-- concurrent demotions of its last two owners serialise and the second sees the first (#741).
-- A cascade from deleting the organisation itself is allowed.
CREATE FUNCTION app_employer_keep_owner() RETURNS trigger
  LANGUAGE plpgsql SET search_path = pg_catalog, public AS $$
BEGIN
  IF pg_trigger_depth() > 1 THEN
    RETURN CASE WHEN TG_OP = 'DELETE' THEN OLD ELSE NEW END;
  END IF;
  IF OLD.role = 'owner' AND (TG_OP = 'DELETE' OR NEW.role <> 'owner') THEN
    PERFORM 1 FROM employer_orgs WHERE id = OLD.org_id FOR UPDATE;
    IF NOT EXISTS (
      SELECT 1 FROM employer_memberships
       WHERE org_id = OLD.org_id AND role = 'owner' AND employer_user_id <> OLD.employer_user_id
    ) THEN
      RAISE EXCEPTION 'an organisation keeps at least one owner' USING ERRCODE = 'check_violation';
    END IF;
  END IF;
  RETURN CASE WHEN TG_OP = 'DELETE' THEN OLD ELSE NEW END;
END $$;
--> statement-breakpoint
CREATE TRIGGER "employer_memberships_keep_owner" BEFORE UPDATE OF "role" OR DELETE ON "employer_memberships" FOR EACH ROW EXECUTE FUNCTION app_employer_keep_owner();
--> statement-breakpoint
-- withEmployerTx calls this before it sets app.employer_org_id: the caller's role in that
-- organisation, or NULL. The user comes from app.employer_user_id, never from an argument.
CREATE FUNCTION employer_membership_role(p_org uuid) RETURNS text
  LANGUAGE sql STABLE SECURITY DEFINER PARALLEL SAFE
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
  SET app.user_id = ''
  SET app.system_scope = ''
  SET app.staff_id = ''
  SET app.state_transition = ''
  SET app.trace_id = ''
AS $$
  SELECT m.role
    FROM employer_memberships m JOIN employer_users u ON u.id = m.employer_user_id
   WHERE m.org_id = p_org AND m.employer_user_id = app_current_employer_user() AND u.status = 'active'
$$;
--> statement-breakpoint
-- The organisation picker: the caller's own memberships, and nothing about anyone else's.
CREATE FUNCTION employer_orgs_of() RETURNS TABLE (org_id uuid, name text, role text, verification_status text)
  LANGUAGE sql STABLE SECURITY DEFINER PARALLEL SAFE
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
  SET app.user_id = ''
  SET app.system_scope = ''
  SET app.staff_id = ''
  SET app.state_transition = ''
  SET app.trace_id = ''
AS $$
  SELECT o.id, o.name, m.role, o.verification_status
    FROM employer_memberships m
    JOIN employer_orgs o ON o.id = m.org_id
    JOIN employer_users u ON u.id = m.employer_user_id
   WHERE m.employer_user_id = app_current_employer_user() AND u.status = 'active'
   ORDER BY o.name, o.id
$$;
--> statement-breakpoint
-- Creates an organisation with the caller as its only owner, and audits it. Rate limited in the API.
CREATE FUNCTION employer_create_org(p_name text, p_trace text) RETURNS uuid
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
  SET app.user_id = ''
  SET app.system_scope = ''
  SET app.staff_id = ''
  SET app.state_transition = ''
  SET app.trace_id = ''
AS $$
DECLARE
  v_user uuid := app_current_employer_user();
  v_org uuid;
BEGIN
  IF v_user IS NULL OR NOT EXISTS (SELECT 1 FROM employer_users WHERE id = v_user AND status = 'active') THEN
    RAISE EXCEPTION 'an active employer user is required' USING ERRCODE = 'insufficient_privilege';
  END IF;
  INSERT INTO employer_orgs (name, created_by) VALUES (btrim(p_name), v_user) RETURNING id INTO v_org;
  INSERT INTO employer_memberships (org_id, employer_user_id, role) VALUES (v_org, v_user, 'owner');
  INSERT INTO employer_audit_events (org_id, employer_user_id, action, subject_kind, subject_id, trace_id)
    VALUES (v_org, v_user, 'org.create', 'org', v_org::text, p_trace);
  RETURN v_org;
END $$;
--> statement-breakpoint
-- Accepts an invitation for the caller. The token hash must name a pending, unexpired invitation
-- whose email equals the caller's verified email (employer_users.email holds only the provider's
-- verified address, case-folded). Every failure answers NULL, the same for unknown, expired, used,
-- revoked or someone else's (D8). The row is locked, so a token is accepted once.
CREATE FUNCTION employer_accept_invitation(p_token_hash bytea, p_trace text) RETURNS uuid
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
  SET app.user_id = ''
  SET app.system_scope = ''
  SET app.staff_id = ''
  SET app.state_transition = ''
  SET app.trace_id = ''
AS $$
DECLARE
  v_user uuid := app_current_employer_user();
  v_email text;
  v_inv employer_invitations%ROWTYPE;
BEGIN
  SELECT email INTO v_email FROM employer_users WHERE id = v_user AND status = 'active';
  IF v_email IS NULL OR p_token_hash IS NULL THEN
    RETURN NULL;
  END IF;
  SELECT * INTO v_inv FROM employer_invitations
   WHERE token_hash = p_token_hash AND accepted_at IS NULL AND revoked_at IS NULL AND expires_at > now()
   FOR UPDATE;
  IF NOT FOUND OR v_inv.email <> v_email THEN
    RETURN NULL;
  END IF;
  IF EXISTS (SELECT 1 FROM employer_memberships WHERE org_id = v_inv.org_id AND employer_user_id = v_user) THEN
    RETURN NULL;
  END IF;
  UPDATE employer_invitations SET accepted_at = now(), accepted_by = v_user WHERE id = v_inv.id;
  INSERT INTO employer_memberships (org_id, employer_user_id, role) VALUES (v_inv.org_id, v_user, v_inv.role);
  INSERT INTO employer_audit_events (org_id, employer_user_id, action, subject_kind, subject_id, trace_id)
    VALUES (v_inv.org_id, v_user, 'invitation.accept', 'invitation', v_inv.id::text, p_trace);
  RETURN v_inv.org_id;
END $$;
--> statement-breakpoint
-- Audits an action in the current organisation. The organisation and the user come from the GUCs,
-- so a handler cannot write a row for another organisation or another person.
CREATE FUNCTION employer_record_audit(p_action text, p_subject_kind text, p_subject_id text, p_trace text) RETURNS void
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
  SET app.user_id = ''
  SET app.system_scope = ''
  SET app.staff_id = ''
  SET app.state_transition = ''
  SET app.trace_id = ''
AS $$
DECLARE
  v_org uuid := app_current_employer_org();
BEGIN
  IF v_org IS NULL THEN
    RAISE EXCEPTION 'an organisation member is required' USING ERRCODE = 'insufficient_privilege';
  END IF;
  INSERT INTO employer_audit_events (org_id, employer_user_id, action, subject_kind, subject_id, trace_id)
    VALUES (v_org, app_current_employer_user(), p_action, p_subject_kind, p_subject_id, p_trace);
END $$;
--> statement-breakpoint
-- The only read of candidate-shared data (D9, AC 5). It checks the membership, the organisation's
-- verification and the copy's share state, and writes one audit row in the same statement whatever
-- the outcome. A refused read returns NULL. Kinds are a closed list; T-969 adds the real ones.
CREATE FUNCTION employer_read_shared(p_kind text, p_id uuid, p_trace text) RETURNS jsonb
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
  SET app.user_id = ''
  SET app.system_scope = ''
  SET app.staff_id = ''
  SET app.state_transition = ''
  SET app.trace_id = ''
AS $$
DECLARE
  v_org uuid := app_current_employer_org();
  v_status text;
  v_payload jsonb;
BEGIN
  IF v_org IS NULL THEN
    RAISE EXCEPTION 'an organisation member is required' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF p_kind IS DISTINCT FROM 'test_copy' THEN
    RAISE EXCEPTION 'unknown shared kind' USING ERRCODE = 'invalid_parameter_value';
  END IF;
  SELECT verification_status INTO v_status FROM employer_orgs WHERE id = v_org;
  IF v_status IS DISTINCT FROM 'verified' THEN
    INSERT INTO employer_audit_events (org_id, employer_user_id, action, subject_kind, subject_id, trace_id)
      VALUES (v_org, app_current_employer_user(), 'shared.read_refused', p_kind, p_id::text, p_trace);
    RETURN NULL;
  END IF;
  SELECT payload INTO v_payload FROM shared_test_copies
   WHERE id = p_id AND org_id = v_org AND share_state = 'shared';
  INSERT INTO employer_audit_events (org_id, employer_user_id, action, subject_kind, subject_id, trace_id)
    VALUES (v_org, app_current_employer_user(),
            CASE WHEN v_payload IS NULL THEN 'shared.read_missing' ELSE 'shared.read' END,
            p_kind, p_id::text, p_trace);
  RETURN v_payload;
END $$;
--> statement-breakpoint
ALTER FUNCTION employer_membership_role(uuid) OWNER TO autopilot_migrator;
--> statement-breakpoint
ALTER FUNCTION employer_orgs_of() OWNER TO autopilot_migrator;
--> statement-breakpoint
ALTER FUNCTION employer_create_org(text, text) OWNER TO autopilot_migrator;
--> statement-breakpoint
ALTER FUNCTION employer_accept_invitation(bytea, text) OWNER TO autopilot_migrator;
--> statement-breakpoint
ALTER FUNCTION employer_record_audit(text, text, text, text) OWNER TO autopilot_migrator;
--> statement-breakpoint
ALTER FUNCTION employer_read_shared(text, uuid, text) OWNER TO autopilot_migrator;
--> statement-breakpoint
REVOKE ALL ON FUNCTION employer_membership_role(uuid) FROM PUBLIC;
--> statement-breakpoint
REVOKE ALL ON FUNCTION employer_orgs_of() FROM PUBLIC;
--> statement-breakpoint
REVOKE ALL ON FUNCTION employer_create_org(text, text) FROM PUBLIC;
--> statement-breakpoint
REVOKE ALL ON FUNCTION employer_accept_invitation(bytea, text) FROM PUBLIC;
--> statement-breakpoint
REVOKE ALL ON FUNCTION employer_record_audit(text, text, text, text) FROM PUBLIC;
--> statement-breakpoint
REVOKE ALL ON FUNCTION employer_read_shared(text, uuid, text) FROM PUBLIC;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app_employer_keep_owner() FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION employer_membership_role(uuid) TO autopilot_employer;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION employer_orgs_of() TO autopilot_employer;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION employer_create_org(text, text) TO autopilot_employer;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION employer_accept_invitation(bytea, text) TO autopilot_employer;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION employer_record_audit(text, text, text, text) TO autopilot_employer;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION employer_read_shared(text, uuid, text) TO autopilot_employer;
--> statement-breakpoint
COMMENT ON COLUMN "employer_users"."id" IS 'class=S1 flags=';--> statement-breakpoint
COMMENT ON COLUMN "employer_users"."provider_sub" IS 'class=S2 flags=N';--> statement-breakpoint
COMMENT ON COLUMN "employer_users"."email" IS 'class=S2 flags=N';--> statement-breakpoint
COMMENT ON COLUMN "employer_users"."display_name" IS 'class=S2 flags=N';--> statement-breakpoint
COMMENT ON COLUMN "employer_users"."status" IS 'class=S1 flags=';--> statement-breakpoint
COMMENT ON COLUMN "employer_users"."created_at" IS 'class=S1 flags=';--> statement-breakpoint
COMMENT ON COLUMN "employer_users"."updated_at" IS 'class=S1 flags=';--> statement-breakpoint
COMMENT ON COLUMN "employer_orgs"."id" IS 'class=S1 flags=';--> statement-breakpoint
COMMENT ON COLUMN "employer_orgs"."name" IS 'class=S1 flags=';--> statement-breakpoint
COMMENT ON COLUMN "employer_orgs"."verification_status" IS 'class=S1 flags=';--> statement-breakpoint
COMMENT ON COLUMN "employer_orgs"."created_by" IS 'class=S1 flags=';--> statement-breakpoint
COMMENT ON COLUMN "employer_orgs"."created_at" IS 'class=S1 flags=';--> statement-breakpoint
COMMENT ON COLUMN "employer_orgs"."updated_at" IS 'class=S1 flags=';--> statement-breakpoint
COMMENT ON COLUMN "employer_memberships"."org_id" IS 'class=S1 flags=';--> statement-breakpoint
COMMENT ON COLUMN "employer_memberships"."employer_user_id" IS 'class=S1 flags=';--> statement-breakpoint
COMMENT ON COLUMN "employer_memberships"."role" IS 'class=S1 flags=';--> statement-breakpoint
COMMENT ON COLUMN "employer_memberships"."created_at" IS 'class=S1 flags=';--> statement-breakpoint
COMMENT ON COLUMN "employer_memberships"."updated_at" IS 'class=S1 flags=';--> statement-breakpoint
COMMENT ON COLUMN "employer_invitations"."id" IS 'class=S1 flags=';--> statement-breakpoint
COMMENT ON COLUMN "employer_invitations"."org_id" IS 'class=S1 flags=';--> statement-breakpoint
COMMENT ON COLUMN "employer_invitations"."email" IS 'class=S2 flags=N';--> statement-breakpoint
COMMENT ON COLUMN "employer_invitations"."role" IS 'class=S1 flags=';--> statement-breakpoint
COMMENT ON COLUMN "employer_invitations"."token_hash" IS 'class=S2 flags=';--> statement-breakpoint
COMMENT ON COLUMN "employer_invitations"."expires_at" IS 'class=S1 flags=';--> statement-breakpoint
COMMENT ON COLUMN "employer_invitations"."accepted_at" IS 'class=S1 flags=';--> statement-breakpoint
COMMENT ON COLUMN "employer_invitations"."accepted_by" IS 'class=S1 flags=';--> statement-breakpoint
COMMENT ON COLUMN "employer_invitations"."revoked_at" IS 'class=S1 flags=';--> statement-breakpoint
COMMENT ON COLUMN "employer_invitations"."invited_by" IS 'class=S1 flags=';--> statement-breakpoint
COMMENT ON COLUMN "employer_invitations"."created_at" IS 'class=S1 flags=';--> statement-breakpoint
COMMENT ON COLUMN "employer_invitations"."updated_at" IS 'class=S1 flags=';--> statement-breakpoint
COMMENT ON COLUMN "employer_audit_events"."id" IS 'class=S1 flags=';--> statement-breakpoint
COMMENT ON COLUMN "employer_audit_events"."org_id" IS 'class=S1 flags=';--> statement-breakpoint
COMMENT ON COLUMN "employer_audit_events"."employer_user_id" IS 'class=S1 flags=';--> statement-breakpoint
COMMENT ON COLUMN "employer_audit_events"."action" IS 'class=S1 flags=';--> statement-breakpoint
COMMENT ON COLUMN "employer_audit_events"."subject_kind" IS 'class=S1 flags=';--> statement-breakpoint
COMMENT ON COLUMN "employer_audit_events"."subject_id" IS 'class=S1 flags=';--> statement-breakpoint
COMMENT ON COLUMN "employer_audit_events"."trace_id" IS 'class=S0 flags=';--> statement-breakpoint
COMMENT ON COLUMN "employer_audit_events"."created_at" IS 'class=S1 flags=';--> statement-breakpoint
COMMENT ON COLUMN "shared_test_copies"."id" IS 'class=S0 flags=';--> statement-breakpoint
COMMENT ON COLUMN "shared_test_copies"."org_id" IS 'class=S1 flags=';--> statement-breakpoint
COMMENT ON COLUMN "shared_test_copies"."share_state" IS 'class=S1 flags=';--> statement-breakpoint
COMMENT ON COLUMN "shared_test_copies"."payload" IS 'class=S1 flags=F';--> statement-breakpoint
COMMENT ON COLUMN "shared_test_copies"."created_at" IS 'class=S0 flags=';--> statement-breakpoint
COMMENT ON COLUMN "shared_test_copies"."updated_at" IS 'class=S0 flags=';
--> statement-breakpoint
-- Every candidate definer function pins the two employer GUCs to '' (review condition, #741), so
-- none of them can see an employer row through the migrator policies above. The employer
-- functions read them on purpose and are left out by name.
DO $$
DECLARE r record; g text;
BEGIN
  FOREACH g IN ARRAY ARRAY['app.employer_user_id', 'app.employer_org_id']
  LOOP
    FOR r IN
      SELECT p.oid::regprocedure::text AS fn
        FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
       WHERE n.nspname = 'public' AND p.prosecdef
         AND p.proname NOT LIKE 'employer\_%' AND p.proname <> 'app_current_employer_org'
         AND NOT EXISTS (SELECT 1 FROM pg_depend d WHERE d.objid = p.oid AND d.deptype = 'e')
    LOOP
      EXECUTE format('ALTER FUNCTION %s SET %s = ''''', r.fn, g);
    END LOOP;
  END LOOP;
END $$;
