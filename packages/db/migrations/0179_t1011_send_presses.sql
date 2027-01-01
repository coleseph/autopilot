-- T-1011: a person's press of Send in our app (expand only). One row is one press for one
-- application at one version. A user-owned table: RLS forced in this migration. The table is only
-- a record until the runner takes pressed applications (T-1011 part 3, behind the T-959 switch).
CREATE TABLE "send_presses" (
	"id" uuid PRIMARY KEY DEFAULT uuid_generate_v7() NOT NULL,
	"user_id" uuid NOT NULL,
	"application_id" uuid NOT NULL,
	"route" text NOT NULL,
	"client" text NOT NULL,
	"draft_version" integer NOT NULL,
	"form_schema_id" uuid NOT NULL,
	"inputs_hash" bytea NOT NULL,
	"view_hash" bytea NOT NULL,
	"statements" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"status" text DEFAULT 'pending' NOT NULL,
	"void_reason" text,
	"attempt_id" uuid,
	"pressed_at" timestamp with time zone DEFAULT now() NOT NULL,
	"settled_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "send_presses_route_ck" CHECK ("send_presses"."route" = 'runner'),
	CONSTRAINT "send_presses_client_ck" CHECK ("send_presses"."client" in ('web', 'mobile')),
	CONSTRAINT "send_presses_version_ck" CHECK ("send_presses"."draft_version" > 0),
	CONSTRAINT "send_presses_hashes_ck" CHECK (octet_length("send_presses"."inputs_hash") = 32 and octet_length("send_presses"."view_hash") = 32),
	CONSTRAINT "send_presses_statements_ck" CHECK (jsonb_typeof("send_presses"."statements") = 'array' and jsonb_array_length("send_presses"."statements") <= 20),
	CONSTRAINT "send_presses_status_ck" CHECK ("send_presses"."status" in ('pending', 'consumed', 'void')),
	CONSTRAINT "send_presses_void_reason_ck" CHECK ("send_presses"."void_reason" in ('revised', 'form_changed', 'switch_closed', 'withdrawn')),
	CONSTRAINT "send_presses_settled_ck" CHECK (("send_presses"."status" = 'pending' and "send_presses"."settled_at" is null and "send_presses"."void_reason" is null and "send_presses"."attempt_id" is null)
        or ("send_presses"."status" = 'consumed' and "send_presses"."settled_at" is not null and "send_presses"."void_reason" is null and "send_presses"."attempt_id" is not null)
        or ("send_presses"."status" = 'void' and "send_presses"."settled_at" is not null and "send_presses"."void_reason" is not null))
);
--> statement-breakpoint
ALTER TABLE "send_presses" ADD CONSTRAINT "send_presses_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "send_presses" ADD CONSTRAINT "send_presses_application_id_applications_id_fk" FOREIGN KEY ("application_id") REFERENCES "public"."applications"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "send_presses" ADD CONSTRAINT "send_presses_form_schema_id_form_schemas_id_fk" FOREIGN KEY ("form_schema_id") REFERENCES "public"."form_schemas"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "send_presses" ADD CONSTRAINT "send_presses_attempt_id_auto_attempts_id_fk" FOREIGN KEY ("attempt_id") REFERENCES "public"."auto_attempts"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "send_presses_pending_key" ON "send_presses" USING btree ("application_id") WHERE status = 'pending';--> statement-breakpoint
CREATE UNIQUE INDEX "send_presses_consumed_key" ON "send_presses" USING btree ("application_id") WHERE status = 'consumed';--> statement-breakpoint
CREATE INDEX "send_presses_user_idx" ON "send_presses" USING btree ("user_id");--> statement-breakpoint
CREATE INDEX "send_presses_application_idx" ON "send_presses" USING btree ("application_id");--> statement-breakpoint
CREATE INDEX "send_presses_form_schema_idx" ON "send_presses" USING btree ("form_schema_id");--> statement-breakpoint
CREATE INDEX "send_presses_attempt_idx" ON "send_presses" USING btree ("attempt_id");
--> statement-breakpoint
CREATE TRIGGER "send_presses_set_updated_at" BEFORE UPDATE ON "send_presses" FOR EACH ROW EXECUTE FUNCTION app_set_updated_at();--> statement-breakpoint
ALTER TABLE "send_presses" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "send_presses" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY "send_presses_user_isolation" ON "send_presses" FOR ALL TO autopilot_app, autopilot_worker USING ("user_id" = app_current_user_id()) WITH CHECK ("user_id" = app_current_user_id());--> statement-breakpoint
-- What a press says is never rewritten: only its outcome columns may change, for both roles.
GRANT SELECT, INSERT ON "send_presses" TO autopilot_app;--> statement-breakpoint
GRANT UPDATE ("status", "void_reason", "settled_at", "attempt_id", "updated_at") ON "send_presses" TO autopilot_app;--> statement-breakpoint
GRANT SELECT ON "send_presses" TO autopilot_worker;--> statement-breakpoint
GRANT UPDATE ("status", "void_reason", "settled_at", "updated_at") ON "send_presses" TO autopilot_worker;--> statement-breakpoint
COMMENT ON COLUMN "send_presses"."id" IS 'class=S1 flags=';--> statement-breakpoint
COMMENT ON COLUMN "send_presses"."user_id" IS 'class=S1 flags=';--> statement-breakpoint
COMMENT ON COLUMN "send_presses"."application_id" IS 'class=S1 flags=';--> statement-breakpoint
COMMENT ON COLUMN "send_presses"."route" IS 'class=S0 flags=';--> statement-breakpoint
COMMENT ON COLUMN "send_presses"."client" IS 'class=S0 flags=';--> statement-breakpoint
COMMENT ON COLUMN "send_presses"."draft_version" IS 'class=S1 flags=';--> statement-breakpoint
COMMENT ON COLUMN "send_presses"."form_schema_id" IS 'class=S0 flags=';--> statement-breakpoint
COMMENT ON COLUMN "send_presses"."inputs_hash" IS 'class=S1 flags=H';--> statement-breakpoint
COMMENT ON COLUMN "send_presses"."view_hash" IS 'class=S1 flags=H';--> statement-breakpoint
COMMENT ON COLUMN "send_presses"."statements" IS 'class=S1 flags=UF';--> statement-breakpoint
COMMENT ON COLUMN "send_presses"."status" IS 'class=S1 flags=';--> statement-breakpoint
COMMENT ON COLUMN "send_presses"."void_reason" IS 'class=S1 flags=';--> statement-breakpoint
COMMENT ON COLUMN "send_presses"."attempt_id" IS 'class=S1 flags=';--> statement-breakpoint
COMMENT ON COLUMN "send_presses"."pressed_at" IS 'class=S1 flags=';--> statement-breakpoint
COMMENT ON COLUMN "send_presses"."settled_at" IS 'class=S1 flags=';--> statement-breakpoint
COMMENT ON COLUMN "send_presses"."created_at" IS 'class=S1 flags=';--> statement-breakpoint
COMMENT ON COLUMN "send_presses"."updated_at" IS 'class=S1 flags=';
