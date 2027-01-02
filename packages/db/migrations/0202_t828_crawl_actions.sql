-- T-828 part 3 (docs/design/T-828.md D7): an administrator can recheck, pause, retire and restore a crawl
-- board. Expand only: one nullable column, widened checks and audit policies, grants and four functions.
--
-- company_boards.retired_by (S0): health, feed_off or operator. Existing rows stay null and behave as
-- before. A board an operator retired is brought back by nothing but an operator's restore (the health
-- probe, the feed pass and a user adding it leave it alone; see the code that reads this column).
--
-- support_crawl_recheck(board, ticket):  due now; refused while paused or retired; 60 an hour.
-- support_crawl_pause(board, days, ticket): 7, 30 or 90 days, reason 'operator'; raises lease_seq and
--   clears the lease, so a refresh already running writes nothing (T-950 fence); refused when paused or retired.
-- support_crawl_retire(board, slug, ticket): the slug typed must equal the board's slug. Raises lease_seq,
--   marks retired_by 'operator', and makes the other active boards of the same system that share the company or list postings stored
--   elsewhere (elsewhere_count > 0) due at once for a full read (hash, etag and last_modified cleared), so they take over what they list (D8).
-- support_crawl_restore(board, ticket): only for retired_by 'operator'; clears retirement, etag,
--   last_modified and listing_hash; due now.
-- Each: active admin only, a ticket reference, an event on the board, an audit row `crawl.<action>`
-- (actor support:<staff>, no user), and 20 an hour per staff member (60 for recheck). Each returns
-- 'done' or the reason it refused, and the page says it.
ALTER TABLE "company_boards" ADD COLUMN "retired_by" text;--> statement-breakpoint
ALTER TABLE "company_boards" ADD CONSTRAINT "company_boards_retired_by_ck" CHECK ("company_boards"."retired_by" IS NULL OR "company_boards"."retired_by" IN ('health', 'feed_off', 'operator'));--> statement-breakpoint
COMMENT ON COLUMN "company_boards"."retired_by" IS 'class=S0 flags=';--> statement-breakpoint
GRANT SELECT ("retired_by") ON "company_boards" TO autopilot_analytics;--> statement-breakpoint
ALTER TABLE "company_boards" DROP CONSTRAINT "company_boards_paused_reason_known";--> statement-breakpoint
ALTER TABLE "company_boards" ADD CONSTRAINT "company_boards_paused_reason_known" CHECK ("company_boards"."paused_reason" IS NULL OR "company_boards"."paused_reason" IN ('robots_disallowed', 'bot_check', 'terms_withdrawn', 'operator'));--> statement-breakpoint
ALTER TABLE "crawl_board_events" DROP CONSTRAINT "crawl_board_events_kind_known";--> statement-breakpoint
ALTER TABLE "crawl_board_events" ADD CONSTRAINT "crawl_board_events_kind_known" CHECK ("crawl_board_events"."kind" IN ('paused', 'resumed', 'rechecked', 'retired', 'restored'));--> statement-breakpoint
DROP POLICY "audit_events_support_posting_insert" ON "audit_events";--> statement-breakpoint
CREATE POLICY "audit_events_support_posting_insert" ON "audit_events" FOR INSERT TO autopilot_migrator
  WITH CHECK ("user_id" IS NULL AND "actor" LIKE 'support:%'
    AND "action" IN ('support.posting_flag_clear', 'crawl.pause_cleared', 'board.confirmed', 'board.unconfirmed',
                     'crawl.recheck', 'crawl.pause', 'crawl.retire', 'crawl.restore')
    AND current_setting('app.posting_clear', true) = 'on');--> statement-breakpoint
DROP POLICY "audit_events_support_crawl_select" ON "audit_events";--> statement-breakpoint
CREATE POLICY "audit_events_support_crawl_select" ON "audit_events" FOR SELECT TO autopilot_migrator
  USING ("user_id" IS NULL AND "action" IN ('crawl.pause_cleared', 'board.confirmed', 'board.unconfirmed',
                                            'crawl.recheck', 'crawl.pause', 'crawl.retire', 'crawl.restore')
    AND current_setting('app.posting_clear', true) = 'on');--> statement-breakpoint
GRANT SELECT ("id", "ats", "slug", "company_id", "elsewhere_count", "retired_by", "due_at", "paused_until", "pause_count", "lease_seq", "retired_at"),
      UPDATE ("due_at", "paused_until", "paused_reason", "retired_at", "retired_by", "retired_reason", "lease_seq",
              "leased_by", "lease_until", "etag", "last_modified", "listing_hash")
  ON "company_boards" TO autopilot_migrator;--> statement-breakpoint
