-- T-860 part 2: the staff work queue gets ages. (1) support_boards_unconfirmed_aged is the same list
-- as support_boards_unconfirmed plus when the board was added, so the queue can say how long it has
-- waited. A new function, because changing the return type of the old one would break the release
-- that is still running (expand now, drop the old one in a later release). (2) app_staff_queue_ages
-- is the overdue alarm's read: under system scope ops_metrics, counts and oldest waiting seconds
-- only, for the two kinds that have an age. No id, board or row leaves it.
CREATE FUNCTION support_boards_unconfirmed_aged(p_limit integer)
  RETURNS TABLE (board_id uuid, ats text, slug text, url text, company_name text,
                 people integer, blocked boolean, pending boolean, added_at timestamptz)
  LANGUAGE plpgsql SECURITY DEFINER VOLATILE PARALLEL UNSAFE
  SET search_path = pg_catalog, public
  SET app.billing_lookup = '' SET app.gmail_lookup = '' SET app.auth_lookup = ''
  SET app.audio_sweep = '' SET app.job_closure = '' SET app.llm_budget = '' SET app.notify_lookup = ''
  SET app.files_sweep = '' SET app.outbox_admin = '' SET app.enrich_demand = ''
  SET app.match_fanout = '' SET app.ops_metrics = '' SET app.audit_export = ''
  SET app.email_fingerprint = '' SET app.account_flags = '' SET app.posting_clear = ''
  SET app.push_token_claim = '' SET app.send_pilot = ''
  SET app.employer_user_id = '' SET app.employer_org_id = '' SET app.employer_sign_in = '' SET app.send_health = ''
  SET app.crawl_demand = '' SET app.detail_request = '' SET app.job_archive = '' SET app.invite_redeem = '' SET app.drafted_recovery = '' SET app.employer_claims = ''
  SET app.employer_listing = '' SET app.mail_gate = ''
AS $$
#variable_conflict use_column
DECLARE
  v_staff uuid := nullif(current_setting('app.staff_id', true), '')::uuid;
  v_ok boolean;
BEGIN
  IF v_staff IS NULL THEN
    RAISE EXCEPTION 'support identity required' USING ERRCODE = 'insufficient_privilege';
  END IF;
  PERFORM set_config('app.support_check', 'on', true);
  SELECT true INTO v_ok FROM "staff_users" s
   WHERE s."id" = v_staff AND s."disabled_at" IS NULL AND s."role" = 'admin';
  IF v_ok IS NOT TRUE THEN
    PERFORM set_config('app.support_check', '', true);
    RAISE EXCEPTION 'an active administrator is required' USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN QUERY
    SELECT b."id", b."ats", b."slug", b."url", c."name",
           (SELECT count(*)::integer FROM "user_boards" u WHERE u."board_id" = b."id"),
           b."confirm_blocked_at" IS NOT NULL, b."confirm_pending_at" IS NOT NULL, b."created_at"
      FROM "company_boards" b LEFT JOIN "companies" c ON c."id" = b."company_id"
     WHERE b."confirmed_via" IS NULL AND b."retired_at" IS NULL
     ORDER BY (b."confirm_blocked_at" IS NOT NULL), b."created_at" DESC, b."id"
     LIMIT least(greatest(p_limit, 1), 500);
  PERFORM set_config('app.support_check', '', true);
END $$;--> statement-breakpoint
ALTER FUNCTION support_boards_unconfirmed_aged(integer) OWNER TO autopilot_migrator;--> statement-breakpoint
REVOKE ALL ON FUNCTION support_boards_unconfirmed_aged(integer) FROM PUBLIC;--> statement-breakpoint
GRANT EXECUTE ON FUNCTION support_boards_unconfirmed_aged(integer) TO autopilot_support;--> statement-breakpoint
CREATE FUNCTION app_staff_queue_ages()
  RETURNS TABLE (kind text, waiting integer, oldest_seconds integer)
  LANGUAGE plpgsql SECURITY DEFINER VOLATILE PARALLEL UNSAFE
  SET search_path = pg_catalog, public
  SET app.billing_lookup = '' SET app.gmail_lookup = '' SET app.auth_lookup = ''
  SET app.support_user = '' SET app.support_scope = '' SET app.support_check = ''
  SET app.audio_sweep = '' SET app.job_closure = '' SET app.llm_budget = '' SET app.notify_lookup = ''
  SET app.files_sweep = '' SET app.outbox_admin = '' SET app.match_fanout = '' SET app.enrich_demand = ''
  SET app.ops_metrics = '' SET app.audit_export = ''
  SET app.email_fingerprint = '' SET app.account_flags = '' SET app.posting_clear = ''
  SET app.push_token_claim = '' SET app.send_pilot = ''
  SET app.employer_user_id = '' SET app.employer_org_id = '' SET app.employer_sign_in = '' SET app.send_health = ''
  SET app.crawl_demand = '' SET app.detail_request = '' SET app.job_archive = '' SET app.invite_redeem = '' SET app.drafted_recovery = '' SET app.employer_claims = ''
  SET app.employer_listing = '' SET app.mail_gate = ''
AS $$
BEGIN
  IF app_current_user_id() IS NOT NULL OR app_current_system_scope() IS DISTINCT FROM 'ops_metrics' THEN
    RAISE EXCEPTION 'staff queue ages need system scope ops_metrics and no user' USING ERRCODE = 'insufficient_privilege';
  END IF;
  PERFORM set_config('app.ops_metrics', 'on', true);
  RETURN QUERY
    SELECT 'outbox_dead'::text, count(*)::integer,
           coalesce(max(greatest(0, extract(epoch FROM now() - o."updated_at")))::integer, 0)
      FROM "outbox" o WHERE o."status" = 'dead'
    UNION ALL
    SELECT 'board_unconfirmed'::text, count(*)::integer,
           coalesce(max(greatest(0, extract(epoch FROM now() - b."created_at")))::integer, 0)
      FROM "company_boards" b WHERE b."confirmed_via" IS NULL AND b."retired_at" IS NULL;
  PERFORM set_config('app.ops_metrics', '', true);
END $$;--> statement-breakpoint
ALTER FUNCTION app_staff_queue_ages() OWNER TO autopilot_migrator;--> statement-breakpoint
REVOKE ALL ON FUNCTION app_staff_queue_ages() FROM PUBLIC;--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app_staff_queue_ages() TO autopilot_worker;
