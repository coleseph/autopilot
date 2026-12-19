-- T-602 (docs/design/T-602.md section 7): expand-only. practice_sessions gains the answer flow's
-- columns (every new one nullable, so existing rows stay valid), plus the per-user spaced-repetition
-- table (RLS in the same migration) and the global system_checks table the voice flag reads.
-- The audio sweeper's retention policy lands with the sweeper (part 3), not here.
ALTER TABLE "practice_sessions" ADD COLUMN "mode" text;--> statement-breakpoint
ALTER TABLE "practice_sessions" ADD COLUMN "status" text DEFAULT 'awaiting_answer' NOT NULL;--> statement-breakpoint
ALTER TABLE "practice_sessions" ADD COLUMN "question_key" text;--> statement-breakpoint
ALTER TABLE "practice_sessions" ADD COLUMN "question_text" text;--> statement-breakpoint
ALTER TABLE "practice_sessions" ADD COLUMN "duration_ms" integer;--> statement-breakpoint
ALTER TABLE "practice_sessions" ADD COLUMN "metrics" jsonb;--> statement-breakpoint
ALTER TABLE "practice_sessions" ADD COLUMN "judgement" jsonb;--> statement-breakpoint
ALTER TABLE "practice_sessions" ADD COLUMN "score_key" text;--> statement-breakpoint
ALTER TABLE "practice_sessions" ADD COLUMN "rubric_version" integer;--> statement-breakpoint
ALTER TABLE "practice_sessions" ADD COLUMN "stt_provider" text;--> statement-breakpoint
ALTER TABLE "practice_sessions" ADD COLUMN "stt_job_id" uuid;--> statement-breakpoint
ALTER TABLE "practice_sessions" ADD COLUMN "failure" text;--> statement-breakpoint
ALTER TABLE "practice_sessions" ADD CONSTRAINT "practice_sessions_mode_ck" CHECK ("practice_sessions"."mode" IS NULL OR "practice_sessions"."mode" IN ('voice', 'text'));--> statement-breakpoint
ALTER TABLE "practice_sessions" ADD CONSTRAINT "practice_sessions_status_ck" CHECK ("practice_sessions"."status" IN ('awaiting_answer', 'transcribing', 'scoring', 'done', 'failed'));--> statement-breakpoint
ALTER TABLE "practice_sessions" ADD CONSTRAINT "practice_sessions_failure_ck" CHECK ("practice_sessions"."failure" IS NULL OR "practice_sessions"."failure" IN ('stt_failed', 'too_short', 'too_long', 'no_speech', 'score_unavailable'));--> statement-breakpoint
ALTER TABLE "practice_sessions" ADD CONSTRAINT "practice_sessions_question_key_ck" CHECK ("practice_sessions"."question_key" IS NULL OR "practice_sessions"."question_key" ~ '^(pack|req|common):[A-Za-z0-9_-]{1,64}$');--> statement-breakpoint
ALTER TABLE "practice_sessions" ADD CONSTRAINT "practice_sessions_question_text_ck" CHECK ("practice_sessions"."question_text" IS NULL OR char_length("practice_sessions"."question_text") <= 400);--> statement-breakpoint
ALTER TABLE "practice_sessions" ADD CONSTRAINT "practice_sessions_duration_ck" CHECK ("practice_sessions"."duration_ms" IS NULL OR "practice_sessions"."duration_ms" BETWEEN 0 AND 180000);--> statement-breakpoint
CREATE INDEX "practice_sessions_score_key_idx" ON "practice_sessions" USING btree ("user_id","score_key","rubric_version");--> statement-breakpoint
CREATE UNIQUE INDEX "practice_sessions_audio_file_key" ON "practice_sessions" USING btree ("audio_file_id") WHERE "audio_file_id" IS NOT NULL;--> statement-breakpoint
GRANT SELECT ("mode", "status", "question_key", "duration_ms", "metrics", "score_key", "rubric_version", "stt_provider", "stt_job_id", "failure") ON "practice_sessions" TO autopilot_analytics;--> statement-breakpoint
COMMENT ON COLUMN "practice_sessions"."mode" IS 'class=S1 flags=';--> statement-breakpoint
COMMENT ON COLUMN "practice_sessions"."status" IS 'class=S1 flags=';--> statement-breakpoint
COMMENT ON COLUMN "practice_sessions"."question_key" IS 'class=S1 flags=';--> statement-breakpoint
COMMENT ON COLUMN "practice_sessions"."question_text" IS 'class=S1 flags=F';--> statement-breakpoint
COMMENT ON COLUMN "practice_sessions"."duration_ms" IS 'class=S1 flags=';--> statement-breakpoint
COMMENT ON COLUMN "practice_sessions"."metrics" IS 'class=S1 flags=';--> statement-breakpoint
COMMENT ON COLUMN "practice_sessions"."judgement" IS 'class=S2 flags=F';--> statement-breakpoint
COMMENT ON COLUMN "practice_sessions"."score_key" IS 'class=S0 flags=';--> statement-breakpoint
COMMENT ON COLUMN "practice_sessions"."rubric_version" IS 'class=S0 flags=';--> statement-breakpoint
COMMENT ON COLUMN "practice_sessions"."stt_provider" IS 'class=S0 flags=';--> statement-breakpoint
COMMENT ON COLUMN "practice_sessions"."stt_job_id" IS 'class=S1 flags=';--> statement-breakpoint
COMMENT ON COLUMN "practice_sessions"."failure" IS 'class=S1 flags=';--> statement-breakpoint
CREATE TABLE "practice_schedule" (
	"id" uuid PRIMARY KEY DEFAULT uuid_generate_v7() NOT NULL,
	"user_id" uuid NOT NULL,
	"question_key" text NOT NULL,
	"box" integer NOT NULL,
	"due_at" timestamp with time zone NOT NULL,
	"last_score" integer NOT NULL,
	"last_session_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "practice_schedule_box_ck" CHECK ("practice_schedule"."box" BETWEEN 1 AND 5),
	CONSTRAINT "practice_schedule_score_ck" CHECK ("practice_schedule"."last_score" BETWEEN 0 AND 100),
	CONSTRAINT "practice_schedule_question_key_ck" CHECK ("practice_schedule"."question_key" ~ '^(pack|req|common):[A-Za-z0-9_-]{1,64}$')
);
--> statement-breakpoint
ALTER TABLE "practice_schedule" ADD CONSTRAINT "practice_schedule_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "practice_schedule" ADD CONSTRAINT "practice_schedule_last_session_id_practice_sessions_id_fk" FOREIGN KEY ("last_session_id") REFERENCES "public"."practice_sessions"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "practice_schedule_user_question_key" ON "practice_schedule" USING btree ("user_id","question_key");--> statement-breakpoint
CREATE INDEX "practice_schedule_due_idx" ON "practice_schedule" USING btree ("user_id","due_at");--> statement-breakpoint
CREATE TRIGGER "practice_schedule_set_updated_at" BEFORE UPDATE ON "practice_schedule" FOR EACH ROW EXECUTE FUNCTION app_set_updated_at();--> statement-breakpoint
ALTER TABLE "practice_schedule" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "practice_schedule" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY "practice_schedule_user_isolation" ON "practice_schedule" FOR ALL TO autopilot_app, autopilot_worker USING ("user_id" = app_current_user_id()) WITH CHECK ("user_id" = app_current_user_id());--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE, DELETE ON "practice_schedule" TO autopilot_app, autopilot_worker;--> statement-breakpoint
GRANT SELECT ("id", "user_id", "question_key", "box", "due_at", "last_score", "last_session_id", "created_at", "updated_at") ON "practice_schedule" TO autopilot_analytics;--> statement-breakpoint
COMMENT ON TABLE "practice_schedule" IS 'owner=user item=T-602';--> statement-breakpoint
COMMENT ON COLUMN "practice_schedule"."id" IS 'class=S1 flags=';--> statement-breakpoint
COMMENT ON COLUMN "practice_schedule"."user_id" IS 'class=S1 flags=';--> statement-breakpoint
COMMENT ON COLUMN "practice_schedule"."question_key" IS 'class=S1 flags=';--> statement-breakpoint
COMMENT ON COLUMN "practice_schedule"."box" IS 'class=S1 flags=';--> statement-breakpoint
COMMENT ON COLUMN "practice_schedule"."due_at" IS 'class=S1 flags=';--> statement-breakpoint
COMMENT ON COLUMN "practice_schedule"."last_score" IS 'class=S1 flags=';--> statement-breakpoint
COMMENT ON COLUMN "practice_schedule"."last_session_id" IS 'class=S1 flags=';--> statement-breakpoint
COMMENT ON COLUMN "practice_schedule"."created_at" IS 'class=S1 flags=';--> statement-breakpoint
COMMENT ON COLUMN "practice_schedule"."updated_at" IS 'class=S1 flags=';--> statement-breakpoint
CREATE TABLE "system_checks" (
	"name" text PRIMARY KEY NOT NULL,
	"ok" boolean NOT NULL,
	"checked_at" timestamp with time zone NOT NULL,
	"detail_code" text,
	CONSTRAINT "system_checks_name_ck" CHECK ("system_checks"."name" ~ '^[a-z][a-z0-9_]{0,63}$'),
	CONSTRAINT "system_checks_detail_ck" CHECK ("system_checks"."detail_code" IS NULL OR "system_checks"."detail_code" ~ '^[a-z][a-z0-9_]{0,63}$')
);
--> statement-breakpoint
GRANT SELECT ON "system_checks" TO autopilot_app;--> statement-breakpoint
GRANT SELECT ("name", "ok", "checked_at", "detail_code") ON "system_checks" TO autopilot_analytics;--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE ON "system_checks" TO autopilot_worker;--> statement-breakpoint
COMMENT ON TABLE "system_checks" IS 'owner=global item=T-602';--> statement-breakpoint
COMMENT ON COLUMN "system_checks"."name" IS 'class=S0 flags=';--> statement-breakpoint
COMMENT ON COLUMN "system_checks"."ok" IS 'class=S0 flags=';--> statement-breakpoint
COMMENT ON COLUMN "system_checks"."checked_at" IS 'class=S0 flags=';--> statement-breakpoint
COMMENT ON COLUMN "system_checks"."detail_code" IS 'class=S0 flags=';