CREATE FUNCTION support_crawl_recheck(p_board uuid, p_ticket text) RETURNS text
  LANGUAGE plpgsql SECURITY DEFINER VOLATILE PARALLEL UNSAFE
  SET search_path = pg_catalog, public
  SET app.billing_lookup = '' SET app.gmail_lookup = '' SET app.auth_lookup = ''
  SET app.audio_sweep = '' SET app.job_closure = '' SET app.llm_budget = '' SET app.notify_lookup = ''
  SET app.files_sweep = '' SET app.outbox_admin = '' SET app.enrich_demand = ''
  SET app.match_fanout = '' SET app.ops_metrics = '' SET app.audit_export = ''
  SET app.email_fingerprint = '' SET app.account_flags = '' SET app.posting_clear = ''
  SET app.push_token_claim = '' SET app.send_pilot = ''
  SET app.employer_claims = '' SET app.drafted_recovery = '' SET app.employer_listing = '' SET app.mail_gate = ''
  SET app.employer_user_id = '' SET app.employer_org_id = '' SET app.employer_sign_in = '' SET app.send_health = ''
  SET app.crawl_demand = '' SET app.detail_request = '' SET app.job_archive = '' SET app.invite_redeem = ''
AS $$
DECLARE
  v_staff uuid := nullif(current_setting('app.staff_id', true), '')::uuid;
  v_ok boolean;
  v_recent integer;
  b record;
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
  PERFORM pg_advisory_xact_lock(hashtextextended('support_crawl_recheck:' || v_staff::text, 0));
  PERFORM set_config('app.posting_clear', 'on', true);
  SELECT count(*) INTO v_recent FROM "audit_events" a
   WHERE a."user_id" IS NULL AND a."action" = 'crawl.recheck'
     AND a."actor" = 'support:' || v_staff::text AND a."created_at" > now() - interval '1 hour';
  PERFORM set_config('app.posting_clear', '', true);
  IF v_recent >= 60 THEN
    RAISE EXCEPTION 'too many crawl.recheck decisions this hour' USING ERRCODE = 'insufficient_privilege';
  END IF;
  SELECT "slug", "ats", "company_id", "retired_at", "retired_by", "paused_until" INTO b
    FROM "company_boards" WHERE "id" = p_board FOR UPDATE;
  IF NOT FOUND THEN
    RETURN 'missing';
  END IF;
  IF b.retired_at IS NOT NULL THEN RETURN 'retired'; END IF;
  IF b.paused_until IS NOT NULL AND b.paused_until > now() THEN RETURN 'paused'; END IF;
  UPDATE "company_boards" SET "due_at" = now() WHERE "id" = p_board;
  PERFORM pg_notify('crawl_due', '');
  INSERT INTO "crawl_board_events"
      ("board_id", "kind", "reason", "pause_count", "paused_until", "lease_seq", "trace_id")
    SELECT c."id", 'rechecked', NULL, c."pause_count", c."paused_until", c."lease_seq",
           nullif(current_setting('app.trace_id', true), '')
      FROM "company_boards" c WHERE c."id" = p_board;
  PERFORM set_config('app.posting_clear', 'on', true);
  INSERT INTO "audit_events" ("user_id", "actor", "action", "target_type", "target_id", "reason", "trace_id")
    VALUES (NULL, 'support:' || v_staff::text, 'crawl.recheck', 'company_board', p_board::text,
            'ticket=' || p_ticket, nullif(current_setting('app.trace_id', true), ''));
  PERFORM set_config('app.posting_clear', '', true);
  RETURN 'done';
END $$;--> statement-breakpoint
ALTER FUNCTION support_crawl_recheck(uuid, text) OWNER TO autopilot_migrator;--> statement-breakpoint
REVOKE ALL ON FUNCTION support_crawl_recheck(uuid, text) FROM PUBLIC;--> statement-breakpoint
GRANT EXECUTE ON FUNCTION support_crawl_recheck(uuid, text) TO autopilot_support;--> statement-breakpoint
CREATE FUNCTION support_crawl_pause(p_board uuid, p_days integer, p_ticket text) RETURNS text
  LANGUAGE plpgsql SECURITY DEFINER VOLATILE PARALLEL UNSAFE
  SET search_path = pg_catalog, public
  SET app.billing_lookup = '' SET app.gmail_lookup = '' SET app.auth_lookup = ''
  SET app.audio_sweep = '' SET app.job_closure = '' SET app.llm_budget = '' SET app.notify_lookup = ''
  SET app.files_sweep = '' SET app.outbox_admin = '' SET app.enrich_demand = ''
  SET app.match_fanout = '' SET app.ops_metrics = '' SET app.audit_export = ''
  SET app.email_fingerprint = '' SET app.account_flags = '' SET app.posting_clear = ''
  SET app.push_token_claim = '' SET app.send_pilot = ''
  SET app.employer_claims = '' SET app.drafted_recovery = '' SET app.employer_listing = '' SET app.mail_gate = ''
  SET app.employer_user_id = '' SET app.employer_org_id = '' SET app.employer_sign_in = '' SET app.send_health = ''
  SET app.crawl_demand = '' SET app.detail_request = '' SET app.job_archive = '' SET app.invite_redeem = ''
