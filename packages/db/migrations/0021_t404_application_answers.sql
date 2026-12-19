-- T-404 (docs/design/T-404.md section 5): expand-only. New user-owned table application_answers, RLS in the same migration.
CREATE TABLE "application_answers" (
	"id" uuid PRIMARY KEY DEFAULT uuid_generate_v7() NOT NULL,
	"user_id" uuid NOT NULL,
	"application_id" uuid NOT NULL,
	"field_signature" text NOT NULL,
	"intent_key" text,
	"decision" text NOT NULL,
	"status" text DEFAULT 'pending' NOT NULL,
	"answer_ref" text,
	"value" text,
	"fact_ids" uuid[],
	"validator_report" jsonb,
	"prompt_version" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "application_answers_decision_ck" CHECK ("application_answers"."decision" in ('stored', 'derive', 'compose_text', 'skip_optional', 'needs_you')),
	CONSTRAINT "application_answers_status_ck" CHECK ("application_answers"."status" in ('pending', 'ready', 'needs_you', 'superseded')),
	CONSTRAINT "application_answers_one_value_ck" CHECK (num_nonnulls("application_answers"."answer_ref", "application_answers"."value") <= 1),
	CONSTRAINT "application_answers_composed_facts_ck" CHECK ("application_answers"."decision" <> 'compose_text' or "application_answers"."status" <> 'ready' or coalesce(cardinality("application_answers"."fact_ids"), 0) >= 1)
);
--> statement-breakpoint
ALTER TABLE "application_answers" ADD CONSTRAINT "application_answers_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "application_answers" ADD CONSTRAINT "application_answers_application_id_applications_id_fk" FOREIGN KEY ("application_id") REFERENCES "public"."applications"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "application_answers_field_key" ON "application_answers" USING btree ("application_id","field_signature");--> statement-breakpoint
CREATE INDEX "application_answers_user_idx" ON "application_answers" USING btree ("user_id");--> statement-breakpoint
-- T-404 security layer, matching 0002's generated pattern.
CREATE TRIGGER "application_answers_set_updated_at" BEFORE UPDATE ON "application_answers" FOR EACH ROW EXECUTE FUNCTION app_set_updated_at();--> statement-breakpoint
ALTER TABLE "application_answers" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "application_answers" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY "application_answers_user_isolation" ON "application_answers" FOR ALL TO autopilot_app, autopilot_worker USING ("user_id" = app_current_user_id()) WITH CHECK ("user_id" = app_current_user_id());--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE, DELETE ON "application_answers" TO autopilot_app, autopilot_worker;--> statement-breakpoint
GRANT SELECT ("id", "user_id", "application_id", "field_signature", "intent_key", "decision", "status", "answer_ref", "fact_ids", "prompt_version", "created_at", "updated_at") ON "application_answers" TO autopilot_analytics;--> statement-breakpoint
COMMENT ON TABLE "application_answers" IS 'owner=user item=T-404';--> statement-breakpoint
COMMENT ON COLUMN "application_answers"."id" IS 'class=S1 flags=';--> statement-breakpoint
COMMENT ON COLUMN "application_answers"."user_id" IS 'class=S1 flags=';--> statement-breakpoint
COMMENT ON COLUMN "application_answers"."application_id" IS 'class=S1 flags=';--> statement-breakpoint
COMMENT ON COLUMN "application_answers"."field_signature" IS 'class=S0 flags=';--> statement-breakpoint
COMMENT ON COLUMN "application_answers"."intent_key" IS 'class=S0 flags=';--> statement-breakpoint
COMMENT ON COLUMN "application_answers"."decision" IS 'class=S1 flags=';--> statement-breakpoint
COMMENT ON COLUMN "application_answers"."status" IS 'class=S1 flags=';--> statement-breakpoint
COMMENT ON COLUMN "application_answers"."answer_ref" IS 'class=S1 flags=';--> statement-breakpoint
COMMENT ON COLUMN "application_answers"."value" IS 'class=S2 flags=F';--> statement-breakpoint
COMMENT ON COLUMN "application_answers"."fact_ids" IS 'class=S1 flags=';--> statement-breakpoint
COMMENT ON COLUMN "application_answers"."validator_report" IS 'class=S1 flags=F';--> statement-breakpoint
COMMENT ON COLUMN "application_answers"."prompt_version" IS 'class=S1 flags=';--> statement-breakpoint
COMMENT ON COLUMN "application_answers"."created_at" IS 'class=S1 flags=';--> statement-breakpoint
COMMENT ON COLUMN "application_answers"."updated_at" IS 'class=S1 flags=';
