-- T-894 part 4 (docs/design/T-894.md D2, D7): staff can confirm a board or withdraw its confirmation.
-- Expand only: one nullable column, one widened audit policy pair, grants and three functions.
--
-- company_boards.confirm_pending_at (S0) marks a staff decision a worker has not applied yet. The
-- design names an outbox event, but the outbox needs a user and a staff decision has none, so the
-- decision itself is the work item: a worker finds boards with the column set, moves the board's
-- jobs (setBoardConfirmation or withdrawBoardConfirmation) and clears it. Hiding never waits: the
-- function sets confirmed_via itself.
--
-- support_board_confirm(board, company | null, ticket): admin only. Attaches the board to the given
-- company (it must exist), or confirms the board's own company when null; sets confirmed_via 'staff',
-- clears confirm_blocked_at. Audited as board.confirmed.
-- support_board_unconfirm(board, ticket): admin only. Sets confirmed_via NULL and confirm_blocked_at
-- now, so neither the import nor the weekly check confirms the board again. Audited board.unconfirmed.
-- support_boards_unconfirmed(limit): admin only; boards that are not confirmed, with the board's own
-- company name, how many people added it (a count, never who) and whether staff blocked it.
-- Each of the first two: 20 a staff member an hour, ticket reference required.
ALTER TABLE "company_boards" ADD COLUMN "confirm_pending_at" timestamp with time zone;--> statement-breakpoint
-- The company a staff confirm names stays here until the worker applies it, so setBoardConfirmation still
-- sees the company the board is leaving (W2 on #985).
ALTER TABLE "company_boards" ADD COLUMN "confirm_company_id" uuid;--> statement-breakpoint
GRANT SELECT ("confirm_pending_at", "confirm_company_id") ON "company_boards" TO autopilot_analytics;--> statement-breakpoint
COMMENT ON COLUMN "company_boards"."confirm_pending_at" IS 'class=S0 flags=';--> statement-breakpoint
COMMENT ON COLUMN "company_boards"."confirm_company_id" IS 'class=S0 flags=';--> statement-breakpoint
CREATE INDEX "company_boards_confirm_pending_idx" ON "company_boards" USING btree ("confirm_pending_at") WHERE "company_boards"."confirm_pending_at" IS NOT NULL;--> statement-breakpoint
-- An unconfirmed board that nobody has added any more is retired by the weekly check (D6); adding
-- it again revives it. The check only widens: every row written before passes it.
ALTER TABLE "company_boards" DROP CONSTRAINT "company_boards_retired_reason_ck";--> statement-breakpoint
ALTER TABLE "company_boards" ADD CONSTRAINT "company_boards_retired_reason_ck" CHECK ("company_boards"."retired_reason" IS NULL OR "company_boards"."retired_reason" IN ('gone', 'errors', 'unclaimed'));--> statement-breakpoint
DROP POLICY "audit_events_support_posting_insert" ON "audit_events";--> statement-breakpoint
CREATE POLICY "audit_events_support_posting_insert" ON "audit_events" FOR INSERT TO autopilot_migrator
  WITH CHECK ("user_id" IS NULL AND "actor" LIKE 'support:%'
    AND "action" IN ('support.posting_flag_clear', 'crawl.pause_cleared', 'board.confirmed', 'board.unconfirmed')
    AND current_setting('app.posting_clear', true) = 'on');--> statement-breakpoint
DROP POLICY "audit_events_support_crawl_select" ON "audit_events";--> statement-breakpoint
CREATE POLICY "audit_events_support_crawl_select" ON "audit_events" FOR SELECT TO autopilot_migrator
  USING ("user_id" IS NULL AND "action" IN ('crawl.pause_cleared', 'board.confirmed', 'board.unconfirmed')
    AND current_setting('app.posting_clear', true) = 'on');--> statement-breakpoint
GRANT SELECT ("company_id", "url", "created_at", "confirmed_via", "confirm_blocked_at", "confirm_pending_at", "confirm_company_id"),
      UPDATE ("confirmed_via", "confirm_blocked_at", "confirm_pending_at", "confirm_company_id") ON "company_boards" TO autopilot_migrator;--> statement-breakpoint
-- Only the board column: the count of people never reads who they are.
GRANT SELECT ("board_id") ON "user_boards" TO autopilot_migrator;--> statement-breakpoint
CREATE POLICY "user_boards_support_count" ON "user_boards" FOR SELECT TO autopilot_migrator
  USING (current_setting('app.support_check', true) = 'on');--> statement-breakpoint
CREATE FUNCTION support_board_confirm(p_board uuid, p_company uuid, p_ticket text) RETURNS boolean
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
AS $$
DECLARE
  v_staff uuid := nullif(current_setting('app.staff_id', true), '')::uuid;
  v_ok boolean;
  v_recent integer;
  v_company uuid;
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
  PERFORM pg_advisory_xact_lock(hashtextextended('support_board_decision:' || v_staff::text, 0));
  PERFORM set_config('app.posting_clear', 'on', true);
  SELECT count(*) INTO v_recent FROM "audit_events" a
   WHERE a."user_id" IS NULL AND a."action" IN ('board.confirmed', 'board.unconfirmed')
     AND a."actor" = 'support:' || v_staff::text AND a."created_at" > now() - interval '1 hour';
  PERFORM set_config('app.posting_clear', '', true);
  IF v_recent >= 20 THEN
    RAISE EXCEPTION 'too many board decisions this hour' USING ERRCODE = 'insufficient_privilege';
  END IF;
  SELECT b."company_id" INTO v_company FROM "company_boards" b
   WHERE b."id" = p_board AND b."retired_at" IS NULL FOR UPDATE;
  IF NOT FOUND THEN
    RETURN false;
  END IF;
  IF p_company IS NOT NULL THEN
    PERFORM 1 FROM "companies" c WHERE c."id" = p_company;
    IF NOT FOUND THEN
      RETURN false;
    END IF;
    v_company := p_company;
  END IF;
  UPDATE "company_boards"
     SET "confirm_company_id" = v_company, "confirmed_via" = 'staff', "confirm_blocked_at" = NULL,
         "confirm_pending_at" = now()
   WHERE "id" = p_board;
  PERFORM set_config('app.posting_clear', 'on', true);
  INSERT INTO "audit_events" ("user_id", "actor", "action", "target_type", "target_id", "reason", "trace_id")
    VALUES (NULL, 'support:' || v_staff::text, 'board.confirmed', 'company_board', p_board::text,
            'ticket=' || p_ticket, nullif(current_setting('app.trace_id', true), ''));
  PERFORM set_config('app.posting_clear', '', true);
  RETURN true;
END $$;--> statement-breakpoint
ALTER FUNCTION support_board_confirm(uuid, uuid, text) OWNER TO autopilot_migrator;--> statement-breakpoint
REVOKE ALL ON FUNCTION support_board_confirm(uuid, uuid, text) FROM PUBLIC;--> statement-breakpoint
GRANT EXECUTE ON FUNCTION support_board_confirm(uuid, uuid, text) TO autopilot_support;--> statement-breakpoint
CREATE FUNCTION support_board_unconfirm(p_board uuid, p_ticket text) RETURNS boolean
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
AS $$
DECLARE
  v_staff uuid := nullif(current_setting('app.staff_id', true), '')::uuid;
  v_ok boolean;
  v_recent integer;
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
  PERFORM pg_advisory_xact_lock(hashtextextended('support_board_decision:' || v_staff::text, 0));
  PERFORM set_config('app.posting_clear', 'on', true);
  SELECT count(*) INTO v_recent FROM "audit_events" a
   WHERE a."user_id" IS NULL AND a."action" IN ('board.confirmed', 'board.unconfirmed')
     AND a."actor" = 'support:' || v_staff::text AND a."created_at" > now() - interval '1 hour';
  PERFORM set_config('app.posting_clear', '', true);
  IF v_recent >= 20 THEN
    RAISE EXCEPTION 'too many board decisions this hour' USING ERRCODE = 'insufficient_privilege';
  END IF;
  PERFORM 1 FROM "company_boards" b WHERE b."id" = p_board FOR UPDATE;
  IF NOT FOUND THEN
    RETURN false;
  END IF;
  -- Hiding is immediate: the jobs follow when the worker runs the withdrawal.
  UPDATE "company_boards"
     SET "confirmed_via" = NULL, "confirm_blocked_at" = now(), "confirm_pending_at" = now(),
         "confirm_company_id" = NULL
   WHERE "id" = p_board;
  PERFORM set_config('app.posting_clear', 'on', true);
  INSERT INTO "audit_events" ("user_id", "actor", "action", "target_type", "target_id", "reason", "trace_id")
    VALUES (NULL, 'support:' || v_staff::text, 'board.unconfirmed', 'company_board', p_board::text,
            'ticket=' || p_ticket, nullif(current_setting('app.trace_id', true), ''));
  PERFORM set_config('app.posting_clear', '', true);
  RETURN true;
END $$;--> statement-breakpoint
ALTER FUNCTION support_board_unconfirm(uuid, text) OWNER TO autopilot_migrator;--> statement-breakpoint
REVOKE ALL ON FUNCTION support_board_unconfirm(uuid, text) FROM PUBLIC;--> statement-breakpoint
GRANT EXECUTE ON FUNCTION support_board_unconfirm(uuid, text) TO autopilot_support;--> statement-breakpoint
CREATE FUNCTION support_boards_unconfirmed(p_limit integer)
  RETURNS TABLE (board_id uuid, ats text, slug text, url text, company_name text,
                 people integer, blocked boolean, pending boolean)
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
  -- The count of people reads user_boards.board_id only, behind the same check window.
  RETURN QUERY
    SELECT b."id", b."ats", b."slug", b."url", c."name",
           (SELECT count(*)::integer FROM "user_boards" u WHERE u."board_id" = b."id"),
           b."confirm_blocked_at" IS NOT NULL, b."confirm_pending_at" IS NOT NULL
      FROM "company_boards" b LEFT JOIN "companies" c ON c."id" = b."company_id"
     WHERE b."confirmed_via" IS NULL AND b."retired_at" IS NULL
     ORDER BY (b."confirm_blocked_at" IS NOT NULL), b."created_at" DESC, b."id"
     LIMIT least(greatest(p_limit, 1), 500);
  PERFORM set_config('app.support_check', '', true);
END $$;--> statement-breakpoint
ALTER FUNCTION support_boards_unconfirmed(integer) OWNER TO autopilot_migrator;--> statement-breakpoint
REVOKE ALL ON FUNCTION support_boards_unconfirmed(integer) FROM PUBLIC;--> statement-breakpoint
GRANT EXECUTE ON FUNCTION support_boards_unconfirmed(integer) TO autopilot_support;
--> statement-breakpoint
-- @contract policy audit_events.audit_events_support_posting_insert released-in 9d044da2866061c52da5545183d9de9e33058ef1
-- @contract policy audit_events.audit_events_support_crawl_select released-in 9d044da2866061c52da5545183d9de9e33058ef1
