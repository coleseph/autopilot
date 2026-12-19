-- T-604 part 1 (docs/design/T-604.md section 6): contacts for the outreach agent and the global
-- suppression list. Expand, then one contract step on contacts_source_ck.
--
-- contacts.email becomes nullable (a person found without a published address is kept with
-- email = null and is not draftable); email_hash is the HMAC of the normalised address, used for
-- suppression and cooldown joins without reading the address. last_used_at drives retention.
ALTER TABLE "contacts" ALTER COLUMN "email" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "contacts" ADD COLUMN "email_hash" "bytea";--> statement-breakpoint
ALTER TABLE "contacts" ADD COLUMN "job_id" uuid;--> statement-breakpoint
ALTER TABLE "contacts" ADD COLUMN "role_bucket" text;--> statement-breakpoint
ALTER TABLE "contacts" ADD COLUMN "last_used_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "contacts" ADD CONSTRAINT "contacts_job_id_jobs_id_fk" FOREIGN KEY ("job_id") REFERENCES "public"."jobs"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "contacts_user_email_hash_key" ON "contacts" USING btree ("user_id","email_hash") WHERE "email_hash" IS NOT NULL;--> statement-breakpoint
-- A discovered person must never be stored with a source we have ruled out. Contract step on the
-- source check: GitHub is not a source (GitHub's acceptable use policy forbids using its data for
-- unsolicited email). The table may hold rows in staging, so the old rows are removed first and
-- the new check is added NOT VALID, then validated, before the old one is dropped. Those rows
-- are personal data about third parties that must not be held, so removing them is intended.
-- contacts has FORCE ROW LEVEL SECURITY, which also filters the owner, so it is lifted for this one
-- statement and restored at once.
ALTER TABLE "contacts" NO FORCE ROW LEVEL SECURITY;--> statement-breakpoint
DELETE FROM "contacts" WHERE "source" IS NULL OR "source" NOT IN ('user', 'company_page');--> statement-breakpoint
ALTER TABLE "contacts" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "contacts" ADD CONSTRAINT "contacts_source_ck2" CHECK ("source" IN ('user', 'company_page')) NOT VALID;--> statement-breakpoint
ALTER TABLE "contacts" VALIDATE CONSTRAINT "contacts_source_ck2";--> statement-breakpoint
ALTER TABLE "contacts" DROP CONSTRAINT "contacts_source_ck";--> statement-breakpoint
ALTER TABLE "contacts" RENAME CONSTRAINT "contacts_source_ck2" TO "contacts_source_ck";--> statement-breakpoint
ALTER TABLE "contacts" ADD CONSTRAINT "contacts_role_bucket_ck" CHECK ("role_bucket" IS NULL OR "role_bucket" IN ('hiring_manager', 'recruiter', 'team_member', 'role_address'));--> statement-breakpoint
-- An address and its hash exist together. NOT VALID: rows from before this migration have no hash
-- (the key lives in Secrets Manager, so SQL cannot compute it); the check applies to every new or
-- changed row, and is validated by the same backfill that hashes old rows.
ALTER TABLE "contacts" ADD CONSTRAINT "contacts_email_hash_ck" CHECK (("email" IS NULL) = ("email_hash" IS NULL)) NOT VALID;--> statement-breakpoint
GRANT SELECT ("job_id", "role_bucket", "last_used_at") ON "contacts" TO autopilot_analytics;--> statement-breakpoint
COMMENT ON COLUMN "contacts"."email_hash" IS 'class=S2 flags=H';--> statement-breakpoint
COMMENT ON COLUMN "contacts"."job_id" IS 'class=S0 flags=';--> statement-breakpoint
COMMENT ON COLUMN "contacts"."role_bucket" IS 'class=S1 flags=';--> statement-breakpoint
COMMENT ON COLUMN "contacts"."last_used_at" IS 'class=S1 flags=';--> statement-breakpoint
-- contact_suppressions is system-owned. The app and worker roles no longer touch the table: they
-- ask two questions through definer functions, so the API can honour a suppression without ever
-- being able to list who opted out.
ALTER TABLE "contact_suppressions" ADD COLUMN "source" text;--> statement-breakpoint
ALTER TABLE "contact_suppressions" ADD COLUMN "key_version" integer DEFAULT 1 NOT NULL;--> statement-breakpoint
ALTER TABLE "contact_suppressions" ADD CONSTRAINT "contact_suppressions_source_ck" CHECK ("source" IS NULL OR "source" IN ('recipient_link', 'recipient_reply', 'user_marked', 'admin'));--> statement-breakpoint
COMMENT ON COLUMN "contact_suppressions"."source" IS 'class=S0 flags=';--> statement-breakpoint
COMMENT ON COLUMN "contact_suppressions"."key_version" IS 'class=S0 flags=';--> statement-breakpoint
REVOKE ALL ON "contact_suppressions" FROM autopilot_worker;--> statement-breakpoint
-- Is any of these hashes suppressed? The caller passes the address hashed under every retained key
-- version (design section 6), so a key rotation never un-suppresses anyone.
-- Definer gate rule (see 0020): every definer function pins every gate to ''.
CREATE OR REPLACE FUNCTION app_contact_is_suppressed(p_hashes bytea[]) RETURNS boolean
  LANGUAGE sql SECURITY DEFINER STABLE PARALLEL UNSAFE
  SET search_path = pg_catalog, public
  SET app.gmail_lookup = '' SET app.auth_lookup = ''
  SET app.support_user = '' SET app.support_scope = '' SET app.support_check = ''
AS $$
  SELECT EXISTS (SELECT 1 FROM "contact_suppressions" WHERE "email_hash" = ANY (p_hashes));
$$;--> statement-breakpoint
-- Records an opt-out. Idempotent. Global: it applies to every user.
CREATE OR REPLACE FUNCTION app_contact_suppress(p_hash bytea, p_source text, p_key_version integer) RETURNS void
  LANGUAGE sql SECURITY DEFINER VOLATILE PARALLEL UNSAFE
  SET search_path = pg_catalog, public
  SET app.gmail_lookup = '' SET app.auth_lookup = ''
  SET app.support_user = '' SET app.support_scope = '' SET app.support_check = ''
AS $$
  INSERT INTO "contact_suppressions" ("email_hash", "source", "key_version")
  VALUES (p_hash, p_source, p_key_version)
  ON CONFLICT ("email_hash") DO NOTHING;
$$;--> statement-breakpoint
REVOKE ALL ON FUNCTION app_contact_is_suppressed(bytea[]) FROM PUBLIC;--> statement-breakpoint
REVOKE ALL ON FUNCTION app_contact_suppress(bytea, text, integer) FROM PUBLIC;--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app_contact_is_suppressed(bytea[]) TO autopilot_app, autopilot_worker;--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app_contact_suppress(bytea, text, integer) TO autopilot_app, autopilot_worker;
