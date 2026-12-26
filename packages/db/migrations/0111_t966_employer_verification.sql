-- T-966 part 1 (docs/design/T-966.md, approved in #744): employer verification, the database half.
-- Expand only: two new tables, one new role pair, and two loosened checks on T-965 tables. Nothing
-- an existing role holds is taken away.
--
-- - employer_domain_claims: one organisation's claim on one registrable domain (D1). Only
--   sha256(token) is stored (D9). A partial unique index on the domain where status = 'verified'
--   makes two verified owners impossible in the database (D4). The employer role reads the
--   non-secret columns of its own organisation's claims; the verifier writes the outcome columns.
-- - employer_verification_disputes: staff-only. No role holds a grant on it yet, the employer role
--   never will (build condition 2 on #744); the admin part grants staff access.
-- - autopilot_verifier (NOLOGIN, NOBYPASSRLS) and its login (D7). Its grants are exactly: read and
--   update the claims, read the organisations and update their verification_status, insert audit
--   rows for `verification.*` actions, and read a column list of companies and company_boards. It
--   holds nothing on a candidate table. The one outbox event kind of build condition 2 needs a
--   definer over candidate tables that do not exist yet; it arrives with the lapse path (part 2),
--   and verifier-role.int.test.ts pins the allowlist so that addition shows up in review.
-- - employer_orgs.verification_status gains `lapsed` (D5), and employer_audit_events may carry a
--   null employer_user_id for a `verification.*` action by the verifier, which has no employer user.
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'autopilot_verifier') THEN
    CREATE ROLE autopilot_verifier NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'autopilot_verifier_login') THEN
    CREATE ROLE autopilot_verifier_login LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS INHERIT IN ROLE autopilot_verifier;
  END IF;
END $$;
--> statement-breakpoint
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'rds_iam') THEN
    GRANT rds_iam TO autopilot_verifier_login;
  END IF;
