-- T-203 (docs/design/T-203.md section 2): expand-only. New user-owned table resume_imports with RLS, span columns and CHECKs.
CREATE TABLE "resume_imports" (
	"id" uuid PRIMARY KEY DEFAULT uuid_generate_v7() NOT NULL,
	"user_id" uuid NOT NULL,
	"file_id" uuid,
	"status" text DEFAULT 'queued' NOT NULL,
	"error_code" text,
	"extractor_version" text,
	"text_sha256" text,
	"enc_extracted_text" "bytea",
	"text_length" integer,
	"name_check" text,
	"stats" jsonb,
	"prompt_version" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "resume_imports_status_ck" CHECK ("resume_imports"."status" in ('queued', 'extracting', 'parsing', 'merging', 'review', 'done', 'failed')),
	CONSTRAINT "resume_imports_error_code_ck" CHECK ("resume_imports"."error_code" is null or "resume_imports"."error_code" in ('file_not_ready', 'unsupported_file', 'extraction_failed', 'extraction_timeout', 'encrypted_pdf', 'scanned_pdf_no_text', 'xml_entity_rejected', 'empty_text', 'too_long', 'parse_failed', 'parse_unusable', 'budget_exceeded')),
	CONSTRAINT "resume_imports_name_check_ck" CHECK ("resume_imports"."name_check" is null or "resume_imports"."name_check" in ('match', 'mismatch', 'not_found'))
);
--> statement-breakpoint
ALTER TABLE "experience_facts" ADD COLUMN "origin" text DEFAULT 'user' NOT NULL;--> statement-breakpoint
ALTER TABLE "experience_facts" ADD COLUMN "source_import_id" uuid;--> statement-breakpoint
ALTER TABLE "experience_facts" ADD COLUMN "span_start" integer;--> statement-breakpoint
ALTER TABLE "experience_facts" ADD COLUMN "span_end" integer;--> statement-breakpoint
ALTER TABLE "experience_facts" ADD COLUMN "text_hash" text;--> statement-breakpoint
ALTER TABLE "experience_facts" ADD COLUMN "user_edited_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "experience_items" ADD COLUMN "kind" text DEFAULT 'role' NOT NULL;--> statement-breakpoint
ALTER TABLE "experience_items" ADD COLUMN "origin" text DEFAULT 'user' NOT NULL;--> statement-breakpoint
ALTER TABLE "experience_items" ADD COLUMN "source_import_id" uuid;--> statement-breakpoint
ALTER TABLE "experience_items" ADD COLUMN "header_start" integer;--> statement-breakpoint
ALTER TABLE "experience_items" ADD COLUMN "header_end" integer;--> statement-breakpoint
ALTER TABLE "experience_items" ADD COLUMN "match_key" text;--> statement-breakpoint
ALTER TABLE "experience_items" ADD COLUMN "start_precision" text;--> statement-breakpoint
ALTER TABLE "experience_items" ADD COLUMN "end_precision" text;--> statement-breakpoint
ALTER TABLE "experience_items" ADD COLUMN "is_current" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "projects" ADD COLUMN "source_import_id" uuid;--> statement-breakpoint
ALTER TABLE "skills" ADD COLUMN "source_import_id" uuid;--> statement-breakpoint
ALTER TABLE "resume_imports" ADD CONSTRAINT "resume_imports_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "resume_imports" ADD CONSTRAINT "resume_imports_file_id_files_id_fk" FOREIGN KEY ("file_id") REFERENCES "public"."files"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "resume_imports_user_idx" ON "resume_imports" USING btree ("user_id");--> statement-breakpoint
CREATE UNIQUE INDEX "resume_imports_user_file_key" ON "resume_imports" USING btree ("user_id","file_id") WHERE "resume_imports"."file_id" is not null;--> statement-breakpoint
CREATE INDEX "resume_imports_user_text_idx" ON "resume_imports" USING btree ("user_id","text_sha256");--> statement-breakpoint
ALTER TABLE "experience_facts" ADD CONSTRAINT "experience_facts_source_import_id_resume_imports_id_fk" FOREIGN KEY ("source_import_id") REFERENCES "public"."resume_imports"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "experience_items" ADD CONSTRAINT "experience_items_source_import_id_resume_imports_id_fk" FOREIGN KEY ("source_import_id") REFERENCES "public"."resume_imports"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "projects" ADD CONSTRAINT "projects_source_import_id_resume_imports_id_fk" FOREIGN KEY ("source_import_id") REFERENCES "public"."resume_imports"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "skills" ADD CONSTRAINT "skills_source_import_id_resume_imports_id_fk" FOREIGN KEY ("source_import_id") REFERENCES "public"."resume_imports"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "experience_facts_dedupe_idx" ON "experience_facts" USING btree ("user_id","experience_item_id","text_hash");--> statement-breakpoint
CREATE INDEX "experience_items_user_match_idx" ON "experience_items" USING btree ("user_id","match_key");--> statement-breakpoint
CREATE UNIQUE INDEX "skills_user_name_key" ON "skills" USING btree ("user_id",lower("name"));--> statement-breakpoint
ALTER TABLE "experience_facts" ADD CONSTRAINT "experience_facts_origin_ck" CHECK ("experience_facts"."origin" in ('resume', 'user'));--> statement-breakpoint
ALTER TABLE "experience_facts" ADD CONSTRAINT "experience_facts_resume_span_ck" CHECK ("experience_facts"."origin" <> 'resume' or ("experience_facts"."source_import_id" is not null and "experience_facts"."span_start" is not null and "experience_facts"."span_end" is not null and "experience_facts"."span_start" >= 0 and "experience_facts"."span_end" > "experience_facts"."span_start"));--> statement-breakpoint
ALTER TABLE "experience_items" ADD CONSTRAINT "experience_items_kind_ck" CHECK ("experience_items"."kind" in ('role', 'education', 'volunteer'));--> statement-breakpoint
ALTER TABLE "experience_items" ADD CONSTRAINT "experience_items_origin_ck" CHECK ("experience_items"."origin" in ('resume', 'user'));--> statement-breakpoint
ALTER TABLE "experience_items" ADD CONSTRAINT "experience_items_header_span_ck" CHECK (("experience_items"."header_start" is null and "experience_items"."header_end" is null) or ("experience_items"."header_start" is not null and "experience_items"."header_end" is not null and "experience_items"."header_start" >= 0 and "experience_items"."header_end" > "experience_items"."header_start"));--> statement-breakpoint
ALTER TABLE "experience_items" ADD CONSTRAINT "experience_items_precision_ck" CHECK (coalesce("experience_items"."start_precision", 'year') in ('year', 'month') and coalesce("experience_items"."end_precision", 'year') in ('year', 'month'));--> statement-breakpoint
-- T-203 security layer (docs/design/T-203.md section 2), matching 0002's generated pattern.
CREATE TRIGGER "resume_imports_set_updated_at" BEFORE UPDATE ON "resume_imports" FOR EACH ROW EXECUTE FUNCTION app_set_updated_at();
--> statement-breakpoint
ALTER TABLE "resume_imports" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "resume_imports" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY "resume_imports_user_isolation" ON "resume_imports" FOR ALL TO autopilot_app, autopilot_worker USING ("user_id" = app_current_user_id()) WITH CHECK ("user_id" = app_current_user_id());
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE, DELETE ON "resume_imports" TO autopilot_app, autopilot_worker;
--> statement-breakpoint
GRANT SELECT ("id", "user_id", "status", "error_code", "extractor_version", "text_sha256", "text_length", "name_check", "stats", "prompt_version", "created_at", "updated_at") ON "resume_imports" TO autopilot_analytics;
--> statement-breakpoint
COMMENT ON TABLE "resume_imports" IS 'owner=user item=T-203';
--> statement-breakpoint
COMMENT ON COLUMN "resume_imports"."id" IS 'class=S1 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "resume_imports"."user_id" IS 'class=S1 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "resume_imports"."file_id" IS 'class=S2 flags=P';
--> statement-breakpoint
COMMENT ON COLUMN "resume_imports"."status" IS 'class=S1 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "resume_imports"."error_code" IS 'class=S1 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "resume_imports"."extractor_version" IS 'class=S1 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "resume_imports"."text_sha256" IS 'class=S1 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "resume_imports"."enc_extracted_text" IS 'class=S2 flags=EFU';
--> statement-breakpoint
COMMENT ON COLUMN "resume_imports"."text_length" IS 'class=S1 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "resume_imports"."name_check" IS 'class=S1 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "resume_imports"."stats" IS 'class=S1 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "resume_imports"."prompt_version" IS 'class=S1 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "resume_imports"."created_at" IS 'class=S1 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "resume_imports"."updated_at" IS 'class=S1 flags=';
--> statement-breakpoint
GRANT SELECT ("kind", "origin", "source_import_id", "header_start", "header_end", "start_precision", "end_precision", "is_current") ON "experience_items" TO autopilot_analytics;
--> statement-breakpoint
COMMENT ON COLUMN "experience_items"."kind" IS 'class=S1 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "experience_items"."origin" IS 'class=S1 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "experience_items"."source_import_id" IS 'class=S1 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "experience_items"."header_start" IS 'class=S1 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "experience_items"."header_end" IS 'class=S1 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "experience_items"."match_key" IS 'class=S1 flags=F';
--> statement-breakpoint
COMMENT ON COLUMN "experience_items"."start_precision" IS 'class=S1 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "experience_items"."end_precision" IS 'class=S1 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "experience_items"."is_current" IS 'class=S1 flags=';
--> statement-breakpoint
GRANT SELECT ("origin", "source_import_id", "span_start", "span_end", "text_hash", "user_edited_at") ON "experience_facts" TO autopilot_analytics;
--> statement-breakpoint
COMMENT ON COLUMN "experience_facts"."origin" IS 'class=S1 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "experience_facts"."source_import_id" IS 'class=S1 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "experience_facts"."span_start" IS 'class=S1 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "experience_facts"."span_end" IS 'class=S1 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "experience_facts"."text_hash" IS 'class=S1 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "experience_facts"."user_edited_at" IS 'class=S1 flags=';
--> statement-breakpoint
GRANT SELECT ("source_import_id") ON "projects" TO autopilot_analytics;
--> statement-breakpoint
COMMENT ON COLUMN "projects"."source_import_id" IS 'class=S1 flags=';
--> statement-breakpoint
GRANT SELECT ("source_import_id") ON "skills" TO autopilot_analytics;
--> statement-breakpoint
COMMENT ON COLUMN "skills"."source_import_id" IS 'class=S1 flags=';