AS $$
DECLARE
  v_staff uuid := nullif(current_setting('app.staff_id', true), '')::uuid;
  v_ok boolean;
  v_recent integer;
  b record;
BEGIN
  IF p_board IS NULL THEN
    RAISE EXCEPTION 'a board id is required' USING ERRCODE = 'check_violation';
  END IF;
  IF p_ticket IS NULL OR p_ticket !~ '^[A-Za-z0-9-]{1,40}$' THEN
    RAISE EXCEPTION 'a support ticket reference is required' USING ERRCODE = 'check_violation';
  END IF;
  IF p_days IS NULL OR p_days NOT IN (7, 30, 90) THEN
    RAISE EXCEPTION 'a pause is 7, 30 or 90 days' USING ERRCODE = 'check_violation';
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
  PERFORM pg_advisory_xact_lock(hashtextextended('support_crawl_pause:' || v_staff::text, 0));
  PERFORM set_config('app.posting_clear', 'on', true);
  SELECT count(*) INTO v_recent FROM "audit_events" a
   WHERE a."user_id" IS NULL AND a."action" = 'crawl.pause'
     AND a."actor" = 'support:' || v_staff::text AND a."created_at" > now() - interval '1 hour';
  PERFORM set_config('app.posting_clear', '', true);
  IF v_recent >= 20 THEN
    RAISE EXCEPTION 'too many crawl.pause decisions this hour' USING ERRCODE = 'insufficient_privilege';
  END IF;
  SELECT "slug", "ats", "company_id", "retired_at", "retired_by", "paused_until" INTO b
    FROM "company_boards" WHERE "id" = p_board FOR UPDATE;
  IF NOT FOUND THEN
    RETURN 'missing';
  END IF;
  IF b.retired_at IS NOT NULL THEN RETURN 'retired'; END IF;
  IF b.paused_until IS NOT NULL AND b.paused_until > now() THEN RETURN 'paused'; END IF;
  -- The lease number is raised and the lease cleared: a refresh that began earlier writes nothing.
  UPDATE "company_boards"
     SET "paused_until" = now() + make_interval(days => p_days), "paused_reason" = 'operator',
         "lease_seq" = "lease_seq" + 1, "leased_by" = NULL, "lease_until" = NULL
   WHERE "id" = p_board;
  INSERT INTO "crawl_board_events"
      ("board_id", "kind", "reason", "pause_count", "paused_until", "lease_seq", "trace_id")
    SELECT c."id", 'paused', 'operator', c."pause_count", c."paused_until", c."lease_seq",
           nullif(current_setting('app.trace_id', true), '')
      FROM "company_boards" c WHERE c."id" = p_board;
  PERFORM set_config('app.posting_clear', 'on', true);
  INSERT INTO "audit_events" ("user_id", "actor", "action", "target_type", "target_id", "reason", "trace_id")
    VALUES (NULL, 'support:' || v_staff::text, 'crawl.pause', 'company_board', p_board::text,
            'ticket=' || p_ticket, nullif(current_setting('app.trace_id', true), ''));
  PERFORM set_config('app.posting_clear', '', true);
  RETURN 'done';
END $$;--> statement-breakpoint
ALTER FUNCTION support_crawl_pause(uuid, integer, text) OWNER TO autopilot_migrator;--> statement-breakpoint
REVOKE ALL ON FUNCTION support_crawl_pause(uuid, integer, text) FROM PUBLIC;--> statement-breakpoint
GRANT EXECUTE ON FUNCTION support_crawl_pause(uuid, integer, text) TO autopilot_support;--> statement-breakpoint
CREATE FUNCTION support_crawl_retire(p_board uuid, p_slug text, p_ticket text) RETURNS text
  LANGUAGE plpgsql SECURITY DEFINER VOLATILE PARALLEL UNSAFE
  SET search_path = pg_catalog, public
  SET app.billing_lookup = '' SET app.gmail_lookup = '' SET app.auth_lookup = ''
  SET app.audio_sweep = '' SET app.job_closure = '' SET app.llm_budget = '' SET app.notify_lookup = ''
  SET app.files_sweep = '' SET app.outbox_admin = '' SET app.enrich_demand = ''
  SET app.match_fanout = '' SET app.ops_metrics = '' SET app.audit_export = ''
  SET app.email_fingerprint = '' SET app.account_flags = '' SET app.posting_clear = ''
  SET app.push_token_claim = '' SET app.send_pilot = ''
  SET app.employer_claims = '' SET app.drafted_recovery = '' SET app.employer_listing = '' SET app.mail_gate = ''
  SET app.employer_user_id = '' SET app.employer_org_id = '' SET app.employer_sign_in = '' SET app.send_health = ''
  SET app.crawl_demand = '' SET app.detail_request = '' SET app.job_archive = '' SET app.invite_redeem = ''
