-- T-956 part 3: ask once (docs/design/T-956.md section 5). Expand only.
--
-- field_mapping_confirmations: the person confirmed which intent a form question asks. One row per
-- (user, question key); the matcher trusts that mapping for this user only.
-- question_answers: the person's answer to a plain question (no intent), saved under its question key
-- (ats-core questionKey: the field signature without the ATS part, never truncated, with the options
-- digest). value is S2: redacted in logs and never written to an audit event. A risky or S3-looking
-- question is never saved here (packages/intents questionAnswerVerdict); that is checked before every
-- write. company_id is the employer the answer was given for: a long answer is used again only there,
-- unless reuse_everywhere (build condition 7).
--
-- Users: the app role reads and writes its own rows (RLS on user_id, FORCEd); the worker only reads
-- them, to fill a later form. No analytics grant.
CREATE TABLE "field_mapping_confirmations" (
	"id" uuid PRIMARY KEY DEFAULT uuid_generate_v7() NOT NULL,
	"user_id" uuid NOT NULL,
	"question_key" text NOT NULL,
	"intent_key" text NOT NULL,
	"confirmed_at" timestamp with time zone NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "field_mapping_confirmations_key" UNIQUE("user_id","question_key"),
	CONSTRAINT "field_mapping_confirmations_qkey_ck" CHECK ("field_mapping_confirmations"."question_key" ~ '^q1:[a-z_]+:' and length("field_mapping_confirmations"."question_key") <= 300),
	CONSTRAINT "field_mapping_confirmations_intent_ck" CHECK ("field_mapping_confirmations"."intent_key" ~ '^[a-z][a-z0-9_]{0,63}$')
);
--> statement-breakpoint
ALTER TABLE "field_mapping_confirmations" ADD CONSTRAINT "field_mapping_confirmations_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE TABLE "question_answers" (
	"id" uuid PRIMARY KEY DEFAULT uuid_generate_v7() NOT NULL,
	"user_id" uuid NOT NULL,
	"question_key" text NOT NULL,
	"family" text NOT NULL,
	"value" text NOT NULL,
	"company_id" uuid NOT NULL,
	"reuse_everywhere" boolean DEFAULT false NOT NULL,
	"confirmed_at" timestamp with time zone NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "question_answers_key" UNIQUE("user_id","question_key","company_id"),
	CONSTRAINT "question_answers_qkey_ck" CHECK ("question_answers"."question_key" ~ '^q1:[a-z_]+:' and length("question_answers"."question_key") <= 300),
	CONSTRAINT "question_answers_family_ck" CHECK ("question_answers"."family" in ('text', 'long_text', 'single', 'multi', 'boolean')),
	CONSTRAINT "question_answers_family_key_ck" CHECK (split_part("question_answers"."question_key", ':', 2) = "question_answers"."family"),
	CONSTRAINT "question_answers_value_ck" CHECK (length(btrim("question_answers"."value")) between 1 and 10000)
);
--> statement-breakpoint
ALTER TABLE "question_answers" ADD CONSTRAINT "question_answers_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "question_answers" ADD CONSTRAINT "question_answers_company_id_companies_id_fk" FOREIGN KEY ("company_id") REFERENCES "public"."companies"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "question_answers_lookup_idx" ON "question_answers" USING btree ("user_id","question_key");--> statement-breakpoint
CREATE INDEX "question_answers_company_idx" ON "question_answers" USING btree ("company_id");--> statement-breakpoint
CREATE TRIGGER "field_mapping_confirmations_set_updated_at" BEFORE UPDATE ON "field_mapping_confirmations" FOR EACH ROW EXECUTE FUNCTION app_set_updated_at();--> statement-breakpoint
CREATE TRIGGER "question_answers_set_updated_at" BEFORE UPDATE ON "question_answers" FOR EACH ROW EXECUTE FUNCTION app_set_updated_at();--> statement-breakpoint
ALTER TABLE "field_mapping_confirmations" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "field_mapping_confirmations" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "question_answers" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "question_answers" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY "field_mapping_confirmations_user_isolation" ON "field_mapping_confirmations" FOR ALL TO autopilot_app, autopilot_worker USING ("user_id" = app_current_user_id()) WITH CHECK ("user_id" = app_current_user_id());--> statement-breakpoint
CREATE POLICY "question_answers_user_isolation" ON "question_answers" FOR ALL TO autopilot_app, autopilot_worker USING ("user_id" = app_current_user_id()) WITH CHECK ("user_id" = app_current_user_id());--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE, DELETE ON "field_mapping_confirmations" TO autopilot_app;--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE, DELETE ON "question_answers" TO autopilot_app;--> statement-breakpoint
GRANT SELECT ON "field_mapping_confirmations" TO autopilot_worker;--> statement-breakpoint
GRANT SELECT ON "question_answers" TO autopilot_worker;--> statement-breakpoint
COMMENT ON TABLE "field_mapping_confirmations" IS 'owner=user item=T-956';--> statement-breakpoint
COMMENT ON COLUMN "field_mapping_confirmations"."id" IS 'class=S1 flags=';--> statement-breakpoint
COMMENT ON COLUMN "field_mapping_confirmations"."user_id" IS 'class=S1 flags=';--> statement-breakpoint
COMMENT ON COLUMN "field_mapping_confirmations"."question_key" IS 'class=S0 flags=';--> statement-breakpoint
COMMENT ON COLUMN "field_mapping_confirmations"."intent_key" IS 'class=S0 flags=';--> statement-breakpoint
COMMENT ON COLUMN "field_mapping_confirmations"."confirmed_at" IS 'class=S1 flags=';--> statement-breakpoint
COMMENT ON COLUMN "field_mapping_confirmations"."created_at" IS 'class=S1 flags=';--> statement-breakpoint
COMMENT ON COLUMN "field_mapping_confirmations"."updated_at" IS 'class=S1 flags=';--> statement-breakpoint
COMMENT ON TABLE "question_answers" IS 'owner=user item=T-956';--> statement-breakpoint
COMMENT ON COLUMN "question_answers"."id" IS 'class=S1 flags=';--> statement-breakpoint
COMMENT ON COLUMN "question_answers"."user_id" IS 'class=S1 flags=';--> statement-breakpoint
COMMENT ON COLUMN "question_answers"."question_key" IS 'class=S0 flags=';--> statement-breakpoint
COMMENT ON COLUMN "question_answers"."family" IS 'class=S0 flags=';--> statement-breakpoint
COMMENT ON COLUMN "question_answers"."value" IS 'class=S2 flags=F';--> statement-breakpoint
COMMENT ON COLUMN "question_answers"."company_id" IS 'class=S1 flags=';--> statement-breakpoint
COMMENT ON COLUMN "question_answers"."reuse_everywhere" IS 'class=S1 flags=';--> statement-breakpoint
COMMENT ON COLUMN "question_answers"."confirmed_at" IS 'class=S1 flags=';--> statement-breakpoint
COMMENT ON COLUMN "question_answers"."created_at" IS 'class=S1 flags=';--> statement-breakpoint
COMMENT ON COLUMN "question_answers"."updated_at" IS 'class=S1 flags=';
