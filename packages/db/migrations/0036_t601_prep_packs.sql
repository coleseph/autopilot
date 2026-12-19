-- T-601 part 3 (docs/design/T-601.md section 8): interview prep packs and the STAR story bank.
-- Expand only. prep_packs.company_brief (text) stays and is no longer written; a later contract
-- step drops it. Both tables keep their T-101 RLS policies; no new table.
ALTER TABLE "prep_packs" ADD COLUMN "interview_item_id" uuid;--> statement-breakpoint
ALTER TABLE "prep_packs" ADD COLUMN "stage" text DEFAULT 'unknown' NOT NULL;--> statement-breakpoint
ALTER TABLE "prep_packs" ADD COLUMN "status" text DEFAULT 'building' NOT NULL;--> statement-breakpoint
ALTER TABLE "prep_packs" ADD COLUMN "brief_status" text;--> statement-breakpoint
ALTER TABLE "prep_packs" ADD COLUMN "brief" jsonb;--> statement-breakpoint
ALTER TABLE "prep_packs" ADD COLUMN "prompt_versions" jsonb;--> statement-breakpoint
ALTER TABLE "prep_packs" ADD COLUMN "pack_version" integer;--> statement-breakpoint
ALTER TABLE "prep_packs" ADD CONSTRAINT "prep_packs_interview_item_id_interview_items_id_fk" FOREIGN KEY ("interview_item_id") REFERENCES "public"."interview_items"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "prep_packs" ADD CONSTRAINT "prep_packs_stage_ck" CHECK ("prep_packs"."stage" in ('recruiter_screen', 'hiring_manager', 'technical', 'onsite', 'unknown'));--> statement-breakpoint
ALTER TABLE "prep_packs" ADD CONSTRAINT "prep_packs_status_ck" CHECK ("prep_packs"."status" in ('building', 'ready', 'partial', 'failed'));--> statement-breakpoint
ALTER TABLE "prep_packs" ADD CONSTRAINT "prep_packs_brief_status_ck" CHECK ("prep_packs"."brief_status" is null or "prep_packs"."brief_status" in ('ready', 'unavailable', 'thin'));--> statement-breakpoint
CREATE UNIQUE INDEX "prep_packs_user_application_key" ON "prep_packs" USING btree ("user_id","application_id") WHERE application_id is not null;--> statement-breakpoint
ALTER TABLE "story_bank" ADD COLUMN "item_id" uuid;--> statement-breakpoint
ALTER TABLE "story_bank" ADD COLUMN "story_key" text;--> statement-breakpoint
ALTER TABLE "story_bank" ADD COLUMN "competencies" text[];--> statement-breakpoint
ALTER TABLE "story_bank" ADD COLUMN "edited_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "story_bank" ADD COLUMN "hidden_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "story_bank" ADD CONSTRAINT "story_bank_item_id_experience_items_id_fk" FOREIGN KEY ("item_id") REFERENCES "public"."experience_items"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
-- AC 1: a story can't exist without a citation, even through a bug elsewhere. NOT VALID then
-- VALIDATE, so the check does not assume the table is empty.
ALTER TABLE "story_bank" ADD CONSTRAINT "story_bank_cites_facts_ck" CHECK ("story_bank"."fact_ids" is not null and cardinality("story_bank"."fact_ids") > 0) NOT VALID;--> statement-breakpoint
ALTER TABLE "story_bank" VALIDATE CONSTRAINT "story_bank_cites_facts_ck";--> statement-breakpoint
CREATE UNIQUE INDEX "story_bank_user_story_key" ON "story_bank" USING btree ("user_id","story_key") WHERE story_key is not null;--> statement-breakpoint
GRANT SELECT ("interview_item_id", "stage", "status", "brief_status", "prompt_versions", "pack_version") ON "prep_packs" TO autopilot_analytics;--> statement-breakpoint
COMMENT ON COLUMN "prep_packs"."interview_item_id" IS 'class=S1 flags=';--> statement-breakpoint
COMMENT ON COLUMN "prep_packs"."stage" IS 'class=S1 flags=';--> statement-breakpoint
COMMENT ON COLUMN "prep_packs"."status" IS 'class=S1 flags=';--> statement-breakpoint
COMMENT ON COLUMN "prep_packs"."brief_status" IS 'class=S1 flags=';--> statement-breakpoint
COMMENT ON COLUMN "prep_packs"."brief" IS 'class=S1 flags=F';--> statement-breakpoint
COMMENT ON COLUMN "prep_packs"."prompt_versions" IS 'class=S0 flags=';--> statement-breakpoint
COMMENT ON COLUMN "prep_packs"."pack_version" IS 'class=S0 flags=';--> statement-breakpoint
COMMENT ON COLUMN "story_bank"."item_id" IS 'class=S1 flags=';--> statement-breakpoint
COMMENT ON COLUMN "story_bank"."story_key" IS 'class=S0 flags=';--> statement-breakpoint
COMMENT ON COLUMN "story_bank"."competencies" IS 'class=S1 flags=';--> statement-breakpoint
COMMENT ON COLUMN "story_bank"."edited_at" IS 'class=S1 flags=';--> statement-breakpoint
COMMENT ON COLUMN "story_bank"."hidden_at" IS 'class=S1 flags=';--> statement-breakpoint
SELECT app_breakglass_cover();