AS $$
DECLARE
  v_staff uuid := nullif(current_setting('app.staff_id', true), '')::uuid;
  v_ok boolean;
  v_recent integer;
  b record;
BEGIN
  IF p_board IS NULL THEN
    RAISE EXCEPTION 'a board id is required' USING ERRCODE = 'check_violation';
  END IF;
  IF p_ticket IS NULL OR p_ticket !~ '^[A-Za-z0-9-]{1,40}$' THEN
    RAISE EXCEPTION 'a support ticket reference is required' USING ERRCODE = 'check_violation';
  END IF;
  IF p_slug IS NULL OR p_slug = '' THEN
    RAISE EXCEPTION 'the slug of the board must be typed to retire it' USING ERRCODE = 'check_violation';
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
  PERFORM pg_advisory_xact_lock(hashtextextended('support_crawl_retire:' || v_staff::text, 0));
  PERFORM set_config('app.posting_clear', 'on', true);
  SELECT count(*) INTO v_recent FROM "audit_events" a
   WHERE a."user_id" IS NULL AND a."action" = 'crawl.retire'
     AND a."actor" = 'support:' || v_staff::text AND a."created_at" > now() - interval '1 hour';
  PERFORM set_config('app.posting_clear', '', true);
  IF v_recent >= 20 THEN
    RAISE EXCEPTION 'too many crawl.retire decisions this hour' USING ERRCODE = 'insufficient_privilege';
  END IF;
  SELECT "slug", "ats", "company_id", "retired_at", "retired_by", "paused_until" INTO b
    FROM "company_boards" WHERE "id" = p_board FOR UPDATE;
  IF NOT FOUND THEN
    RETURN 'missing';
  END IF;
  IF b.retired_at IS NOT NULL THEN RETURN 'retired'; END IF;
  IF p_slug <> b.slug THEN
    RAISE EXCEPTION 'the typed slug does not match the board' USING ERRCODE = 'check_violation';
  END IF;
  UPDATE "company_boards"
     SET "retired_at" = now(), "retired_by" = 'operator', "retired_reason" = NULL,
         "lease_seq" = "lease_seq" + 1, "leased_by" = NULL, "lease_until" = NULL
   WHERE "id" = p_board;
  -- D7 step 1: the boards that may list the same postings read in full now and take over what they list.
  -- The same system and company, or a board whose last listing held postings stored under another board (D7).
  UPDATE "company_boards" o
     SET "due_at" = now(), "listing_hash" = NULL, "etag" = NULL, "last_modified" = NULL
   WHERE o."id" <> p_board AND o."retired_at" IS NULL AND o."ats" = b.ats
     AND ((b.company_id IS NOT NULL AND o."company_id" = b.company_id) OR o."elsewhere_count" > 0);
  PERFORM pg_notify('crawl_due', '');
  INSERT INTO "crawl_board_events"
      ("board_id", "kind", "reason", "pause_count", "paused_until", "lease_seq", "trace_id")
    SELECT c."id", 'retired', 'operator', c."pause_count", c."paused_until", c."lease_seq",
           nullif(current_setting('app.trace_id', true), '')
      FROM "company_boards" c WHERE c."id" = p_board;
  PERFORM set_config('app.posting_clear', 'on', true);
  INSERT INTO "audit_events" ("user_id", "actor", "action", "target_type", "target_id", "reason", "trace_id")
    VALUES (NULL, 'support:' || v_staff::text, 'crawl.retire', 'company_board', p_board::text,
            'ticket=' || p_ticket, nullif(current_setting('app.trace_id', true), ''));
  PERFORM set_config('app.posting_clear', '', true);
  RETURN 'done';
