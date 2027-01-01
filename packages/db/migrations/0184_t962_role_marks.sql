CREATE TABLE "user_role_marks" (
	"id" uuid PRIMARY KEY DEFAULT uuid_generate_v7() NOT NULL,
	"user_id" uuid NOT NULL,
	"role_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "user_role_marks_kind_ck" CHECK ("user_role_marks"."kind" in ('saved', 'hidden'))
);
--> statement-breakpoint
ALTER TABLE "user_role_marks" ADD CONSTRAINT "user_role_marks_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "user_role_marks" ADD CONSTRAINT "user_role_marks_role_id_job_roles_id_fk" FOREIGN KEY ("role_id") REFERENCES "public"."job_roles"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "user_role_marks_user_role_kind_key" ON "user_role_marks" USING btree ("user_id","role_id","kind");--> statement-breakpoint
CREATE INDEX "user_role_marks_role_idx" ON "user_role_marks" USING btree ("role_id");--> statement-breakpoint
CREATE INDEX "user_role_marks_hidden_idx" ON "user_role_marks" USING btree ("user_id","role_id") WHERE kind = 'hidden';
--> statement-breakpoint
ALTER TABLE "user_role_marks" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "user_role_marks" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY "user_role_marks_user_isolation" ON "user_role_marks" FOR ALL TO autopilot_app, autopilot_worker USING ("user_id" = app_current_user_id()) WITH CHECK ("user_id" = app_current_user_id());
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE, DELETE ON "user_role_marks" TO autopilot_app;
--> statement-breakpoint
GRANT SELECT ON "user_role_marks" TO autopilot_worker;
--> statement-breakpoint
COMMENT ON COLUMN "user_role_marks"."id" IS 'class=S1 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "user_role_marks"."user_id" IS 'class=S1 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "user_role_marks"."role_id" IS 'class=S0 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "user_role_marks"."kind" IS 'class=S1 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "user_role_marks"."created_at" IS 'class=S1 flags=';
