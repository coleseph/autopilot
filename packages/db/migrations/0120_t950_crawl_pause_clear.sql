-- T-950 part 4: an administrator can lift a crawl pause early (docs/design/T-950.md section 2 D5,
-- docs/runbooks/crawl.md). Expand only: one new function, one widened audit policy, one grant.
--
-- support_crawl_pause_clear(board, ticket): admin role only (a bot check or robots refusal is a
-- site's answer to us, so lifting it is a decision for the administrator who has read it), a ticket
-- reference, at most 20 clears an hour per staff member. In one transaction it
--   * records a 'resumed' event on the board with the pause it lifted, and the trace id,
--   * clears paused_until, paused_reason and pause_count (the board is claimed by the next free
--     worker; a site that refuses again is paused again from the first step, 7 days),
--   * drops the board's host hold when a robots or bot-check refusal made it, so the host is tried,
--   * writes the audit row `crawl.pause_cleared` (actor support:<staff>, no user, target the board,
--     reason = ticket reference).
-- Returns false when the board is not paused.
--
-- support_crawl_paused(limit): admin role only, the paused boards a person can act on (id, connector,
-- slug, host, reason, until, how many pauses in a row), latest-ending pause first. Boards hold no
-- user data, so the read needs no audit row.
--
-- The audit row has no user, so it needs the same migrator-only insert policy as the posting flag
-- clear of 0088, behind the same gate (app.posting_clear, opened by this function for the one
-- INSERT and pinned to '' on every other definer function). The policy now admits exactly two
-- actions; the gate keeps its name so no other session has to pin a new setting.
DROP POLICY "audit_events_support_posting_insert" ON "audit_events";--> statement-breakpoint
CREATE POLICY "audit_events_support_posting_insert" ON "audit_events" FOR INSERT TO autopilot_migrator
  WITH CHECK ("user_id" IS NULL AND "actor" LIKE 'support:%'
    AND "action" IN ('support.posting_flag_clear', 'crawl.pause_cleared')
    AND current_setting('app.posting_clear', true) = 'on');--> statement-breakpoint
-- The functions run as autopilot_migrator, which gets exactly the columns and statements they use.
GRANT SELECT ("id", "ats", "slug", "host_key", "paused_reason", "paused_until", "pause_count", "lease_seq", "retired_at"),
      UPDATE ("paused_until", "paused_reason", "pause_count") ON "company_boards" TO autopilot_migrator;--> statement-breakpoint
GRANT INSERT ("board_id", "kind", "reason", "pause_count", "paused_until", "lease_seq", "trace_id")
  ON "crawl_board_events" TO autopilot_migrator;--> statement-breakpoint
GRANT SELECT ("host_key", "reason"), DELETE ON "crawl_host_holds" TO autopilot_migrator;--> statement-breakpoint
-- The hourly limit counts a staff member's own clears, so the function reads those user-less rows,
-- behind the same gate and nothing else of the audit log.
CREATE POLICY "audit_events_support_crawl_select" ON "audit_events" FOR SELECT TO autopilot_migrator
  USING ("user_id" IS NULL AND "action" = 'crawl.pause_cleared' AND current_setting('app.posting_clear', true) = 'on');--> statement-breakpoint
GRANT SELECT ("user_id", "actor", "action", "created_at") ON "audit_events" TO autopilot_migrator;--> statement-breakpoint
CREATE FUNCTION support_crawl_pause_clear(p_board uuid, p_ticket text) RETURNS boolean
  LANGUAGE plpgsql SECURITY DEFINER VOLATILE PARALLEL UNSAFE
  SET search_path = pg_catalog, public
  SET app.billing_lookup = '' SET app.gmail_lookup = '' SET app.auth_lookup = ''
  SET app.audio_sweep = '' SET app.job_closure = '' SET app.llm_budget = '' SET app.notify_lookup = ''
  SET app.files_sweep = '' SET app.outbox_admin = '' SET app.enrich_demand = ''
  SET app.match_fanout = '' SET app.ops_metrics = '' SET app.audit_export = ''
  SET app.email_fingerprint = '' SET app.account_flags = '' SET app.posting_clear = ''
  SET app.push_token_claim = ''
  SET app.employer_user_id = '' SET app.employer_org_id = '' SET app.employer_sign_in = ''
  SET app.send_pilot = '' SET app.send_health = ''
AS $$
DECLARE
  v_staff uuid := nullif(current_setting('app.staff_id', true), '')::uuid;
  v_ok boolean;
  v_recent integer;
  v_host text;
  v_reason text;
BEGIN
  IF p_board IS NULL THEN
    RAISE EXCEPTION 'a board id is required' USING ERRCODE = 'check_violation';
  END IF;
  IF p_ticket IS NULL OR p_ticket !~ '^[A-Za-z0-9-]{1,40}$' THEN
    RAISE EXCEPTION 'a support ticket reference is required' USING ERRCODE = 'check_violation';
  END IF;
  IF v_staff IS NULL THEN
    RAISE EXCEPTION 'support identity required' USING ERRCODE = 'insufficient_privilege';
  END IF;
  PERFORM set_config('app.support_check', 'on', true);
  SELECT true INTO v_ok FROM "staff_users" s
   WHERE s."id" = v_staff AND s."disabled_at" IS NULL AND s."role" = 'admin';
  PERFORM set_config('app.support_check', '', true);
  IF v_ok IS NOT TRUE THEN
    RAISE EXCEPTION 'an active administrator is required' USING ERRCODE = 'insufficient_privilege';
  END IF;
  -- Serialize one staff member's clears so parallel calls cannot each pass the limit.
  PERFORM pg_advisory_xact_lock(hashtextextended('support_crawl_pause_clear:' || v_staff::text, 0));
  PERFORM set_config('app.posting_clear', 'on', true);
  SELECT count(*) INTO v_recent FROM "audit_events" a
   WHERE a."user_id" IS NULL AND a."action" = 'crawl.pause_cleared'
     AND a."actor" = 'support:' || v_staff::text AND a."created_at" > now() - interval '1 hour';
  PERFORM set_config('app.posting_clear', '', true);
  IF v_recent >= 20 THEN
    RAISE EXCEPTION 'too many crawl pause clears this hour' USING ERRCODE = 'insufficient_privilege';
  END IF;
  SELECT b."host_key", b."paused_reason" INTO v_host, v_reason FROM "company_boards" b
   WHERE b."id" = p_board AND b."paused_until" IS NOT NULL FOR UPDATE;
  IF NOT FOUND THEN
    RETURN false;
  END IF;
  INSERT INTO "crawl_board_events"
      ("board_id", "kind", "reason", "pause_count", "paused_until", "lease_seq", "trace_id")
    SELECT b."id", 'resumed', b."paused_reason", b."pause_count", b."paused_until", b."lease_seq",
           nullif(current_setting('app.trace_id', true), '')
      FROM "company_boards" b WHERE b."id" = p_board;
  UPDATE "company_boards"
     SET "paused_until" = NULL, "paused_reason" = NULL, "pause_count" = 0
   WHERE "id" = p_board;
  IF v_reason IN ('robots_disallowed', 'bot_check') AND v_host IS NOT NULL THEN
    DELETE FROM "crawl_host_holds"
     WHERE "host_key" = v_host AND "reason" IN ('robots_disallowed', 'bot_check');
  END IF;
  -- The audit policy admits this row only while the gate is open, and only inside this function.
  PERFORM set_config('app.posting_clear', 'on', true);
  INSERT INTO "audit_events" ("user_id", "actor", "action", "target_type", "target_id", "reason", "trace_id")
    VALUES (NULL, 'support:' || v_staff::text, 'crawl.pause_cleared', 'company_board', p_board::text,
            v_reason || ';ticket=' || p_ticket, nullif(current_setting('app.trace_id', true), ''));
  PERFORM set_config('app.posting_clear', '', true);
  RETURN true;
END $$;--> statement-breakpoint
ALTER FUNCTION support_crawl_pause_clear(uuid, text) OWNER TO autopilot_migrator;--> statement-breakpoint
REVOKE ALL ON FUNCTION support_crawl_pause_clear(uuid, text) FROM PUBLIC;--> statement-breakpoint
GRANT EXECUTE ON FUNCTION support_crawl_pause_clear(uuid, text) TO autopilot_support;
--> statement-breakpoint
CREATE FUNCTION support_crawl_paused(p_limit integer)
  RETURNS TABLE (board_id uuid, ats text, slug text, host_key text, paused_reason text,
                 paused_until timestamptz, pause_count integer)
  LANGUAGE plpgsql SECURITY DEFINER VOLATILE PARALLEL UNSAFE
  SET search_path = pg_catalog, public
  SET app.billing_lookup = '' SET app.gmail_lookup = '' SET app.auth_lookup = ''
  SET app.audio_sweep = '' SET app.job_closure = '' SET app.llm_budget = '' SET app.notify_lookup = ''
  SET app.files_sweep = '' SET app.outbox_admin = '' SET app.enrich_demand = ''
  SET app.match_fanout = '' SET app.ops_metrics = '' SET app.audit_export = ''
  SET app.email_fingerprint = '' SET app.account_flags = '' SET app.posting_clear = ''
  SET app.push_token_claim = ''
  SET app.employer_user_id = '' SET app.employer_org_id = '' SET app.employer_sign_in = ''
  SET app.send_pilot = '' SET app.send_health = ''
AS $$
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
  PERFORM set_config('app.support_check', '', true);
  IF v_ok IS NOT TRUE THEN
    RAISE EXCEPTION 'an active administrator is required' USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN QUERY
    SELECT b."id", b."ats", b."slug", b."host_key", b."paused_reason", b."paused_until", b."pause_count"
      FROM "company_boards" b
     WHERE b."paused_until" IS NOT NULL AND b."retired_at" IS NULL
     ORDER BY b."paused_until" DESC, b."id"
     LIMIT least(greatest(p_limit, 1), 500);
END $$;--> statement-breakpoint
ALTER FUNCTION support_crawl_paused(integer) OWNER TO autopilot_migrator;--> statement-breakpoint
REVOKE ALL ON FUNCTION support_crawl_paused(integer) FROM PUBLIC;--> statement-breakpoint
GRANT EXECUTE ON FUNCTION support_crawl_paused(integer) TO autopilot_support;

-- The audit insert policy gains one more action (crawl.pause_cleared) behind the same gate; every
-- row the previous release writes passes it as before.
-- @contract policy audit_events.audit_events_support_posting_insert released-in cde7042d718d7476a43779f564cc7ee1255d8493