END $$;--> statement-breakpoint
ALTER FUNCTION support_crawl_retire(uuid, text, text) OWNER TO autopilot_migrator;--> statement-breakpoint
REVOKE ALL ON FUNCTION support_crawl_retire(uuid, text, text) FROM PUBLIC;--> statement-breakpoint
GRANT EXECUTE ON FUNCTION support_crawl_retire(uuid, text, text) TO autopilot_support;--> statement-breakpoint
CREATE FUNCTION support_crawl_restore(p_board uuid, p_ticket text) RETURNS text
  LANGUAGE plpgsql SECURITY DEFINER VOLATILE PARALLEL UNSAFE
  SET search_path = pg_catalog, public
  SET app.billing_lookup = '' SET app.gmail_lookup = '' SET app.auth_lookup = ''
  SET app.audio_sweep = '' SET app.job_closure = '' SET app.llm_budget = '' SET app.notify_lookup = ''
  SET app.files_sweep = '' SET app.outbox_admin = '' SET app.enrich_demand = ''
  SET app.match_fanout = '' SET app.ops_metrics = '' SET app.audit_export = ''
  SET app.email_fingerprint = '' SET app.account_flags = '' SET app.posting_clear = ''
  SET app.push_token_claim = '' SET app.send_pilot = ''
  SET app.employer_claims = '' SET app.drafted_recovery = '' SET app.employer_listing = '' SET app.mail_gate = ''
  SET app.employer_user_id = '' SET app.employer_org_id = '' SET app.employer_sign_in = '' SET app.send_health = ''
  SET app.crawl_demand = '' SET app.detail_request = '' SET app.job_archive = '' SET app.invite_redeem = ''
AS $$
DECLARE
  v_staff uuid := nullif(current_setting('app.staff_id', true), '')::uuid;
  v_ok boolean;
  v_recent integer;
  b record;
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
  PERFORM pg_advisory_xact_lock(hashtextextended('support_crawl_restore:' || v_staff::text, 0));
  PERFORM set_config('app.posting_clear', 'on', true);
  SELECT count(*) INTO v_recent FROM "audit_events" a
   WHERE a."user_id" IS NULL AND a."action" = 'crawl.restore'
     AND a."actor" = 'support:' || v_staff::text AND a."created_at" > now() - interval '1 hour';
  PERFORM set_config('app.posting_clear', '', true);
  IF v_recent >= 20 THEN
    RAISE EXCEPTION 'too many crawl.restore decisions this hour' USING ERRCODE = 'insufficient_privilege';
  END IF;
  SELECT "slug", "ats", "company_id", "retired_at", "retired_by", "paused_until" INTO b
    FROM "company_boards" WHERE "id" = p_board FOR UPDATE;
  IF NOT FOUND THEN
    RETURN 'missing';
  END IF;
  IF b.retired_at IS NULL OR b.retired_by IS DISTINCT FROM 'operator' THEN RETURN 'not_operator'; END IF;
  UPDATE "company_boards"
     SET "retired_at" = NULL, "retired_by" = NULL, "retired_reason" = NULL, "etag" = NULL,
         "last_modified" = NULL, "listing_hash" = NULL, "due_at" = now()
   WHERE "id" = p_board;
  PERFORM pg_notify('crawl_due', '');
  INSERT INTO "crawl_board_events"
      ("board_id", "kind", "reason", "pause_count", "paused_until", "lease_seq", "trace_id")
    SELECT c."id", 'restored', 'operator', c."pause_count", c."paused_until", c."lease_seq",
           nullif(current_setting('app.trace_id', true), '')
      FROM "company_boards" c WHERE c."id" = p_board;
  PERFORM set_config('app.posting_clear', 'on', true);
  INSERT INTO "audit_events" ("user_id", "actor", "action", "target_type", "target_id", "reason", "trace_id")
    VALUES (NULL, 'support:' || v_staff::text, 'crawl.restore', 'company_board', p_board::text,
            'ticket=' || p_ticket, nullif(current_setting('app.trace_id', true), ''));
  PERFORM set_config('app.posting_clear', '', true);
  RETURN 'done';
END $$;--> statement-breakpoint
ALTER FUNCTION support_crawl_restore(uuid, text) OWNER TO autopilot_migrator;--> statement-breakpoint
REVOKE ALL ON FUNCTION support_crawl_restore(uuid, text) FROM PUBLIC;--> statement-breakpoint
GRANT EXECUTE ON FUNCTION support_crawl_restore(uuid, text) TO autopilot_support;
--> statement-breakpoint
-- support_crawl_board(ats, slug): admin only; the state of one board for the page, and how many open jobs
-- it owns (what a retirement will close). Boards hold no user data, so the read writes no audit row.
GRANT SELECT ("host_key", "crawl_lane", "health", "failure_count", "last_checked_at", "read_ok_at", "fail_reason",
              "failing_since", "paused_reason", "retired_reason")
  ON "company_boards" TO autopilot_migrator;--> statement-breakpoint
