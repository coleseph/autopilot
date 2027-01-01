-- T-1017 (docs/design/T-1013.md section 8): the gate learns whether a forwarding address has a set-up open, so
-- that Gmail's confirmation, which is addressed to the forwarding address and not to +jobs, is let through
-- for that address and only while the set-up is open. The answer is one yes or no; no code, no person.
-- Expand only: the function gains a column.
GRANT SELECT ("mail_address_id", "expires_at") ON "mail_setups" TO autopilot_migrator;
--> statement-breakpoint
CREATE POLICY "mail_setups_mail_gate" ON "mail_setups" FOR SELECT TO autopilot_migrator
  USING (current_setting('app.mail_gate', true) = 'on');
--> statement-breakpoint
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
  PERFORM set_config('app.mail_gate', '', true);
END $$;
--> statement-breakpoint
ALTER FUNCTION app_mail_gate(text) OWNER TO autopilot_migrator;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app_mail_gate(text) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app_mail_gate(text) TO autopilot_mail_gate;

--> statement-breakpoint
DROP FUNCTION app_mail_recipient(text);
--> statement-breakpoint
CREATE FUNCTION app_mail_recipient(p_hash text)
  RETURNS TABLE (user_id uuid, address_id uuid, way text, state text, replaced boolean, jobs_hashes text[], mailbox_hash text, setup_open boolean)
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
    SELECT a."user_id", a."id", a."way", a."state", a."replaced_at" IS NOT NULL,
           ARRAY(SELECT encode(t."jobs_hash", 'hex') FROM "mail_rule_targets" t
                  WHERE a."way" = 'forwarding' AND t."user_id" = a."user_id" ORDER BY 1),
           encode(a."mailbox_hash", 'hex'),
           EXISTS (SELECT 1 FROM "mail_setups" s WHERE s."mail_address_id" = a."id" AND s."expires_at" > now())
      FROM "mail_addresses" a WHERE a."address_hash" = decode(p_hash, 'hex');
  PERFORM set_config('app.mail_gate', '', true);
END $$;
--> statement-breakpoint
ALTER FUNCTION app_mail_recipient(text) OWNER TO autopilot_migrator;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app_mail_recipient(text) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app_mail_recipient(text) TO autopilot_mail;
