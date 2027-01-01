CREATE TABLE "experience_notes" (
	"id" uuid PRIMARY KEY DEFAULT uuid_generate_v7() NOT NULL,
	"user_id" uuid NOT NULL,
	"label" text NOT NULL,
	"status" text DEFAULT 'reading' NOT NULL,
	"round" integer DEFAULT 1 NOT NULL,
	"asked" text,
	"error_code" text,
	"enc_text" "bytea" NOT NULL,
	"enc_reading" "bytea",
	"wrapped_key" "bytea" NOT NULL,
	"prompt_version" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "experience_notes_label_ck" CHECK ("experience_notes"."label" in ('class_project', 'part_time_job', 'club', 'volunteering', 'other')),
	CONSTRAINT "experience_notes_status_ck" CHECK ("experience_notes"."status" in ('reading', 'question', 'ready', 'failed')),
	CONSTRAINT "experience_notes_round_ck" CHECK ("experience_notes"."round" in (1, 2)),
	CONSTRAINT "experience_notes_asked_ck" CHECK ("experience_notes"."asked" is null or "experience_notes"."asked" in ('did', 'result')),
	CONSTRAINT "experience_notes_error_ck" CHECK (("experience_notes"."status" = 'failed') = ("experience_notes"."error_code" is not null) and ("experience_notes"."error_code" is null or "experience_notes"."error_code" in ('nothing_found', 'read_failed', 'over_budget')))
);
--> statement-breakpoint
ALTER TABLE "experience_notes" ADD CONSTRAINT "experience_notes_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "experience_notes_user_key" ON "experience_notes" USING btree ("user_id");--> statement-breakpoint
-- T-741 part 1: the one open draft of a person who describes their experience in their own words
-- (docs/design/T-741.md D1). Expand only. Words and reading are S2, encrypted under the note's own
-- key (wrapped_key, the import CMK, context purpose experience_note). Kept 24 hours at most.
CREATE TRIGGER "experience_notes_set_updated_at" BEFORE UPDATE ON "experience_notes" FOR EACH ROW EXECUTE FUNCTION app_set_updated_at();--> statement-breakpoint
ALTER TABLE "experience_notes" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "experience_notes" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY "experience_notes_user_isolation" ON "experience_notes" FOR ALL TO autopilot_app, autopilot_worker USING ("user_id" = app_current_user_id()) WITH CHECK ("user_id" = app_current_user_id());--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE, DELETE ON "experience_notes" TO autopilot_app, autopilot_worker;--> statement-breakpoint
GRANT SELECT ("id", "user_id", "label", "status", "round", "asked", "error_code", "prompt_version", "created_at", "updated_at") ON "experience_notes" TO autopilot_analytics;--> statement-breakpoint
COMMENT ON TABLE "experience_notes" IS 'owner=user item=T-741';--> statement-breakpoint
COMMENT ON COLUMN "experience_notes"."id" IS 'class=S1 flags=';--> statement-breakpoint
COMMENT ON COLUMN "experience_notes"."user_id" IS 'class=S1 flags=';--> statement-breakpoint
COMMENT ON COLUMN "experience_notes"."label" IS 'class=S1 flags=';--> statement-breakpoint
COMMENT ON COLUMN "experience_notes"."status" IS 'class=S1 flags=';--> statement-breakpoint
COMMENT ON COLUMN "experience_notes"."round" IS 'class=S1 flags=';--> statement-breakpoint
COMMENT ON COLUMN "experience_notes"."asked" IS 'class=S1 flags=';--> statement-breakpoint
COMMENT ON COLUMN "experience_notes"."error_code" IS 'class=S1 flags=';--> statement-breakpoint
COMMENT ON COLUMN "experience_notes"."enc_text" IS 'class=S2 flags=EFU';--> statement-breakpoint
COMMENT ON COLUMN "experience_notes"."enc_reading" IS 'class=S2 flags=EFU';--> statement-breakpoint
COMMENT ON COLUMN "experience_notes"."wrapped_key" IS 'class=S2 flags=K';--> statement-breakpoint
COMMENT ON COLUMN "experience_notes"."prompt_version" IS 'class=S1 flags=';--> statement-breakpoint
COMMENT ON COLUMN "experience_notes"."created_at" IS 'class=S1 flags=';--> statement-breakpoint
COMMENT ON COLUMN "experience_notes"."updated_at" IS 'class=S1 flags=';--> statement-breakpoint
CREATE POLICY "experience_notes_retention_select" ON "experience_notes" FOR SELECT TO autopilot_worker USING (app_current_system_scope() = 'retention_purge' AND ("experience_notes"."created_at" < now() - interval '24 hours'));--> statement-breakpoint
CREATE POLICY "experience_notes_retention_delete" ON "experience_notes" FOR DELETE TO autopilot_worker USING (app_current_system_scope() = 'retention_purge' AND ("experience_notes"."created_at" < now() - interval '24 hours'));