GRANT SELECT ("board_id", "closed_at") ON "jobs" TO autopilot_migrator;--> statement-breakpoint
CREATE FUNCTION support_crawl_board(p_ats text, p_slug text)
  RETURNS TABLE (board_id uuid, ats text, slug text, host_key text, crawl_lane text, health text,
                 failure_count integer, last_checked_at timestamptz, read_ok_at timestamptz,
                 fail_reason text, failing_since timestamptz, paused_reason text, paused_until timestamptz,
                 retired_at timestamptz, retired_by text, retired_reason text, open_jobs integer,
                 siblings integer)
  LANGUAGE plpgsql SECURITY DEFINER VOLATILE PARALLEL UNSAFE
  SET search_path = pg_catalog, public
  SET app.billing_lookup = '' SET app.gmail_lookup = '' SET app.auth_lookup = ''
  SET app.audio_sweep = '' SET app.job_closure = '' SET app.llm_budget = '' SET app.notify_lookup = ''
  SET app.files_sweep = '' SET app.outbox_admin = '' SET app.enrich_demand = ''
  SET app.match_fanout = '' SET app.ops_metrics = '' SET app.audit_export = ''
  SET app.email_fingerprint = '' SET app.account_flags = '' SET app.posting_clear = ''
  SET app.push_token_claim = '' SET app.send_pilot = ''
  SET app.employer_claims = '' SET app.drafted_recovery = '' SET app.employer_listing = '' SET app.mail_gate = ''
  SET app.employer_user_id = '' SET app.employer_org_id = '' SET app.employer_sign_in = '' SET app.send_health = ''
  SET app.crawl_demand = '' SET app.detail_request = '' SET app.job_archive = '' SET app.invite_redeem = ''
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
  PERFORM set_config('app.support_check', '', true);
  IF v_ok IS NOT TRUE THEN
    RAISE EXCEPTION 'an active administrator is required' USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN QUERY
    SELECT b."id", b."ats", b."slug", b."host_key", b."crawl_lane", b."health", b."failure_count",
           b."last_checked_at", b."read_ok_at", b."fail_reason", b."failing_since", b."paused_reason",
           b."paused_until", b."retired_at", b."retired_by", b."retired_reason",
           (SELECT count(*)::integer FROM "jobs" j WHERE j."board_id" = b."id" AND j."closed_at" IS NULL),
           (SELECT count(*)::integer FROM "company_boards" o
             WHERE o."id" <> b."id" AND o."retired_at" IS NULL AND o."ats" = b."ats"
               AND ((b."company_id" IS NOT NULL AND o."company_id" = b."company_id") OR o."elsewhere_count" > 0))
      FROM "company_boards" b WHERE b."ats" = left(p_ats, 40) AND b."slug" = left(p_slug, 200);
END $$;--> statement-breakpoint
ALTER FUNCTION support_crawl_board(text, text) OWNER TO autopilot_migrator;--> statement-breakpoint
REVOKE ALL ON FUNCTION support_crawl_board(text, text) FROM PUBLIC;--> statement-breakpoint
GRANT EXECUTE ON FUNCTION support_crawl_board(text, text) TO autopilot_support;
--> statement-breakpoint
-- The crawler page (T-828 D6): four read-only functions, admin only, no audit row (boards and counts hold no
-- user data). support_crawl_measures(days) gives the latest hour and the last hour of each day as the row
-- of counts; the page divides. support_crawl_reasons() counts failing boards by system and reason.
-- support_crawl_worst(limit) lists boards by the open jobs they affect. support_crawl_backlogs() counts due
-- boards by lane and the details waiting.
GRANT SELECT ON "crawl_measures" TO autopilot_migrator;--> statement-breakpoint
GRANT SELECT ("fail_reason", "listed_count", "listing_complete", "refresh_interval_s", "crawl_lane", "due_at", "read_ok_at", "paused_until", "retired_at", "last_checked_at") ON "company_boards" TO autopilot_migrator;--> statement-breakpoint
GRANT SELECT ON "posting_detail_queue" TO autopilot_migrator;--> statement-breakpoint
CREATE FUNCTION support_crawl_measures(p_days integer)
  RETURNS TABLE ("hour" timestamptz, "ats" text, "counts" jsonb)
  LANGUAGE plpgsql SECURITY DEFINER VOLATILE PARALLEL UNSAFE
  SET search_path = pg_catalog, public
  SET app.billing_lookup = '' SET app.gmail_lookup = '' SET app.auth_lookup = ''
  SET app.audio_sweep = '' SET app.job_closure = '' SET app.llm_budget = '' SET app.notify_lookup = ''
  SET app.files_sweep = '' SET app.outbox_admin = '' SET app.enrich_demand = ''
  SET app.match_fanout = '' SET app.ops_metrics = '' SET app.audit_export = ''
  SET app.email_fingerprint = '' SET app.account_flags = '' SET app.posting_clear = ''
  SET app.push_token_claim = '' SET app.send_pilot = ''
  SET app.employer_claims = '' SET app.drafted_recovery = '' SET app.employer_listing = '' SET app.mail_gate = ''
  SET app.employer_user_id = '' SET app.employer_org_id = '' SET app.employer_sign_in = '' SET app.send_health = ''
  SET app.crawl_demand = '' SET app.detail_request = '' SET app.job_archive = '' SET app.invite_redeem = ''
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
  PERFORM set_config('app.support_check', '', true);
  IF v_ok IS NOT TRUE THEN
    RAISE EXCEPTION 'an active administrator is required' USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN QUERY
    WITH last_hours AS (
      SELECT max(m."hour") AS h FROM "crawl_measures" m
       WHERE m."hour" >= now() - make_interval(days => least(greatest(p_days, 1), 60))
       GROUP BY date_trunc('day', m."hour")
    )
    SELECT m."hour", m."ats", to_jsonb(m) - 'hour' - 'ats'
      FROM "crawl_measures" m
     WHERE m."hour" IN (SELECT h FROM last_hours) OR m."hour" = (SELECT max(x."hour") FROM "crawl_measures" x)
     ORDER BY m."hour" DESC, m."ats";
