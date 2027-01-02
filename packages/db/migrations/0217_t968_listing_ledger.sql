-- T-968 part 4c: the listing worker's embedding calls get a row in the model ledger. Expand only: one
-- function, and what its owner needs for it. autopilot_listing still holds no write grant on any table.
-- The function writes one kind of row only: the shared `embed` route, for no user. Money and tokens cannot
-- be negative, so a row can never make the day's spend look smaller.
GRANT INSERT ("user_id", "route", "model", "effort", "input_tokens", "output_tokens", "cost_usd_micros", "prompt_version", "cache_hit", "outcome", "trace_id", "transport") ON "llm_calls" TO autopilot_migrator;
--> statement-breakpoint
CREATE POLICY "llm_calls_listing_insert" ON "llm_calls" AS PERMISSIVE FOR INSERT TO autopilot_migrator
  WITH CHECK (coalesce(current_setting('app.employer_listing', true), '') = 'on' AND "user_id" IS NULL AND "route" = 'embed');
--> statement-breakpoint
CREATE FUNCTION listing_record_embedding(p_model text, p_tokens bigint, p_cost_micros bigint, p_outcome text, p_transport text, p_trace text) RETURNS void
  LANGUAGE plpgsql SECURITY DEFINER VOLATILE PARALLEL UNSAFE
  SET search_path = pg_catalog, public
  SET app.auth_lookup = ''
  SET app.billing_lookup = ''
  SET app.gmail_lookup = ''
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
  SET app.employer_sign_in = ''
  SET app.send_pilot = ''
  SET app.send_health = ''
  SET app.crawl_demand = ''
  SET app.detail_request = ''
  SET app.job_archive = ''
  SET app.invite_redeem = ''
  SET app.user_id = ''
  SET app.system_scope = ''
  SET app.staff_id = ''
  SET app.state_transition = ''
  SET app.trace_id = ''
  SET app.employer_user_id = ''
  SET app.employer_org_id = ''
  SET app.employer_listing = ''
  SET app.mail_gate = ''
  SET app.employer_claims = ''
  SET app.drafted_recovery = ''
  SET app.route_views = ''
AS $$
BEGIN
  IF p_tokens < 0 OR p_cost_micros < 0 THEN
    RAISE EXCEPTION 'tokens and cost cannot be negative' USING ERRCODE = 'check_violation';
  END IF;
  PERFORM set_config('app.employer_listing', 'on', true);
  INSERT INTO llm_calls (user_id, route, model, effort, input_tokens, output_tokens, cost_usd_micros, prompt_version, cache_hit, outcome, trace_id, transport)
    VALUES (NULL, 'embed', p_model, 'none', p_tokens, 0, p_cost_micros, 'none', false, p_outcome, p_trace, p_transport);
END $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION listing_record_embedding(text, bigint, bigint, text, text, text) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION listing_record_embedding(text, bigint, bigint, text, text, text) TO autopilot_listing;
