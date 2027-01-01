-- T-846 part 2 (expand): intro_versions, the person's saved introduction answers per profile.
-- Two tables, each with its own RLS policy (the person's own rows only); no other table changes.
CREATE TABLE "intro_versions" (
	"id" uuid PRIMARY KEY DEFAULT uuid_generate_v7() NOT NULL,
	"user_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"profile_key" text NOT NULL,
	"pieces" jsonb NOT NULL,
	"spoken_text" text NOT NULL,
	"seconds" integer NOT NULL,
	"fact_ids" uuid[] NOT NULL,
	"edited" boolean DEFAULT false NOT NULL,
	"prompt_version" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "intro_versions_kind_ck" CHECK ("intro_versions"."kind" in ('intro_30', 'intro_90', 'fair_table', 'why_company', 'why_leaving', 'gap', 'career_change')),
	CONSTRAINT "intro_versions_profile_ck" CHECK (char_length("intro_versions"."profile_key") between 1 and 40),
	CONSTRAINT "intro_versions_text_ck" CHECK (char_length("intro_versions"."spoken_text") between 1 and 4000),
	CONSTRAINT "intro_versions_seconds_ck" CHECK ("intro_versions"."seconds" between 1 and 600),
	CONSTRAINT "intro_versions_cites_ck" CHECK ("intro_versions"."edited" or cardinality("intro_versions"."fact_ids") > 0 or "intro_versions"."kind" in ('why_leaving', 'gap', 'career_change', 'why_company'))
);
--> statement-breakpoint
ALTER TABLE "intro_versions" ADD CONSTRAINT "intro_versions_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "intro_versions_user_idx" ON "intro_versions" USING btree ("user_id");--> statement-breakpoint
CREATE INDEX "intro_versions_user_kind_idx" ON "intro_versions" USING btree ("user_id","kind","profile_key");--> statement-breakpoint
CREATE UNIQUE INDEX "intro_versions_id_user_key" ON "intro_versions" USING btree ("id","user_id");--> statement-breakpoint
CREATE TRIGGER "intro_versions_set_updated_at" BEFORE UPDATE ON "intro_versions" FOR EACH ROW EXECUTE FUNCTION app_set_updated_at();
--> statement-breakpoint
ALTER TABLE "intro_versions" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "intro_versions" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY "intro_versions_user_isolation" ON "intro_versions" FOR ALL TO autopilot_app, autopilot_worker USING ("user_id" = app_current_user_id()) WITH CHECK ("user_id" = app_current_user_id());
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE, DELETE ON "intro_versions" TO autopilot_app, autopilot_worker;
--> statement-breakpoint
COMMENT ON TABLE "intro_versions" IS 'owner=user item=T-846';
--> statement-breakpoint
COMMENT ON COLUMN "intro_versions"."id" IS 'class=S1 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "intro_versions"."user_id" IS 'class=S1 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "intro_versions"."kind" IS 'class=S1 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "intro_versions"."profile_key" IS 'class=S1 flags=F';
--> statement-breakpoint
COMMENT ON COLUMN "intro_versions"."pieces" IS 'class=S1 flags=F';
--> statement-breakpoint
COMMENT ON COLUMN "intro_versions"."spoken_text" IS 'class=S1 flags=F';
--> statement-breakpoint
COMMENT ON COLUMN "intro_versions"."seconds" IS 'class=S1 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "intro_versions"."fact_ids" IS 'class=S1 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "intro_versions"."edited" IS 'class=S1 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "intro_versions"."prompt_version" IS 'class=S0 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "intro_versions"."created_at" IS 'class=S1 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "intro_versions"."updated_at" IS 'class=S1 flags=';
--> statement-breakpoint
CREATE TABLE "intro_requests" (
	"id" uuid PRIMARY KEY DEFAULT uuid_generate_v7() NOT NULL,
	"user_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"profile_key" text NOT NULL,
	"job_id" uuid,
	"own_words" text[] NOT NULL,
	"status" text DEFAULT 'queued' NOT NULL,
	"refusal" text,
	"version_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "intro_requests_kind_ck" CHECK ("intro_requests"."kind" in ('intro_30', 'intro_90', 'fair_table', 'why_company', 'why_leaving', 'gap', 'career_change')),
	CONSTRAINT "intro_requests_status_ck" CHECK ("intro_requests"."status" in ('queued', 'ready', 'off_length', 'refused')),
	CONSTRAINT "intro_requests_profile_ck" CHECK (char_length("intro_requests"."profile_key") between 1 and 40),
	CONSTRAINT "intro_requests_words_ck" CHECK (cardinality("intro_requests"."own_words") <= 4)
);
--> statement-breakpoint
ALTER TABLE "intro_requests" ADD CONSTRAINT "intro_requests_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "intro_requests_user_idx" ON "intro_requests" USING btree ("user_id","created_at");
--> statement-breakpoint
CREATE TRIGGER "intro_requests_set_updated_at" BEFORE UPDATE ON "intro_requests" FOR EACH ROW EXECUTE FUNCTION app_set_updated_at();
--> statement-breakpoint
ALTER TABLE "intro_requests" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "intro_requests" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY "intro_requests_user_isolation" ON "intro_requests" FOR ALL TO autopilot_app, autopilot_worker USING ("user_id" = app_current_user_id()) WITH CHECK ("user_id" = app_current_user_id());
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE, DELETE ON "intro_requests" TO autopilot_app, autopilot_worker;
--> statement-breakpoint
COMMENT ON TABLE "intro_requests" IS 'owner=user item=T-846';
--> statement-breakpoint
COMMENT ON COLUMN "intro_requests"."id" IS 'class=S1 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "intro_requests"."user_id" IS 'class=S1 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "intro_requests"."kind" IS 'class=S1 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "intro_requests"."profile_key" IS 'class=S1 flags=F';
--> statement-breakpoint
COMMENT ON COLUMN "intro_requests"."job_id" IS 'class=S0 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "intro_requests"."own_words" IS 'class=S2 flags=F';
--> statement-breakpoint
COMMENT ON COLUMN "intro_requests"."status" IS 'class=S1 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "intro_requests"."refusal" IS 'class=S1 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "intro_requests"."version_id" IS 'class=S1 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "intro_requests"."created_at" IS 'class=S1 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "intro_requests"."updated_at" IS 'class=S1 flags=';
--> statement-breakpoint
CREATE POLICY "intro_requests_retention_select" ON "intro_requests" FOR SELECT TO autopilot_worker USING (app_current_system_scope() = 'retention_purge' AND ("intro_requests"."created_at" < now() - interval '30 days'));
--> statement-breakpoint
CREATE POLICY "intro_requests_retention_delete" ON "intro_requests" FOR DELETE TO autopilot_worker USING (app_current_system_scope() = 'retention_purge' AND ("intro_requests"."created_at" < now() - interval '30 days'));
