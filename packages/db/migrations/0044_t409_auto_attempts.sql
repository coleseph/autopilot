-- T-409 part 1b (docs/design/T-409.md section 11): one row per Auto runner attempt. Expand only.
-- The runner's one-time token is `<user id>.<attempt id>.<secret>`; only the sha256 of the whole
-- token is stored. The API reads the user id from the token to open the user's RLS scope, then
-- matches the hash, so a forged claim reaches only that user's rows and still needs the secret.
-- State only moves forward (trigger below): issued -> bundle_served -> submit_intent -> settled,
-- or to expired before the click. Once `submit_intent` is set the attempt can only settle: the
-- click may have happened, so it is never retried.
CREATE TABLE "auto_attempts" (
	"id" uuid PRIMARY KEY DEFAULT uuid_generate_v7() NOT NULL,
	"user_id" uuid NOT NULL,
	"application_id" uuid NOT NULL,
	"token_hash" text NOT NULL,
	"target_host" text NOT NULL,
	"state" text DEFAULT 'issued' NOT NULL,
	"submit_intent_at" timestamp with time zone,
	"task_arn" text,
	"result" jsonb,
	"expires_at" timestamp with time zone NOT NULL,
	"settled_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "auto_attempts_state_ck" CHECK ("auto_attempts"."state" in ('issued', 'bundle_served', 'submit_intent', 'settled', 'expired')),
	CONSTRAINT "auto_attempts_token_hash_ck" CHECK ("auto_attempts"."token_hash" ~ '^[0-9a-f]{64}$'),
	CONSTRAINT "auto_attempts_intent_ck" CHECK ("auto_attempts"."state" <> 'submit_intent' OR "auto_attempts"."submit_intent_at" is not null)
);
--> statement-breakpoint
ALTER TABLE "auto_attempts" ADD CONSTRAINT "auto_attempts_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "auto_attempts" ADD CONSTRAINT "auto_attempts_application_id_applications_id_fk" FOREIGN KEY ("application_id") REFERENCES "public"."applications"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "auto_attempts_application_idx" ON "auto_attempts" USING btree ("application_id");--> statement-breakpoint
CREATE UNIQUE INDEX "auto_attempts_active_key" ON "auto_attempts" USING btree ("application_id") WHERE "auto_attempts"."state" in ('issued', 'bundle_served', 'submit_intent');--> statement-breakpoint
CREATE TRIGGER "auto_attempts_set_updated_at" BEFORE UPDATE ON "auto_attempts" FOR EACH ROW EXECUTE FUNCTION app_set_updated_at();--> statement-breakpoint
CREATE FUNCTION app_auto_attempts_guard() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public AS $$
BEGIN
  IF NEW."user_id" IS DISTINCT FROM OLD."user_id"
     OR NEW."application_id" IS DISTINCT FROM OLD."application_id"
     OR NEW."token_hash" IS DISTINCT FROM OLD."token_hash"
     OR NEW."target_host" IS DISTINCT FROM OLD."target_host"
     OR NEW."expires_at" IS DISTINCT FROM OLD."expires_at"
     OR NEW."created_at" IS DISTINCT FROM OLD."created_at" THEN
    RAISE EXCEPTION 'auto_attempts identity columns are immutable (T-409)' USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  IF NEW."state" IS DISTINCT FROM OLD."state" AND NOT (
       (OLD."state" = 'issued' AND NEW."state" IN ('bundle_served', 'expired'))
    OR (OLD."state" = 'bundle_served' AND NEW."state" IN ('submit_intent', 'settled', 'expired'))
    OR (OLD."state" = 'submit_intent' AND NEW."state" = 'settled')
  ) THEN
    RAISE EXCEPTION 'auto_attempts cannot move from % to %', OLD."state", NEW."state"
      USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  IF OLD."state" IN ('settled', 'expired') THEN
    RAISE EXCEPTION 'auto_attempts % is final', OLD."state" USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  IF OLD."submit_intent_at" IS NOT NULL AND NEW."submit_intent_at" IS DISTINCT FROM OLD."submit_intent_at" THEN
    RAISE EXCEPTION 'submit_intent_at is write-once' USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  RETURN NEW;
END
$$;--> statement-breakpoint
CREATE TRIGGER "auto_attempts_guard" BEFORE UPDATE ON "auto_attempts" FOR EACH ROW EXECUTE FUNCTION app_auto_attempts_guard();--> statement-breakpoint
ALTER TABLE "auto_attempts" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "auto_attempts" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY "auto_attempts_user_isolation" ON "auto_attempts" FOR ALL TO autopilot_app, autopilot_worker USING ("user_id" = app_current_user_id()) WITH CHECK ("user_id" = app_current_user_id());--> statement-breakpoint
GRANT SELECT ON "auto_attempts" TO autopilot_app, autopilot_worker;--> statement-breakpoint
GRANT INSERT ON "auto_attempts" TO autopilot_worker;--> statement-breakpoint
GRANT UPDATE ("state", "submit_intent_at", "task_arn", "result", "settled_at") ON "auto_attempts" TO autopilot_app, autopilot_worker;--> statement-breakpoint
GRANT SELECT ("id", "user_id", "application_id", "target_host", "state", "submit_intent_at", "task_arn", "result", "expires_at", "settled_at", "created_at", "updated_at") ON "auto_attempts" TO autopilot_analytics;--> statement-breakpoint
COMMENT ON TABLE "auto_attempts" IS 'owner=user item=T-409';--> statement-breakpoint
COMMENT ON COLUMN "auto_attempts"."id" IS 'class=S1 flags=';--> statement-breakpoint
COMMENT ON COLUMN "auto_attempts"."user_id" IS 'class=S1 flags=';--> statement-breakpoint
COMMENT ON COLUMN "auto_attempts"."application_id" IS 'class=S1 flags=';--> statement-breakpoint
COMMENT ON COLUMN "auto_attempts"."token_hash" IS 'class=S2 flags=';--> statement-breakpoint
COMMENT ON COLUMN "auto_attempts"."target_host" IS 'class=S0 flags=';--> statement-breakpoint
COMMENT ON COLUMN "auto_attempts"."state" IS 'class=S1 flags=';--> statement-breakpoint
COMMENT ON COLUMN "auto_attempts"."submit_intent_at" IS 'class=S1 flags=';--> statement-breakpoint
COMMENT ON COLUMN "auto_attempts"."task_arn" IS 'class=S0 flags=';--> statement-breakpoint
COMMENT ON COLUMN "auto_attempts"."result" IS 'class=S1 flags=';--> statement-breakpoint
COMMENT ON COLUMN "auto_attempts"."expires_at" IS 'class=S1 flags=';--> statement-breakpoint
COMMENT ON COLUMN "auto_attempts"."settled_at" IS 'class=S1 flags=';--> statement-breakpoint
COMMENT ON COLUMN "auto_attempts"."created_at" IS 'class=S1 flags=';--> statement-breakpoint
COMMENT ON COLUMN "auto_attempts"."updated_at" IS 'class=S1 flags=';--> statement-breakpoint
SELECT app_breakglass_cover();