END $$;--> statement-breakpoint
ALTER FUNCTION support_crawl_measures(integer) OWNER TO autopilot_migrator;--> statement-breakpoint
REVOKE ALL ON FUNCTION support_crawl_measures(integer) FROM PUBLIC;--> statement-breakpoint
GRANT EXECUTE ON FUNCTION support_crawl_measures(integer) TO autopilot_support;--> statement-breakpoint
CREATE FUNCTION support_crawl_reasons()
  RETURNS TABLE ("ats" text, "reason" text, "boards" integer, "since" timestamptz)
  LANGUAGE plpgsql SECURITY DEFINER VOLATILE PARALLEL UNSAFE
  SET search_path = pg_catalog, public
  SET app.billing_lookup = '' SET app.gmail_lookup = '' SET app.auth_lookup = ''
  SET app.audio_sweep = '' SET app.job_closure = '' SET app.llm_budget = '' SET app.notify_lookup = ''
  SET app.files_sweep = '' SET app.outbox_admin = '' SET app.enrich_demand = ''
  SET app.match_fanout = '' SET app.ops_metrics = '' SET app.audit_export = ''
  SET app.email_fingerprint = '' SET app.account_flags = '' SET app.posting_clear = ''
  SET app.push_token_claim = '' SET app.send_pilot = ''
  SET app.employer_claims = '' SET app.drafted_recovery = '' SET app.employer_listing = '' SET app.mail_gate = ''
  SET app.employer_user_id = '' SET app.employer_org_id = '' SET app.employer_sign_in = '' SET app.send_health = ''
  SET app.crawl_demand = '' SET app.detail_request = '' SET app.job_archive = '' SET app.invite_redeem = ''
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
  PERFORM set_config('app.support_check', '', true);
  IF v_ok IS NOT TRUE THEN
    RAISE EXCEPTION 'an active administrator is required' USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN QUERY
    SELECT b."ats", b."fail_reason", count(*)::integer, min(b."failing_since")
      FROM "company_boards" b
     WHERE b."retired_at" IS NULL AND b."fail_reason" IS NOT NULL
     GROUP BY b."ats", b."fail_reason" ORDER BY count(*) DESC, b."ats";
