-- T-975 part 3: the expiry sweeper and the reminder finder (docs/design/T-975.md D5, section 1).
--   * app_visibility_expire removes every expired card, marks the candidate's row `expired` and returns the
--     count and the longest lag between `expires_at` and now, for the alarm (D5: 120 seconds).
--   * app_visibility_due_reminders returns the users whose visibility ends within 7 days or 1 day and bumps
--     reminders_sent, so each reminder goes out once. It returns user ids only to the worker scope.
-- Both run only in the `visibility_expire` system scope and read no fact of a candidate.
GRANT UPDATE ("status", "reminders_sent") ON "candidate_visibility" TO autopilot_migrator;--> statement-breakpoint
-- The sweeper has no user in the session, so it gets its own policy, open only in its scope.
CREATE POLICY "candidate_visibility_expiry" ON "candidate_visibility" FOR ALL TO autopilot_migrator USING (nullif(current_setting('app.system_scope', true), '') = 'visibility_expire') WITH CHECK (nullif(current_setting('app.system_scope', true), '') = 'visibility_expire');--> statement-breakpoint
CREATE FUNCTION app_visibility_expire() RETURNS jsonb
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
  SET app.job_archive = ''
  SET app.employer_user_id = ''
  SET app.employer_org_id = ''
  SET app.crawl_demand = ''
  SET app.detail_request = ''
  SET app.invite_redeem = ''
  SET app.drafted_recovery = ''
  SET app.employer_claims = ''
  SET app.user_id = ''
  SET app.staff_id = ''
  SET app.state_transition = ''
  SET app.trace_id = ''
AS $$
DECLARE
  v_cards integer;
  v_rows integer;
  v_lag integer;
BEGIN
  IF nullif(current_setting('app.system_scope', true), '') IS DISTINCT FROM 'visibility_expire' THEN
    RAISE EXCEPTION 'visibility_expire scope required' USING ERRCODE = 'insufficient_privilege';
  END IF;
  SELECT coalesce(max(extract(epoch FROM now() - expires_at))::integer, 0) INTO v_lag
    FROM candidate_visibility WHERE status = 'active' AND expires_at <= now();
  WITH gone AS (DELETE FROM shared_candidate_cards WHERE expires_at <= now() RETURNING card_id)
    SELECT count(*)::integer INTO v_cards FROM gone;
  UPDATE candidate_visibility SET status = 'expired', card_id = NULL
    WHERE status = 'active' AND expires_at <= now();
  GET DIAGNOSTICS v_rows = ROW_COUNT;
  RETURN jsonb_build_object('expired', v_rows, 'cardsRemoved', v_cards, 'lagSeconds', v_lag);
END
$$;
--> statement-breakpoint
CREATE FUNCTION app_visibility_due_reminders() RETURNS TABLE (user_id uuid, step integer)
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
  SET app.job_archive = ''
  SET app.employer_user_id = ''
  SET app.employer_org_id = ''
  SET app.crawl_demand = ''
  SET app.detail_request = ''
  SET app.invite_redeem = ''
  SET app.drafted_recovery = ''
  SET app.employer_claims = ''
  SET app.user_id = ''
  SET app.staff_id = ''
  SET app.state_transition = ''
  SET app.trace_id = ''
AS $$
BEGIN
  IF nullif(current_setting('app.system_scope', true), '') IS DISTINCT FROM 'visibility_expire' THEN
    RAISE EXCEPTION 'visibility_expire scope required' USING ERRCODE = 'insufficient_privilege';
  END IF;
  -- step 1: the 7-day reminder (reminders_sent 0 -> 1); step 2: the 1-day reminder (1 -> 2). A
  -- candidate who is already inside the last day gets only the second one.
  RETURN QUERY
    WITH due AS (
      SELECT v.user_id AS uid,
             CASE WHEN v.expires_at - now() <= interval '1 day' THEN 2 ELSE 1 END AS s
      FROM candidate_visibility v
      WHERE v.status = 'active' AND v.expires_at > now()
        AND ((v.reminders_sent = 0 AND v.expires_at - now() <= interval '7 days')
          OR (v.reminders_sent < 2 AND v.expires_at - now() <= interval '1 day'))
      FOR UPDATE
    ), bumped AS (
      UPDATE candidate_visibility v SET reminders_sent = due.s FROM due WHERE v.user_id = due.uid
      RETURNING v.user_id AS uid, due.s AS s
    )
    SELECT b.uid, b.s FROM bumped b;
END
$$;
--> statement-breakpoint
ALTER FUNCTION app_visibility_expire() OWNER TO autopilot_migrator;--> statement-breakpoint
ALTER FUNCTION app_visibility_due_reminders() OWNER TO autopilot_migrator;--> statement-breakpoint
REVOKE ALL ON FUNCTION app_visibility_expire() FROM PUBLIC;--> statement-breakpoint
REVOKE ALL ON FUNCTION app_visibility_due_reminders() FROM PUBLIC;--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app_visibility_expire() TO autopilot_worker;--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app_visibility_due_reminders() TO autopilot_worker;
--> statement-breakpoint
-- The candidate's own card, as an employer would see it (the preview), through the card link. The user
-- comes from the session, never from an argument; no other card is reachable.
CREATE FUNCTION app_visibility_my_card() RETURNS jsonb
  LANGUAGE plpgsql SECURITY DEFINER STABLE PARALLEL UNSAFE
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
  SET app.job_archive = ''
  SET app.employer_user_id = ''
  SET app.employer_org_id = ''
  SET app.crawl_demand = ''
  SET app.detail_request = ''
  SET app.invite_redeem = ''
  SET app.drafted_recovery = ''
  SET app.employer_claims = ''
  SET app.staff_id = ''
  SET app.state_transition = ''
  SET app.trace_id = ''
AS $$
DECLARE
  v_user uuid := app_current_user_id();
  v_out jsonb;
BEGIN
  IF v_user IS NULL THEN
    RAISE EXCEPTION 'a signed-in user is required' USING ERRCODE = 'insufficient_privilege';
  END IF;
  SELECT jsonb_build_object('shown', c.visible AND c.expires_at > now(), 'roleFamily', f.name,
           'levelBand', c.level_band, 'regionCode', c.region_code, 'skillKeys', to_jsonb(c.skill_keys),
           'workModes', to_jsonb(c.work_modes), 'relocationOk', c.relocation_ok,
           'activeThisMonth', c.active_this_month)
    INTO v_out
    FROM candidate_visibility v
    JOIN shared_candidate_cards c ON c.card_id = v.card_id
    JOIN title_families f ON f.id = c.role_family_id
    WHERE v.user_id = v_user AND v.status = 'active';
  RETURN v_out;
END
$$;
--> statement-breakpoint
ALTER FUNCTION app_visibility_my_card() OWNER TO autopilot_migrator;--> statement-breakpoint
REVOKE ALL ON FUNCTION app_visibility_my_card() FROM PUBLIC;--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app_visibility_my_card() TO autopilot_app;--> statement-breakpoint
GRANT SELECT ("id", "name") ON "title_families" TO autopilot_migrator;