END $$;
--> statement-breakpoint
ALTER ROLE autopilot_verifier_login SET statement_timeout = '30s';
--> statement-breakpoint
ALTER ROLE autopilot_verifier_login SET idle_in_transaction_session_timeout = '60s';
--> statement-breakpoint
GRANT USAGE ON SCHEMA public TO autopilot_verifier;
--> statement-breakpoint
ALTER TABLE "employer_orgs" DROP CONSTRAINT "employer_orgs_verification_ck";
--> statement-breakpoint
ALTER TABLE "employer_orgs" ADD CONSTRAINT "employer_orgs_verification_ck" CHECK ("verification_status" IN ('unverified', 'pending', 'verified', 'rejected', 'lapsed'));
--> statement-breakpoint
ALTER TABLE "employer_audit_events" ALTER COLUMN "employer_user_id" DROP NOT NULL;
--> statement-breakpoint
ALTER TABLE "employer_audit_events" ADD CONSTRAINT "employer_audit_events_actor_ck" CHECK ("employer_user_id" IS NOT NULL OR "action" LIKE 'verification.%');
--> statement-breakpoint
CREATE TABLE "employer_domain_claims" (
	"id" uuid PRIMARY KEY DEFAULT uuid_generate_v7() NOT NULL,
	"org_id" uuid NOT NULL,
	"domain" text NOT NULL,
	"method" text NOT NULL,
	"token_hash" bytea NOT NULL,
	"status" text DEFAULT 'pending' NOT NULL,
	"flags" text[] DEFAULT '{}'::text[] NOT NULL,
	"evidence" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"fail_count" integer DEFAULT 0 NOT NULL,
	"last_checked_at" timestamp with time zone,
	"verified_at" timestamp with time zone,
	"expires_at" timestamp with time zone NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "employer_domain_claims_domain_ck" CHECK ("domain" = lower("domain") AND "domain" ~ '^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$' AND length("domain") <= 253),
	CONSTRAINT "employer_domain_claims_method_ck" CHECK ("method" IN ('dns', 'file')),
	CONSTRAINT "employer_domain_claims_hash_ck" CHECK (octet_length("token_hash") = 32),
	CONSTRAINT "employer_domain_claims_status_ck" CHECK ("status" IN ('pending', 'review', 'verified', 'rejected', 'disputed', 'lapsed', 'expired')),
	CONSTRAINT "employer_domain_claims_flags_ck" CHECK ("flags" <@ ARRAY['free_mail', 'look_alike', 'new_domain', 'no_business_record', 'already_claimed']::text[]),
	CONSTRAINT "employer_domain_claims_evidence_ck" CHECK (jsonb_typeof("evidence") = 'object'),
	CONSTRAINT "employer_domain_claims_fail_ck" CHECK ("fail_count" >= 0),
	CONSTRAINT "employer_domain_claims_verified_ck" CHECK ("status" NOT IN ('verified', 'lapsed') OR "verified_at" IS NOT NULL)
);
--> statement-breakpoint
CREATE TABLE "employer_verification_disputes" (
	"id" uuid PRIMARY KEY DEFAULT uuid_generate_v7() NOT NULL,
	"domain" text NOT NULL,
	"holder_org_id" uuid NOT NULL,
	"claimant_org_id" uuid NOT NULL,
	"status" text DEFAULT 'open' NOT NULL,
	"resolved_by" uuid,
	"reason" text,
	"resolved_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "employer_verification_disputes_status_ck" CHECK ("status" IN ('open', 'resolved')),
	CONSTRAINT "employer_verification_disputes_parties_ck" CHECK ("holder_org_id" <> "claimant_org_id"),
	CONSTRAINT "employer_verification_disputes_resolved_ck" CHECK (("status" = 'resolved') = ("resolved_at" IS NOT NULL AND "resolved_by" IS NOT NULL AND "reason" IS NOT NULL)),
	CONSTRAINT "employer_verification_disputes_reason_ck" CHECK ("reason" IS NULL OR "reason" ~ '^[a-z][a-z_]{0,60}$')
);
--> statement-breakpoint
ALTER TABLE "employer_domain_claims" ADD CONSTRAINT "employer_domain_claims_org_id_employer_orgs_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."employer_orgs"("id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "employer_verification_disputes" ADD CONSTRAINT "employer_verification_disputes_holder_org_id_employer_orgs_id_fk" FOREIGN KEY ("holder_org_id") REFERENCES "public"."employer_orgs"("id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "employer_verification_disputes" ADD CONSTRAINT "employer_verification_disputes_claimant_org_id_employer_orgs_id_fk" FOREIGN KEY ("claimant_org_id") REFERENCES "public"."employer_orgs"("id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
CREATE INDEX "employer_domain_claims_org_idx" ON "employer_domain_claims" USING btree ("org_id");
--> statement-breakpoint
CREATE INDEX "employer_domain_claims_domain_idx" ON "employer_domain_claims" USING btree ("domain");
--> statement-breakpoint
-- Two verified owners of one domain are impossible (D4).
CREATE UNIQUE INDEX "employer_domain_claims_verified_key" ON "employer_domain_claims" USING btree ("domain") WHERE status = 'verified';
--> statement-breakpoint
-- One live claim per organisation and domain; a rejected, lapsed or expired one may be made again.
CREATE UNIQUE INDEX "employer_domain_claims_live_key" ON "employer_domain_claims" USING btree ("org_id", "domain") WHERE status IN ('pending', 'review', 'verified', 'disputed');
--> statement-breakpoint
CREATE INDEX "employer_verification_disputes_holder_idx" ON "employer_verification_disputes" USING btree ("holder_org_id");
--> statement-breakpoint
CREATE INDEX "employer_verification_disputes_claimant_idx" ON "employer_verification_disputes" USING btree ("claimant_org_id");
--> statement-breakpoint
-- One open dispute per domain (build condition 7 on #744): later claimants are listed against it by
-- domain, so dispute spam cannot flood the holder's notices or the staff queue.
CREATE UNIQUE INDEX "employer_verification_disputes_open_key" ON "employer_verification_disputes" USING btree ("domain") WHERE status = 'open';
--> statement-breakpoint
CREATE TRIGGER "employer_domain_claims_set_updated_at" BEFORE UPDATE ON "employer_domain_claims" FOR EACH ROW EXECUTE FUNCTION app_set_updated_at();
--> statement-breakpoint
CREATE TRIGGER "employer_verification_disputes_set_updated_at" BEFORE UPDATE ON "employer_verification_disputes" FOR EACH ROW EXECUTE FUNCTION app_set_updated_at();
--> statement-breakpoint
ALTER TABLE "employer_domain_claims" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "employer_domain_claims" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "employer_verification_disputes" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "employer_verification_disputes" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
-- The employer role: the non-secret columns of its own organisation's claims. Creating a claim
-- (and the one-time token) is the route of part 3; it adds the INSERT grant with its policy.
GRANT SELECT ("id", "org_id", "domain", "method", "status", "flags", "evidence", "fail_count", "last_checked_at", "verified_at", "expires_at", "created_at", "updated_at") ON "employer_domain_claims" TO autopilot_employer;
--> statement-breakpoint
CREATE POLICY "employer_domain_claims_employer" ON "employer_domain_claims" AS PERMISSIVE FOR SELECT TO autopilot_employer
  USING (org_id = app_current_employer_org());
--> statement-breakpoint
-- The verifier (D7): every claim, so it can check them all, and the outcome columns only. It never
-- changes who owns a claim, the domain, the method or the token.
GRANT SELECT ON "employer_domain_claims" TO autopilot_verifier;
--> statement-breakpoint
GRANT UPDATE ("status", "flags", "evidence", "fail_count", "last_checked_at", "verified_at") ON "employer_domain_claims" TO autopilot_verifier;
--> statement-breakpoint
CREATE POLICY "employer_domain_claims_verifier" ON "employer_domain_claims" AS PERMISSIVE FOR ALL TO autopilot_verifier
  USING (true) WITH CHECK (true);
--> statement-breakpoint
GRANT SELECT ("id", "name", "verification_status") ON "employer_orgs" TO autopilot_verifier;
--> statement-breakpoint
GRANT UPDATE ("verification_status") ON "employer_orgs" TO autopilot_verifier;
--> statement-breakpoint
CREATE POLICY "employer_orgs_verifier" ON "employer_orgs" AS PERMISSIVE FOR ALL TO autopilot_verifier
  USING (true) WITH CHECK (true);
--> statement-breakpoint
-- Audit: insert only, only for a verification action with no employer user, never a read.
GRANT INSERT ("org_id", "action", "subject_kind", "subject_id", "trace_id") ON "employer_audit_events" TO autopilot_verifier;
--> statement-breakpoint
CREATE POLICY "employer_audit_events_verifier" ON "employer_audit_events" AS PERMISSIVE FOR INSERT TO autopilot_verifier
  WITH CHECK (employer_user_id IS NULL AND action LIKE 'verification.%' AND org_id IS NOT NULL);
--> statement-breakpoint
-- Company records for E3: the public columns, not the one that names a candidate account.
GRANT SELECT ("id", "name", "normalized_name", "domain") ON "companies" TO autopilot_verifier;
--> statement-breakpoint
GRANT SELECT ("id", "company_id", "ats", "slug", "url", "health", "retired_at") ON "company_boards" TO autopilot_verifier;
--> statement-breakpoint
COMMENT ON COLUMN "employer_domain_claims"."id" IS 'class=S1 flags=';--> statement-breakpoint
COMMENT ON COLUMN "employer_domain_claims"."org_id" IS 'class=S1 flags=';--> statement-breakpoint
COMMENT ON COLUMN "employer_domain_claims"."domain" IS 'class=S1 flags=';--> statement-breakpoint
COMMENT ON COLUMN "employer_domain_claims"."method" IS 'class=S1 flags=';--> statement-breakpoint
COMMENT ON COLUMN "employer_domain_claims"."token_hash" IS 'class=S2 flags=';--> statement-breakpoint
COMMENT ON COLUMN "employer_domain_claims"."status" IS 'class=S1 flags=';--> statement-breakpoint
COMMENT ON COLUMN "employer_domain_claims"."flags" IS 'class=S1 flags=';--> statement-breakpoint
COMMENT ON COLUMN "employer_domain_claims"."evidence" IS 'class=S1 flags=';--> statement-breakpoint
COMMENT ON COLUMN "employer_domain_claims"."fail_count" IS 'class=S1 flags=';--> statement-breakpoint
COMMENT ON COLUMN "employer_domain_claims"."last_checked_at" IS 'class=S1 flags=';--> statement-breakpoint
COMMENT ON COLUMN "employer_domain_claims"."verified_at" IS 'class=S1 flags=';--> statement-breakpoint
COMMENT ON COLUMN "employer_domain_claims"."expires_at" IS 'class=S1 flags=';--> statement-breakpoint
COMMENT ON COLUMN "employer_domain_claims"."created_at" IS 'class=S1 flags=';--> statement-breakpoint
COMMENT ON COLUMN "employer_domain_claims"."updated_at" IS 'class=S1 flags=';--> statement-breakpoint
COMMENT ON COLUMN "employer_verification_disputes"."id" IS 'class=S1 flags=';--> statement-breakpoint
COMMENT ON COLUMN "employer_verification_disputes"."domain" IS 'class=S1 flags=';--> statement-breakpoint
COMMENT ON COLUMN "employer_verification_disputes"."holder_org_id" IS 'class=S1 flags=';--> statement-breakpoint
COMMENT ON COLUMN "employer_verification_disputes"."claimant_org_id" IS 'class=S1 flags=';--> statement-breakpoint
COMMENT ON COLUMN "employer_verification_disputes"."status" IS 'class=S1 flags=';--> statement-breakpoint
COMMENT ON COLUMN "employer_verification_disputes"."resolved_by" IS 'class=S1 flags=';--> statement-breakpoint
COMMENT ON COLUMN "employer_verification_disputes"."reason" IS 'class=S1 flags=';--> statement-breakpoint
COMMENT ON COLUMN "employer_verification_disputes"."resolved_at" IS 'class=S1 flags=';--> statement-breakpoint
COMMENT ON COLUMN "employer_verification_disputes"."created_at" IS 'class=S1 flags=';--> statement-breakpoint
COMMENT ON COLUMN "employer_verification_disputes"."updated_at" IS 'class=S1 flags=';
