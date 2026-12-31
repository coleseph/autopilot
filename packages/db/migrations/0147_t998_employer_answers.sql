-- T-998: the person's current employer and whether to apply there (expand only). A user-owned table:
-- RLS forced in this migration. No row means not asked yet; the send gate refuses until there is one.
CREATE TABLE "employer_answers" (
	"id" uuid PRIMARY KEY DEFAULT uuid_generate_v7() NOT NULL,
	"user_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"answer" text,
	"employer_name" text,
	"name_key" text,
	"company_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "employer_answers_kind_ck" CHECK ("employer_answers"."kind" in ('employer', 'none')),
	CONSTRAINT "employer_answers_answer_ck" CHECK ("employer_answers"."answer" in ('never', 'usual', 'left')),
	CONSTRAINT "employer_answers_shape_ck" CHECK (("employer_answers"."kind" = 'employer' and "employer_answers"."answer" is not null and "employer_answers"."employer_name" is not null and "employer_answers"."name_key" is not null)
        or ("employer_answers"."kind" = 'none' and "employer_answers"."answer" is null and "employer_answers"."employer_name" is null and "employer_answers"."name_key" is null and "employer_answers"."company_id" is null))
);
--> statement-breakpoint
ALTER TABLE "employer_answers" ADD CONSTRAINT "employer_answers_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "employer_answers" ADD CONSTRAINT "employer_answers_company_id_companies_id_fk" FOREIGN KEY ("company_id") REFERENCES "public"."companies"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "employer_answers_user_name_key" ON "employer_answers" USING btree ("user_id","name_key") WHERE kind = 'employer';--> statement-breakpoint
CREATE UNIQUE INDEX "employer_answers_user_none_key" ON "employer_answers" USING btree ("user_id") WHERE kind = 'none';--> statement-breakpoint
CREATE INDEX "employer_answers_user_idx" ON "employer_answers" USING btree ("user_id");--> statement-breakpoint
CREATE INDEX "employer_answers_company_idx" ON "employer_answers" USING btree ("company_id");
--> statement-breakpoint
CREATE TRIGGER "employer_answers_set_updated_at" BEFORE UPDATE ON "employer_answers" FOR EACH ROW EXECUTE FUNCTION app_set_updated_at();--> statement-breakpoint
ALTER TABLE "employer_answers" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "employer_answers" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY "employer_answers_user_isolation" ON "employer_answers" FOR ALL TO autopilot_app, autopilot_worker USING ("user_id" = app_current_user_id()) WITH CHECK ("user_id" = app_current_user_id());--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE, DELETE ON "employer_answers" TO autopilot_app;--> statement-breakpoint
GRANT SELECT ON "employer_answers" TO autopilot_worker;--> statement-breakpoint
COMMENT ON COLUMN "employer_answers"."id" IS 'class=S1 flags=';--> statement-breakpoint
COMMENT ON COLUMN "employer_answers"."user_id" IS 'class=S1 flags=';--> statement-breakpoint
COMMENT ON COLUMN "employer_answers"."kind" IS 'class=S1 flags=';--> statement-breakpoint
COMMENT ON COLUMN "employer_answers"."answer" IS 'class=S1 flags=';--> statement-breakpoint
COMMENT ON COLUMN "employer_answers"."employer_name" IS 'class=S2 flags=FN';--> statement-breakpoint
COMMENT ON COLUMN "employer_answers"."name_key" IS 'class=S2 flags=N';--> statement-breakpoint
COMMENT ON COLUMN "employer_answers"."company_id" IS 'class=S1 flags=';--> statement-breakpoint
COMMENT ON COLUMN "employer_answers"."created_at" IS 'class=S1 flags=';--> statement-breakpoint
COMMENT ON COLUMN "employer_answers"."updated_at" IS 'class=S1 flags=';
