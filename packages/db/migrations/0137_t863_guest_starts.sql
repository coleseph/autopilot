-- T-863 part 1 (docs/design/T-863.md D3, D4, D10): the closed area for visitors without an account.
-- Expand only: one new table and one new role.
--
-- - guest_starts: one row per visitor who has stored a fact, sealed under a key that is never in the
--   database. autopilot_guest is the only role that may read it, one row at a time.
-- - autopilot_guest (NOLOGIN, NOBYPASSRLS) holds this table and nothing else. The API's login may
--   SET ROLE to it and never inherits it, as with autopilot_api_system (0084).
-- - The worker sees which rows are idle and may delete them, under two system scopes: guest_sweep
--   (idle for 24 hours, plus the five minutes last_seen_at may lag) and guest_restore (every row, after
--   a restore). It holds no grant on the sealed column in any scope.
-- - No definer function reads this table and autopilot_migrator has no policy on it
--   (guest-role.int.test.ts pins the grants and the policies).
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'autopilot_guest') THEN
    CREATE ROLE autopilot_guest NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'autopilot_app_login') THEN
    GRANT autopilot_guest TO autopilot_app_login WITH INHERIT FALSE, SET TRUE;
  END IF;
END $$;
--> statement-breakpoint
GRANT USAGE ON SCHEMA public TO autopilot_guest;
--> statement-breakpoint
CREATE TABLE "guest_starts" (
	"id" uuid PRIMARY KEY NOT NULL,
	"enc_state" "bytea" NOT NULL,
	"notice_version" integer NOT NULL,
	"resume_notice_version" integer,
	"file_id" uuid,
	"last_seen_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "guest_starts_state_ck" CHECK (octet_length("enc_state") between 34 and 16384),
	CONSTRAINT "guest_starts_notice_ck" CHECK ("notice_version" >= 1 and ("resume_notice_version" is null or "resume_notice_version" >= 1)),
	CONSTRAINT "guest_starts_file_ck" CHECK ("file_id" is null or "resume_notice_version" is not null)
);
--> statement-breakpoint
CREATE INDEX "guest_starts_idle_idx" ON "guest_starts" USING btree ("last_seen_at");
--> statement-breakpoint
CREATE TRIGGER "guest_starts_set_updated_at" BEFORE UPDATE ON "guest_starts" FOR EACH ROW EXECUTE FUNCTION app_set_updated_at();
--> statement-breakpoint
-- The visitor of this transaction, set by withGuestTx. NULL when unset, so RLS returns no rows.
CREATE FUNCTION app_current_guest_id() RETURNS uuid
LANGUAGE sql STABLE PARALLEL SAFE SET search_path = pg_catalog, public AS $$
  SELECT nullif(current_setting('app.guest_id', true), '')::uuid
$$;
--> statement-breakpoint
ALTER TABLE "guest_starts" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "guest_starts" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
GRANT SELECT, INSERT, DELETE ON "guest_starts" TO autopilot_guest;
--> statement-breakpoint
GRANT UPDATE ("enc_state", "notice_version", "resume_notice_version", "file_id", "last_seen_at") ON "guest_starts" TO autopilot_guest;
--> statement-breakpoint
CREATE POLICY "guest_starts_guest" ON "guest_starts" FOR ALL TO autopilot_guest
  USING ("id" = app_current_guest_id()) WITH CHECK ("id" = app_current_guest_id());
--> statement-breakpoint
GRANT SELECT ("id", "file_id", "last_seen_at") ON "guest_starts" TO autopilot_worker;
--> statement-breakpoint
GRANT DELETE ON "guest_starts" TO autopilot_worker;
--> statement-breakpoint
CREATE POLICY "guest_starts_sweep_select" ON "guest_starts" FOR SELECT TO autopilot_worker
  USING (app_current_system_scope() = 'guest_sweep' AND "last_seen_at" < now() - interval '24 hours 5 minutes');
--> statement-breakpoint
CREATE POLICY "guest_starts_sweep_delete" ON "guest_starts" FOR DELETE TO autopilot_worker
  USING (app_current_system_scope() = 'guest_sweep' AND "last_seen_at" < now() - interval '24 hours 5 minutes');
--> statement-breakpoint
CREATE POLICY "guest_starts_restore_select" ON "guest_starts" FOR SELECT TO autopilot_worker
  USING (app_current_system_scope() = 'guest_restore');
--> statement-breakpoint
CREATE POLICY "guest_starts_restore_delete" ON "guest_starts" FOR DELETE TO autopilot_worker
  USING (app_current_system_scope() = 'guest_restore');
--> statement-breakpoint
COMMENT ON TABLE "guest_starts" IS 'owner=system item=T-863';--> statement-breakpoint
COMMENT ON COLUMN "guest_starts"."id" IS 'class=S1 flags=';--> statement-breakpoint
COMMENT ON COLUMN "guest_starts"."enc_state" IS 'class=S2 flags=E';--> statement-breakpoint
COMMENT ON COLUMN "guest_starts"."notice_version" IS 'class=S0 flags=';--> statement-breakpoint
COMMENT ON COLUMN "guest_starts"."resume_notice_version" IS 'class=S0 flags=';--> statement-breakpoint
COMMENT ON COLUMN "guest_starts"."file_id" IS 'class=S1 flags=P';--> statement-breakpoint
COMMENT ON COLUMN "guest_starts"."last_seen_at" IS 'class=S0 flags=';--> statement-breakpoint
COMMENT ON COLUMN "guest_starts"."created_at" IS 'class=S0 flags=';--> statement-breakpoint
COMMENT ON COLUMN "guest_starts"."updated_at" IS 'class=S0 flags=';
