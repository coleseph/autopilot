-- T-1018 (docs/design/T-1018.md): Google's 100-user limit is for the whole life of the project, so the
-- limit must count everyone who ever connected, not only the connections that exist now
-- (app_gmail_connection_count). Expand only.
-- gmail_connect_ledger: one row per Gmail connection ever made. It holds the connection id and a date, no
-- person, no address; it is kept on purpose after a disconnect or an account deletion, because Google still
-- counts the person. No policy, no grant: only the two definer functions below touch it.
CREATE TABLE "gmail_connect_ledger" (
  "connection_id" uuid PRIMARY KEY NOT NULL,
  "connected_at" timestamp with time zone DEFAULT now() NOT NULL
);--> statement-breakpoint
REVOKE ALL ON "gmail_connect_ledger" FROM PUBLIC;--> statement-breakpoint
GRANT SELECT ("connection_id", "connected_at") ON "gmail_connect_ledger" TO autopilot_analytics;--> statement-breakpoint
COMMENT ON COLUMN "gmail_connect_ledger"."connection_id" IS 'class=S0 flags=';--> statement-breakpoint
COMMENT ON COLUMN "gmail_connect_ledger"."connected_at" IS 'class=S0 flags=';--> statement-breakpoint
-- app_gmail_ledger_admit: takes one place for a new connection, or refuses when p_cap places are used.
-- Connections that exist but are not in the ledger yet (made before this migration) are entered first.
-- The caller holds the connect advisory lock, so two connects cannot both take the last place.
CREATE FUNCTION app_gmail_ledger_admit(p_connection uuid, p_cap integer) RETURNS boolean
  LANGUAGE plpgsql SECURITY DEFINER VOLATILE PARALLEL UNSAFE
  SET search_path = pg_catalog, public
  SET app.gmail_lookup = ''
  SET app.auth_lookup = ''
  SET app.billing_lookup = ''
  SET app.support_user = ''
  SET app.support_scope = ''
  SET app.support_check = ''
  SET app.audio_sweep = ''
  SET app.job_closure = ''
  SET app.llm_budget = ''
  SET app.enrich_demand = ''
  SET app.notify_lookup = ''
  SET app.files_sweep = ''
  SET app.outbox_admin = ''
  SET app.match_fanout = ''
  SET app.ops_metrics = ''
  SET app.email_fingerprint = ''
  SET app.audit_export = ''
  SET app.account_flags = ''
  SET app.posting_clear = ''
  SET app.push_token_claim = ''
  SET app.employer_user_id = ''
  SET app.employer_org_id = ''
  SET app.employer_sign_in = ''
  SET app.send_pilot = ''
  SET app.send_health = ''
  SET app.crawl_demand = ''
  SET app.detail_request = ''
  SET app.invite_redeem = ''
  SET app.job_archive = ''
  SET app.employer_claims = ''
  SET app.drafted_recovery = ''
AS $$
DECLARE
  v_count integer;
BEGIN
  PERFORM set_config('app.gmail_lookup', 'on', true);
  INSERT INTO "gmail_connect_ledger" ("connection_id", "connected_at")
    SELECT "id", "created_at" FROM "gmail_connections"
    ON CONFLICT DO NOTHING;
  PERFORM set_config('app.gmail_lookup', '', true);
  SELECT count(*)::integer INTO v_count FROM "gmail_connect_ledger";
  IF v_count >= p_cap THEN
    RETURN false;
  END IF;
  INSERT INTO "gmail_connect_ledger" ("connection_id") VALUES (p_connection) ON CONFLICT DO NOTHING;
  RETURN true;
END;
$$;--> statement-breakpoint
ALTER FUNCTION app_gmail_ledger_admit(uuid, integer) OWNER TO autopilot_migrator;--> statement-breakpoint
REVOKE ALL ON FUNCTION app_gmail_ledger_admit(uuid, integer) FROM PUBLIC;--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app_gmail_ledger_admit(uuid, integer) TO autopilot_app, autopilot_worker;--> statement-breakpoint
GRANT SELECT, INSERT ON "gmail_connect_ledger" TO autopilot_migrator;--> statement-breakpoint
-- The function is migrator-owned (like the 0129 ones): it reads only these two columns of the connections, through
-- the gmail_lookup policy that its own set_config opens.
GRANT SELECT ("id", "created_at") ON "gmail_connections" TO autopilot_migrator;
