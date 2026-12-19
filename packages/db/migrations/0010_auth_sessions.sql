ALTER TABLE "extension_pairings" ADD COLUMN "pairing_id" uuid;--> statement-breakpoint
ALTER TABLE "extension_pairings" ADD COLUMN "used_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN "auth_link_pending" boolean DEFAULT false NOT NULL;--> statement-breakpoint
CREATE INDEX "extension_pairings_family_idx" ON "extension_pairings" USING btree ("refresh_family_id");--> statement-breakpoint
-- T-103: analytics may read the new S1 columns; comments feed the classification drift test.
GRANT SELECT ("auth_link_pending") ON "users" TO autopilot_analytics;--> statement-breakpoint
GRANT SELECT ("pairing_id", "used_at") ON "extension_pairings" TO autopilot_analytics;--> statement-breakpoint
COMMENT ON COLUMN "users"."auth_link_pending" IS 'class=S1 flags=';--> statement-breakpoint
COMMENT ON COLUMN "extension_pairings"."pairing_id" IS 'class=S1 flags=';--> statement-breakpoint
COMMENT ON COLUMN "extension_pairings"."used_at" IS 'class=S1 flags=';--> statement-breakpoint
-- Sign-in resolves a WorkOS identity to our user id before any user is known. Instead of a
-- cross-user SELECT policy for the worker, a SECURITY DEFINER function returns only the id for
-- one provider user id. users is FORCE RLS, so the owner needs a narrow policy that is open only
-- while the function runs (it sets the flag transaction-locally) and applies to no other role.
CREATE OR REPLACE FUNCTION app_auth_user_id(p_workos_user_id text) RETURNS uuid
  LANGUAGE plpgsql SECURITY DEFINER STABLE PARALLEL UNSAFE
  SET search_path = pg_catalog, public
AS $$
DECLARE
  v_id uuid;
BEGIN
  PERFORM set_config('app.auth_lookup', 'on', true);
  SELECT "id" INTO v_id FROM "users" WHERE "workos_user_id" = p_workos_user_id LIMIT 1;
  PERFORM set_config('app.auth_lookup', '', true);
  RETURN v_id;
END;
$$;--> statement-breakpoint
REVOKE ALL ON FUNCTION app_auth_user_id(text) FROM PUBLIC;--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app_auth_user_id(text) TO autopilot_worker;--> statement-breakpoint
CREATE POLICY "users_auth_lookup" ON "users" FOR SELECT TO autopilot_migrator
  USING (current_setting('app.auth_lookup', true) = 'on');
