-- T-963: saved searches and their alerts (expand only). User-owned tables: RLS forced in this migration.
CREATE TABLE "saved_search_alerts" (
	"id" uuid PRIMARY KEY DEFAULT uuid_generate_v7() NOT NULL,
	"user_id" uuid NOT NULL,
	"role_id" uuid NOT NULL,
	"search_id" uuid,
	"found_at" timestamp with time zone DEFAULT now() NOT NULL,
	"read_at" timestamp with time zone,
	"emailed_at" timestamp with time zone,
	"pushed_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "saved_searches" (
	"id" uuid PRIMARY KEY DEFAULT uuid_generate_v7() NOT NULL,
	"user_id" uuid NOT NULL,
	"name" text NOT NULL,
	"filters" jsonb NOT NULL,
	"cadence" text DEFAULT 'daily' NOT NULL,
	"by_email" boolean DEFAULT false NOT NULL,
	"by_push" boolean DEFAULT false NOT NULL,
	"paused" boolean DEFAULT false NOT NULL,
	"seen_seq" bigint DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "saved_searches_cadence_ck" CHECK ("saved_searches"."cadence" in ('instant', 'daily', 'weekly')),
	CONSTRAINT "saved_searches_name_ck" CHECK (char_length("saved_searches"."name") between 1 and 80)
);
--> statement-breakpoint
ALTER TABLE "saved_search_alerts" ADD CONSTRAINT "saved_search_alerts_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "saved_search_alerts" ADD CONSTRAINT "saved_search_alerts_role_id_job_roles_id_fk" FOREIGN KEY ("role_id") REFERENCES "public"."job_roles"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "saved_search_alerts" ADD CONSTRAINT "saved_search_alerts_search_id_saved_searches_id_fk" FOREIGN KEY ("search_id") REFERENCES "public"."saved_searches"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "saved_searches" ADD CONSTRAINT "saved_searches_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "saved_search_alerts_user_role_key" ON "saved_search_alerts" USING btree ("user_id","role_id");--> statement-breakpoint
CREATE INDEX "saved_search_alerts_user_found_idx" ON "saved_search_alerts" USING btree ("user_id","found_at");--> statement-breakpoint
CREATE INDEX "saved_search_alerts_search_idx" ON "saved_search_alerts" USING btree ("search_id");--> statement-breakpoint
CREATE INDEX "saved_search_alerts_role_idx" ON "saved_search_alerts" USING btree ("role_id");--> statement-breakpoint
CREATE INDEX "saved_searches_user_idx" ON "saved_searches" USING btree ("user_id");--> statement-breakpoint
CREATE INDEX "saved_searches_live_idx" ON "saved_searches" USING btree ("seen_seq") WHERE not paused;
--> statement-breakpoint
ALTER TABLE "saved_searches" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "saved_searches" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY "saved_searches_user_isolation" ON "saved_searches" FOR ALL TO autopilot_app, autopilot_worker USING ("user_id" = app_current_user_id()) WITH CHECK ("user_id" = app_current_user_id());
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE, DELETE ON "saved_searches" TO autopilot_app;
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE ON "saved_searches" TO autopilot_worker;
--> statement-breakpoint
CREATE TRIGGER "saved_searches_set_updated_at" BEFORE UPDATE ON "saved_searches" FOR EACH ROW EXECUTE FUNCTION app_set_updated_at();
--> statement-breakpoint
COMMENT ON COLUMN "saved_searches"."id" IS 'class=S1 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "saved_searches"."user_id" IS 'class=S1 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "saved_searches"."name" IS 'class=S2 flags=FN';
--> statement-breakpoint
COMMENT ON COLUMN "saved_searches"."filters" IS 'class=S2 flags=FN';
--> statement-breakpoint
COMMENT ON COLUMN "saved_searches"."cadence" IS 'class=S1 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "saved_searches"."by_email" IS 'class=S1 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "saved_searches"."by_push" IS 'class=S1 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "saved_searches"."paused" IS 'class=S1 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "saved_searches"."seen_seq" IS 'class=S1 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "saved_searches"."created_at" IS 'class=S1 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "saved_searches"."updated_at" IS 'class=S1 flags=';
--> statement-breakpoint
ALTER TABLE "saved_search_alerts" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "saved_search_alerts" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY "saved_search_alerts_user_isolation" ON "saved_search_alerts" FOR ALL TO autopilot_app, autopilot_worker USING ("user_id" = app_current_user_id()) WITH CHECK ("user_id" = app_current_user_id());
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE, DELETE ON "saved_search_alerts" TO autopilot_app;
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE ON "saved_search_alerts" TO autopilot_worker;
--> statement-breakpoint
COMMENT ON COLUMN "saved_search_alerts"."id" IS 'class=S1 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "saved_search_alerts"."user_id" IS 'class=S1 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "saved_search_alerts"."role_id" IS 'class=S0 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "saved_search_alerts"."search_id" IS 'class=S1 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "saved_search_alerts"."found_at" IS 'class=S1 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "saved_search_alerts"."read_at" IS 'class=S1 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "saved_search_alerts"."emailed_at" IS 'class=S1 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "saved_search_alerts"."pushed_at" IS 'class=S1 flags=';
