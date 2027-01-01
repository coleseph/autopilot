-- T-1016 section 8: one bounce for a closed address. An address is closed when a sixth one is made or when its
-- account is gone. Of the second only the hash is left. `closed_at` on the hash says when, so that the gate can
-- tell "closed" (a bounce may go) from "unknown" (nobody hears anything) for 12 months. Expand only.
-- Rows that closed before this migration have no date: mail is not live yet, so there are none to carry over.
ALTER TABLE "mail_address_hashes" ADD COLUMN "closed_at" timestamp with time zone;
--> statement-breakpoint
GRANT SELECT ("closed_at"), UPDATE ("closed_at") ON "mail_address_hashes" TO autopilot_migrator;
--> statement-breakpoint
COMMENT ON COLUMN "mail_address_hashes"."closed_at" IS 'class=S1 flags=';
--> statement-breakpoint
CREATE FUNCTION app_mail_address_closed() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER VOLATILE PARALLEL UNSAFE
  SET search_path = pg_catalog, public
  SET app.auth_lookup = '' SET app.billing_lookup = '' SET app.gmail_lookup = '' SET app.support_user = ''
  SET app.support_scope = '' SET app.support_check = '' SET app.audio_sweep = '' SET app.job_closure = ''
  SET app.llm_budget = '' SET app.enrich_demand = '' SET app.notify_lookup = '' SET app.files_sweep = ''
  SET app.outbox_admin = '' SET app.match_fanout = '' SET app.ops_metrics = '' SET app.email_fingerprint = ''
  SET app.audit_export = '' SET app.account_flags = '' SET app.posting_clear = '' SET app.push_token_claim = ''
  SET app.employer_user_id = '' SET app.employer_org_id = '' SET app.employer_sign_in = '' SET app.send_pilot = ''
  SET app.send_health = '' SET app.crawl_demand = '' SET app.detail_request = '' SET app.invite_redeem = ''
  SET app.job_archive = ''
  SET app.mail_gate = ''
  SET app.employer_claims = ''
  SET app.drafted_recovery = ''
  SET app.route_views = ''
  SET app.employer_listing = ''
AS $$
BEGIN
  PERFORM set_config('app.mail_gate', 'on', true);
  UPDATE "mail_address_hashes" SET "closed_at" = now()
   WHERE "address_hash" = OLD."address_hash" AND "closed_at" IS NULL;
  PERFORM set_config('app.mail_gate', '', true);
  RETURN NULL;
END $$;
--> statement-breakpoint
ALTER FUNCTION app_mail_address_closed() OWNER TO autopilot_migrator;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app_mail_address_closed() FROM PUBLIC;
--> statement-breakpoint
CREATE TRIGGER "mail_addresses_closed" AFTER UPDATE OF "state" ON "mail_addresses"
  FOR EACH ROW WHEN (OLD."state" <> 'closed' AND NEW."state" = 'closed') EXECUTE FUNCTION app_mail_address_closed();
--> statement-breakpoint
CREATE TRIGGER "mail_addresses_deleted" AFTER DELETE ON "mail_addresses"
  FOR EACH ROW EXECUTE FUNCTION app_mail_address_closed();
--> statement-breakpoint
-- The gate's answer for an address that is gone but was given: the row is the hash alone (way and state unknown,
-- "closed" for 12 months). After that, and for an address we never gave, the function answers nothing.
DROP FUNCTION app_mail_gate(text);
--> statement-breakpoint
CREATE FUNCTION app_mail_gate(p_hash text) RETURNS TABLE (way text, state text, jobs_hashes text[], mailbox_hash text, setup_open boolean)
  LANGUAGE plpgsql SECURITY DEFINER VOLATILE PARALLEL UNSAFE
  SET search_path = pg_catalog, public
  SET app.auth_lookup = '' SET app.billing_lookup = '' SET app.gmail_lookup = '' SET app.support_user = ''
  SET app.support_scope = '' SET app.support_check = '' SET app.audio_sweep = '' SET app.job_closure = ''
  SET app.llm_budget = '' SET app.enrich_demand = '' SET app.notify_lookup = '' SET app.files_sweep = ''
  SET app.outbox_admin = '' SET app.match_fanout = '' SET app.ops_metrics = '' SET app.email_fingerprint = ''
  SET app.audit_export = '' SET app.account_flags = '' SET app.posting_clear = '' SET app.push_token_claim = ''
  SET app.employer_user_id = '' SET app.employer_org_id = '' SET app.employer_sign_in = '' SET app.send_pilot = ''
  SET app.send_health = '' SET app.crawl_demand = '' SET app.detail_request = '' SET app.invite_redeem = ''
  SET app.job_archive = ''
  SET app.mail_gate = ''
  SET app.employer_claims = ''
  SET app.drafted_recovery = ''
  SET app.route_views = ''
  SET app.employer_listing = ''
AS $$
#variable_conflict use_column
BEGIN
  IF p_hash IS NULL OR p_hash !~ '^[0-9a-f]{64}$' THEN
    RAISE EXCEPTION 'a hash is 64 hex digits' USING ERRCODE = 'check_violation';
  END IF;
  PERFORM set_config('app.mail_gate', 'on', true);
  RETURN QUERY
    SELECT a."way", a."state",
           ARRAY(SELECT encode(t."jobs_hash", 'hex') FROM "mail_rule_targets" t
                  WHERE a."way" = 'forwarding' AND t."user_id" = a."user_id" ORDER BY 1),
           encode(a."mailbox_hash", 'hex'),
           EXISTS (SELECT 1 FROM "mail_setups" s WHERE s."mail_address_id" = a."id" AND s."expires_at" > now())
      FROM "mail_addresses" a WHERE a."address_hash" = decode(p_hash, 'hex');
  IF NOT FOUND THEN
    RETURN QUERY
      SELECT NULL::text, 'closed'::text, ARRAY[]::text[], NULL::text, false
        FROM "mail_address_hashes" h
       WHERE h."address_hash" = decode(p_hash, 'hex') AND h."closed_at" > now() - interval '12 months';
  END IF;
  PERFORM set_config('app.mail_gate', '', true);
END $$;
--> statement-breakpoint
ALTER FUNCTION app_mail_gate(text) OWNER TO autopilot_migrator;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app_mail_gate(text) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app_mail_gate(text) TO autopilot_mail_gate;