END $$;--> statement-breakpoint
ALTER FUNCTION support_crawl_reasons() OWNER TO autopilot_migrator;--> statement-breakpoint
REVOKE ALL ON FUNCTION support_crawl_reasons() FROM PUBLIC;--> statement-breakpoint
GRANT EXECUTE ON FUNCTION support_crawl_reasons() TO autopilot_support;--> statement-breakpoint
CREATE FUNCTION support_crawl_worst(p_limit integer)
  RETURNS TABLE ("board_id" uuid, "ats" text, "slug" text, "state" text, "affected" integer)
  LANGUAGE plpgsql SECURITY DEFINER VOLATILE PARALLEL UNSAFE
  SET search_path = pg_catalog, public
  SET app.billing_lookup = '' SET app.gmail_lookup = '' SET app.auth_lookup = ''
  SET app.audio_sweep = '' SET app.job_closure = '' SET app.llm_budget = '' SET app.notify_lookup = ''
  SET app.files_sweep = '' SET app.outbox_admin = '' SET app.enrich_demand = ''
  SET app.match_fanout = '' SET app.ops_metrics = '' SET app.audit_export = ''
  SET app.email_fingerprint = '' SET app.account_flags = '' SET app.posting_clear = ''
  SET app.push_token_claim = '' SET app.send_pilot = ''
  SET app.employer_claims = '' SET app.drafted_recovery = '' SET app.employer_listing = '' SET app.mail_gate = ''
  SET app.employer_user_id = '' SET app.employer_org_id = '' SET app.employer_sign_in = '' SET app.send_health = ''
  SET app.crawl_demand = '' SET app.detail_request = '' SET app.job_archive = '' SET app.invite_redeem = ''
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
  PERFORM set_config('app.support_check', '', true);
  IF v_ok IS NOT TRUE THEN
    RAISE EXCEPTION 'an active administrator is required' USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN QUERY
    WITH o AS (SELECT j."board_id" AS bid, count(*)::integer AS n FROM "jobs" j
                WHERE j."closed_at" IS NULL GROUP BY j."board_id"),
    x AS (
      SELECT b."id", b."ats", b."slug",
             CASE WHEN b."fail_reason" IS NOT NULL THEN 'failing'
                  WHEN b."read_ok_at" IS NULL OR b."read_ok_at" < now() - make_interval(secs => 2 * b."refresh_interval_s") THEN 'not_fresh'
                  ELSE 'below_coverage' END AS state,
             CASE WHEN b."fail_reason" IS NOT NULL
                    OR b."read_ok_at" IS NULL OR b."read_ok_at" < now() - make_interval(secs => 2 * b."refresh_interval_s")
                  THEN coalesce(o.n, 0)
                  ELSE greatest(coalesce(b."listed_count", 0) - coalesce(o.n, 0), 0) END AS affected
        FROM "company_boards" b LEFT JOIN o ON o.bid = b."id"
       WHERE b."retired_at" IS NULL AND (b."paused_until" IS NULL OR b."paused_until" <= now())
         AND (b."fail_reason" IS NOT NULL
              OR b."read_ok_at" IS NULL OR b."read_ok_at" < now() - make_interval(secs => 2 * b."refresh_interval_s")
              OR (b."listing_complete" AND coalesce(b."listed_count", 0) > coalesce(o.n, 0)))
    )
    SELECT x."id", x."ats", x."slug", x.state, x.affected FROM x WHERE x.affected > 0
     ORDER BY x.affected DESC, x."id" LIMIT least(greatest(p_limit, 1), 200);
END $$;--> statement-breakpoint
ALTER FUNCTION support_crawl_worst(integer) OWNER TO autopilot_migrator;--> statement-breakpoint
REVOKE ALL ON FUNCTION support_crawl_worst(integer) FROM PUBLIC;--> statement-breakpoint
GRANT EXECUTE ON FUNCTION support_crawl_worst(integer) TO autopilot_support;--> statement-breakpoint
CREATE FUNCTION support_crawl_backlogs()
  RETURNS TABLE ("what" text, "n" integer)
  LANGUAGE plpgsql SECURITY DEFINER VOLATILE PARALLEL UNSAFE
  SET search_path = pg_catalog, public
  SET app.billing_lookup = '' SET app.gmail_lookup = '' SET app.auth_lookup = ''
  SET app.audio_sweep = '' SET app.job_closure = '' SET app.llm_budget = '' SET app.notify_lookup = ''
  SET app.files_sweep = '' SET app.outbox_admin = '' SET app.enrich_demand = ''
  SET app.match_fanout = '' SET app.ops_metrics = '' SET app.audit_export = ''
  SET app.email_fingerprint = '' SET app.account_flags = '' SET app.posting_clear = ''
  SET app.push_token_claim = '' SET app.send_pilot = ''
  SET app.employer_claims = '' SET app.drafted_recovery = '' SET app.employer_listing = '' SET app.mail_gate = ''
  SET app.employer_user_id = '' SET app.employer_org_id = '' SET app.employer_sign_in = '' SET app.send_health = ''
  SET app.crawl_demand = '' SET app.detail_request = '' SET app.job_archive = '' SET app.invite_redeem = ''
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
  PERFORM set_config('app.support_check', '', true);
  IF v_ok IS NOT TRUE THEN
    RAISE EXCEPTION 'an active administrator is required' USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN QUERY
    SELECT 'due:' || coalesce(b."crawl_lane", 'none'), count(*)::integer FROM "company_boards" b
     WHERE b."retired_at" IS NULL AND (b."paused_until" IS NULL OR b."paused_until" <= now())
       AND coalesce(b."due_at", b."last_checked_at", '-infinity') <= now()
     GROUP BY coalesce(b."crawl_lane", 'none')
    UNION ALL
    SELECT 'details_waiting', count(*)::integer FROM "posting_detail_queue";
END $$;--> statement-breakpoint
ALTER FUNCTION support_crawl_backlogs() OWNER TO autopilot_migrator;--> statement-breakpoint
REVOKE ALL ON FUNCTION support_crawl_backlogs() FROM PUBLIC;--> statement-breakpoint
GRANT EXECUTE ON FUNCTION support_crawl_backlogs() TO autopilot_support;
--> statement-breakpoint
-- @contract policy audit_events.audit_events_support_posting_insert released-in 9d044da2866061c52da5545183d9de9e33058ef1
-- @contract policy audit_events.audit_events_support_crawl_select released-in 9d044da2866061c52da5545183d9de9e33058ef1
