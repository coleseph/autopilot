-- T-963 (W2's open condition on T-823): a live saved search makes the boards it depends on count as
-- in demand, so they are crawled at the demand cadence (every 6 hours at most).
--
-- saved_search_boards: for each live search, the boards of the open jobs it covers, at most 20 boards
-- a search (the ones with the most matching roles), so a broad search cannot put most boards in
-- demand and crowd out the boards that people have matches or applications on. The matcher's job
-- (scope saved_search_match) fills it by the same filters as the search page and refreshes a search
-- at most once a day (saved_searches.boards_checked_at). It holds no name or text of a search: only
-- ids and a count. A paused search stops counting at once (the function joins `paused`); a deleted
-- search, its user and its boards take their rows with them (cascade).
--
-- The crawl worker still asks one SECURITY DEFINER function, app_crawl_board_demand; it gets one
-- more way to answer yes. The migrator role reads the two columns it needs behind the same gate as
-- before (app.crawl_demand, opened only by that function). User-owned table: RLS in this migration;
-- no policy for autopilot_app, which never reads it.
ALTER TABLE "saved_searches" ADD COLUMN "boards_checked_at" timestamp with time zone;
--> statement-breakpoint
CREATE TABLE "saved_search_boards" (
	"search_id" uuid NOT NULL,
	"board_id" uuid NOT NULL,
	"user_id" uuid NOT NULL,
	"roles" smallint NOT NULL,
	CONSTRAINT "saved_search_boards_pk" PRIMARY KEY ("search_id", "board_id"),
	CONSTRAINT "saved_search_boards_roles_ck" CHECK ("saved_search_boards"."roles" > 0)
);
--> statement-breakpoint
ALTER TABLE "saved_search_boards" ADD CONSTRAINT "saved_search_boards_search_id_fk" FOREIGN KEY ("search_id") REFERENCES "public"."saved_searches"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "saved_search_boards" ADD CONSTRAINT "saved_search_boards_board_id_fk" FOREIGN KEY ("board_id") REFERENCES "public"."company_boards"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "saved_search_boards" ADD CONSTRAINT "saved_search_boards_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "saved_search_boards_board_idx" ON "saved_search_boards" USING btree ("board_id");--> statement-breakpoint
CREATE INDEX "saved_search_boards_user_idx" ON "saved_search_boards" USING btree ("user_id");--> statement-breakpoint
CREATE INDEX "saved_searches_boards_due_idx" ON "saved_searches" USING btree ("boards_checked_at" NULLS FIRST) WHERE not paused;--> statement-breakpoint
ALTER TABLE "saved_search_boards" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "saved_search_boards" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY "saved_search_boards_match_select" ON "saved_search_boards" FOR SELECT TO autopilot_worker USING (app_current_system_scope() = 'saved_search_match');--> statement-breakpoint
CREATE POLICY "saved_search_boards_match_insert" ON "saved_search_boards" FOR INSERT TO autopilot_worker WITH CHECK (app_current_system_scope() = 'saved_search_match');--> statement-breakpoint
CREATE POLICY "saved_search_boards_match_delete" ON "saved_search_boards" FOR DELETE TO autopilot_worker USING (app_current_system_scope() = 'saved_search_match');--> statement-breakpoint
CREATE POLICY "saved_search_boards_crawl_demand_gate" ON "saved_search_boards" FOR SELECT TO autopilot_migrator USING (current_setting('app.crawl_demand', true) = 'on');--> statement-breakpoint
GRANT SELECT, INSERT, DELETE ON "saved_search_boards" TO autopilot_worker;--> statement-breakpoint
GRANT SELECT ("search_id", "board_id") ON "saved_search_boards" TO autopilot_migrator;--> statement-breakpoint
GRANT UPDATE ("boards_checked_at") ON "saved_searches" TO autopilot_worker;--> statement-breakpoint
GRANT SELECT ("id", "paused") ON "saved_searches" TO autopilot_migrator;--> statement-breakpoint
CREATE POLICY "saved_searches_crawl_demand_gate" ON "saved_searches" FOR SELECT TO autopilot_migrator USING (current_setting('app.crawl_demand', true) = 'on');--> statement-breakpoint
COMMENT ON COLUMN "saved_search_boards"."search_id" IS 'class=S1 flags=';--> statement-breakpoint
COMMENT ON COLUMN "saved_search_boards"."board_id" IS 'class=S0 flags=';--> statement-breakpoint
COMMENT ON COLUMN "saved_search_boards"."user_id" IS 'class=S1 flags=';--> statement-breakpoint
COMMENT ON COLUMN "saved_search_boards"."roles" IS 'class=S1 flags=';--> statement-breakpoint
COMMENT ON COLUMN "saved_searches"."boards_checked_at" IS 'class=S1 flags=';--> statement-breakpoint
CREATE OR REPLACE FUNCTION app_crawl_board_demand(p_board uuid) RETURNS boolean
  LANGUAGE plpgsql SECURITY DEFINER VOLATILE PARALLEL UNSAFE
  SET search_path = pg_catalog, public
  SET app.billing_lookup = '' SET app.gmail_lookup = '' SET app.auth_lookup = ''
  SET app.support_user = '' SET app.support_scope = '' SET app.support_check = ''
  SET app.audio_sweep = '' SET app.job_closure = '' SET app.llm_budget = '' SET app.notify_lookup = ''
  SET app.files_sweep = '' SET app.outbox_admin = '' SET app.enrich_demand = ''
  SET app.match_fanout = '' SET app.ops_metrics = '' SET app.audit_export = ''
  SET app.email_fingerprint = '' SET app.account_flags = '' SET app.posting_clear = ''
  SET app.push_token_claim = '' SET app.send_pilot = ''
  SET app.employer_user_id = '' SET app.employer_org_id = '' SET app.employer_sign_in = '' SET app.send_health = ''
  SET app.crawl_demand = '' SET app.detail_request = '' SET app.job_archive = '' SET app.invite_redeem = ''
  SET app.drafted_recovery = '' SET app.employer_claims = '' SET app.employer_listing = '' SET app.mail_gate = ''
AS $$
#variable_conflict use_column
DECLARE
  v_demand boolean;
BEGIN
  IF app_current_user_id() IS NOT NULL OR app_current_system_scope() IS DISTINCT FROM 'discovery' THEN
    RAISE EXCEPTION 'board demand needs system scope discovery and no user' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF p_board IS NULL THEN
    RETURN false;
  END IF;
  PERFORM set_config('app.enrich_demand', 'on', true);
  PERFORM set_config('app.crawl_demand', 'on', true);
  SELECT
    EXISTS (
      SELECT 1
        FROM "jobs" j
        JOIN "profile_titles" pt ON pt."title_id" = j."title_id"
        JOIN "profiles" p ON p."id" = pt."profile_id"
        JOIN "users" u ON u."id" = p."user_id"
       WHERE j."board_id" = p_board AND j."closed_at" IS NULL
         AND p."archived_at" IS NULL AND u."status" = 'active' AND u."deleted_at" IS NULL)
    OR EXISTS (
      SELECT 1
        FROM "jobs" j
        JOIN "applications" a ON a."job_id" = j."id"
       WHERE j."board_id" = p_board
         AND a."state" NOT IN ('discovered', 'matched', 'skipped', 'rejected', 'withdrawn', 'failed_final', 'ghosted'))
    OR EXISTS (
      SELECT 1
        FROM "saved_search_boards" sb
        JOIN "saved_searches" ss ON ss."id" = sb."search_id"
       WHERE sb."board_id" = p_board AND NOT ss."paused")
    INTO v_demand;
  PERFORM set_config('app.enrich_demand', '', true);
  PERFORM set_config('app.crawl_demand', '', true);
  RETURN coalesce(v_demand, false);
END $$;
