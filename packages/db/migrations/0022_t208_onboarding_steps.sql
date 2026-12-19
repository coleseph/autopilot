CREATE TABLE "onboarding_steps" (
	"id" uuid PRIMARY KEY DEFAULT uuid_generate_v7() NOT NULL,
	"user_id" uuid NOT NULL,
	"step" text NOT NULL,
	"outcome" text NOT NULL,
	"completed_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "onboarding_steps_step_ck" CHECK ("onboarding_steps"."step" in ('titles', 'profile', 'resume', 'fact_review', 'standard_questions', 'title_pack', 'targets', 'autonomy', 'inbox', 'extension', 'first_results')),
	CONSTRAINT "onboarding_steps_outcome_ck" CHECK ("onboarding_steps"."outcome" in ('done', 'skipped'))
);
--> statement-breakpoint
ALTER TABLE "onboarding_steps" ADD CONSTRAINT "onboarding_steps_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "onboarding_steps_user_step_key" ON "onboarding_steps" USING btree ("user_id","step");--> statement-breakpoint
CREATE INDEX "onboarding_steps_user_idx" ON "onboarding_steps" USING btree ("user_id");--> statement-breakpoint
-- T-208 security layer, matching 0002's generated pattern for user-owned tables.
CREATE TRIGGER "onboarding_steps_set_updated_at" BEFORE UPDATE ON "onboarding_steps" FOR EACH ROW EXECUTE FUNCTION app_set_updated_at();
--> statement-breakpoint
ALTER TABLE "onboarding_steps" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "onboarding_steps" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY "onboarding_steps_user_isolation" ON "onboarding_steps" FOR ALL TO autopilot_app, autopilot_worker USING ("user_id" = app_current_user_id()) WITH CHECK ("user_id" = app_current_user_id());
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE, DELETE ON "onboarding_steps" TO autopilot_app, autopilot_worker;
--> statement-breakpoint
GRANT SELECT ("id", "user_id", "step", "outcome", "completed_at", "created_at", "updated_at") ON "onboarding_steps" TO autopilot_analytics;
--> statement-breakpoint
CREATE POLICY "onboarding_steps_analytics_read" ON "onboarding_steps" FOR SELECT TO autopilot_analytics USING (true);
--> statement-breakpoint
COMMENT ON TABLE "onboarding_steps" IS 'owner=user item=T-208';
--> statement-breakpoint
COMMENT ON COLUMN "onboarding_steps"."id" IS 'class=S1 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "onboarding_steps"."user_id" IS 'class=S1 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "onboarding_steps"."step" IS 'class=S1 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "onboarding_steps"."outcome" IS 'class=S1 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "onboarding_steps"."completed_at" IS 'class=S1 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "onboarding_steps"."created_at" IS 'class=S1 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "onboarding_steps"."updated_at" IS 'class=S1 flags=';
