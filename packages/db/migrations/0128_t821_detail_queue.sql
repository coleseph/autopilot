-- T-821: store postings from the board's list first, read details afterwards (F-46).
--
-- posting_detail_queue: one row per posting whose detail (form, pay or text) is waiting to be read,
-- or whose read ended in a final state (given_up, gone) that readers must still see
-- (docs/design/T-821.md D3). A row is deleted when its detail is read, and with its job or board.
-- It holds ids and hashes only: never posting text, no user data, so no row level security
-- (register owner: global).
--
-- posting_detail_lease_seq: every claim and every cancel draws its lease number here, so a number
-- is never issued twice, also after a row was deleted and the posting queued again.
CREATE SEQUENCE "posting_detail_lease_seq" AS bigint;
--> statement-breakpoint
CREATE TABLE "posting_detail_queue" (
	"job_id" uuid PRIMARY KEY NOT NULL,
	"board_id" uuid NOT NULL,
	"crawl_lane" text NOT NULL,
	"host_key" text NOT NULL,
	"detail_ref" jsonb NOT NULL,
	"listing_hash" text NOT NULL,
	"reason" text NOT NULL,
	"state" text DEFAULT 'waiting' NOT NULL,
	"priority" smallint NOT NULL,
	"queued_at" timestamp with time zone NOT NULL,
	"claim_at" timestamp with time zone NOT NULL,
	"unreadable_count" smallint DEFAULT 0 NOT NULL,
	"transit_failures" smallint DEFAULT 0 NOT NULL,
	"lease_seq" bigint NOT NULL,
	"leased_by" text,
	"lease_until" timestamp with time zone,
	CONSTRAINT "posting_detail_queue_reason_known" CHECK ("posting_detail_queue"."reason" IN ('new', 'changed', 'sweep')),
	CONSTRAINT "posting_detail_queue_state_known" CHECK ("posting_detail_queue"."state" IN ('waiting', 'given_up', 'gone')),
	CONSTRAINT "posting_detail_queue_priority_range" CHECK ("posting_detail_queue"."priority" BETWEEN 0 AND 3),
	CONSTRAINT "posting_detail_queue_ref_small" CHECK (pg_column_size("posting_detail_queue"."detail_ref") <= 1024)
);
--> statement-breakpoint
ALTER TABLE "posting_detail_queue" ADD CONSTRAINT "posting_detail_queue_job_id_jobs_id_fk"
  FOREIGN KEY ("job_id") REFERENCES "public"."jobs"("id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "posting_detail_queue" ADD CONSTRAINT "posting_detail_queue_board_id_company_boards_id_fk"
  FOREIGN KEY ("board_id") REFERENCES "public"."company_boards"("id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
CREATE INDEX "posting_detail_queue_claim_idx" ON "posting_detail_queue" USING btree ("crawl_lane", "host_key", "priority", "claim_at", "board_id") WHERE "posting_detail_queue"."state" = 'waiting';
--> statement-breakpoint
CREATE INDEX "posting_detail_queue_board_idx" ON "posting_detail_queue" USING btree ("board_id");
--> statement-breakpoint
CREATE INDEX "posting_detail_queue_leased_idx" ON "posting_detail_queue" USING btree ("board_id") WHERE "posting_detail_queue"."lease_until" IS NOT NULL;
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE, DELETE ON "posting_detail_queue" TO autopilot_worker;
--> statement-breakpoint
GRANT USAGE ON SEQUENCE "posting_detail_lease_seq" TO autopilot_worker;
--> statement-breakpoint
GRANT SELECT ON "posting_detail_queue" TO autopilot_app;
--> statement-breakpoint
GRANT SELECT ("job_id", "board_id", "crawl_lane", "host_key", "detail_ref", "listing_hash", "reason", "state", "priority", "queued_at", "claim_at", "unreadable_count", "transit_failures", "lease_seq", "leased_by", "lease_until") ON "posting_detail_queue" TO autopilot_analytics;
--> statement-breakpoint
COMMENT ON COLUMN "posting_detail_queue"."job_id" IS 'class=S0 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "posting_detail_queue"."board_id" IS 'class=S0 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "posting_detail_queue"."crawl_lane" IS 'class=S0 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "posting_detail_queue"."host_key" IS 'class=S0 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "posting_detail_queue"."detail_ref" IS 'class=S0 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "posting_detail_queue"."listing_hash" IS 'class=S0 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "posting_detail_queue"."reason" IS 'class=S0 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "posting_detail_queue"."state" IS 'class=S0 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "posting_detail_queue"."priority" IS 'class=S0 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "posting_detail_queue"."queued_at" IS 'class=S0 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "posting_detail_queue"."claim_at" IS 'class=S0 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "posting_detail_queue"."unreadable_count" IS 'class=S0 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "posting_detail_queue"."transit_failures" IS 'class=S0 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "posting_detail_queue"."lease_seq" IS 'class=S0 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "posting_detail_queue"."leased_by" IS 'class=S0 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "posting_detail_queue"."lease_until" IS 'class=S0 flags=';
--> statement-breakpoint
-- A job of a detail connector with no form stored has no form read: queue it as new, so readers
-- see "reading" for it. Nothing is deployed yet, so today this inserts no row.
INSERT INTO "posting_detail_queue" ("job_id", "board_id", "crawl_lane", "host_key", "detail_ref",
                                    "listing_hash", "reason", "priority", "queued_at", "claim_at", "lease_seq")
SELECT j."id", b."id", b."crawl_lane", b."host_key",
       jsonb_build_object('v', 1, 'slug', b."slug", 'id', j."external_id"),
       j."listing_hash", 'new', 1, now(), now(), nextval('posting_detail_lease_seq')
  FROM "jobs" j JOIN "company_boards" b ON b."id" = j."board_id"
 WHERE b."ats" IN ('greenhouse', 'smartrecruiters') AND j."closed_at" IS NULL
   AND j."form_schema_id" IS NULL AND j."listing_hash" IS NOT NULL AND j."external_id" IS NOT NULL
   AND b."crawl_lane" IS NOT NULL AND b."host_key" IS NOT NULL AND b."retired_at" IS NULL
ON CONFLICT ("job_id") DO NOTHING;
--> statement-breakpoint
-- A user who is looking at a job whose form is still being read moves that posting to the front
-- (D5). The API role may only read the queue, so it calls one SECURITY DEFINER function. The
-- function acts only for a signed-in user and only on a job that user has a match for; matches are
-- read behind a new gate, `app.detail_request`, that only this function opens and every other
-- definer function pins. It changes and notifies only when the row is not already at the front.
GRANT SELECT ("user_id", "job_id") ON "matches" TO autopilot_migrator;
--> statement-breakpoint
GRANT SELECT ("job_id", "state", "priority"), UPDATE ("priority") ON "posting_detail_queue" TO autopilot_migrator;
--> statement-breakpoint
CREATE POLICY "matches_detail_request_gate" ON "matches" FOR SELECT TO autopilot_migrator
  USING (current_setting('app.detail_request', true) = 'on');
--> statement-breakpoint
CREATE FUNCTION app_request_posting_detail(p_job uuid) RETURNS boolean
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
  SET app.crawl_demand = '' SET app.detail_request = ''
AS $$
#variable_conflict use_column
DECLARE
  v_user uuid := app_current_user_id();
  v_seen boolean;
  v_moved integer;
BEGIN
  IF v_user IS NULL THEN
    RAISE EXCEPTION 'a detail request needs a signed-in user' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF p_job IS NULL THEN
    RETURN false;
  END IF;
  PERFORM set_config('app.detail_request', 'on', true);
  SELECT EXISTS (SELECT 1 FROM "matches" m WHERE m."user_id" = v_user AND m."job_id" = p_job) INTO v_seen;
  PERFORM set_config('app.detail_request', '', true);
  IF NOT v_seen THEN
    RETURN false;
  END IF;
  -- A row someone else holds (a detail commit, another view) is being handled already: skip it,
  -- so a person's job list never waits for, or deadlocks with, the crawl.
  UPDATE "posting_detail_queue" SET "priority" = 0
   WHERE "job_id" IN (SELECT q."job_id" FROM "posting_detail_queue" q
                       WHERE q."job_id" = p_job AND q."state" = 'waiting' AND q."priority" > 0
                         FOR UPDATE SKIP LOCKED);
  GET DIAGNOSTICS v_moved = ROW_COUNT;
  IF v_moved > 0 THEN
    PERFORM pg_notify('crawl_due', '');
  END IF;
  RETURN v_moved > 0;
END $$;
--> statement-breakpoint
ALTER FUNCTION app_request_posting_detail(uuid) OWNER TO autopilot_migrator;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app_request_posting_detail(uuid) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app_request_posting_detail(uuid) TO autopilot_app;
--> statement-breakpoint
-- Waiting details that someone wants go to the front (docs/design/T-821.md D5): the posting has a
-- title an active profile targets, or an application under way. The crawl worker cannot see
-- profiles or applications, so it calls this function once a minute. Each call looks at the next
-- p_window rows of the queue after p_after (in job id order) and answers with how many it moved
-- and where it stopped (NULL at the end of the queue), so one call costs the same however long the
-- queue is. It reuses the gates of app_crawl_board_demand (migration 0126) and opens no new one.
GRANT SELECT ("id", "title_id", "closed_at") ON "jobs" TO autopilot_migrator;
--> statement-breakpoint
CREATE FUNCTION app_promote_wanted_details(p_after uuid, p_window integer)
  RETURNS TABLE (moved integer, next_after uuid)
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
  SET app.crawl_demand = '' SET app.detail_request = ''
AS $$
#variable_conflict use_column
DECLARE
  v_window integer := least(greatest(coalesce(p_window, 0), 1), 1000);
  v_seen integer;
  v_moved integer;
  v_last uuid;
BEGIN
  IF app_current_user_id() IS NOT NULL OR app_current_system_scope() IS DISTINCT FROM 'discovery' THEN
    RAISE EXCEPTION 'promoting details needs system scope discovery and no user' USING ERRCODE = 'insufficient_privilege';
  END IF;
  PERFORM set_config('app.enrich_demand', 'on', true);
  PERFORM set_config('app.crawl_demand', 'on', true);
  WITH scan AS MATERIALIZED (
    SELECT q."job_id", q."state", q."priority"
      FROM "posting_detail_queue" q
     WHERE q."job_id" > coalesce(p_after, '00000000-0000-0000-0000-000000000000'::uuid)
     ORDER BY q."job_id"
     LIMIT v_window),
  wanted AS (
    SELECT s."job_id"
      FROM scan s
     WHERE s."state" = 'waiting' AND s."priority" > 0
       AND (EXISTS (
              SELECT 1 FROM "applications" a
               WHERE a."job_id" = s."job_id"
                 AND a."state" NOT IN ('discovered', 'matched', 'skipped', 'rejected', 'withdrawn', 'failed_final', 'ghosted'))
            OR EXISTS (
              SELECT 1
                FROM "jobs" j
                JOIN "profile_titles" pt ON pt."title_id" = j."title_id"
                JOIN "profiles" p ON p."id" = pt."profile_id"
                JOIN "users" u ON u."id" = p."user_id"
               WHERE j."id" = s."job_id" AND j."closed_at" IS NULL
                 AND p."archived_at" IS NULL AND u."status" = 'active' AND u."deleted_at" IS NULL))),
  locked AS (
    SELECT q."job_id"
      FROM "posting_detail_queue" q JOIN wanted w ON w."job_id" = q."job_id"
     WHERE q."state" = 'waiting' AND q."priority" > 0
       FOR UPDATE OF q SKIP LOCKED),
  moved AS (
    UPDATE "posting_detail_queue" q SET "priority" = 0
      FROM locked l WHERE q."job_id" = l."job_id"
    RETURNING 1)
  SELECT (SELECT count(*) FROM scan)::integer,
         (SELECT count(*) FROM moved)::integer,
         (SELECT s."job_id" FROM scan s ORDER BY s."job_id" DESC LIMIT 1)
    INTO v_seen, v_moved, v_last;
  PERFORM set_config('app.enrich_demand', '', true);
  PERFORM set_config('app.crawl_demand', '', true);
  IF v_moved > 0 THEN
    PERFORM pg_notify('crawl_due', '');
  END IF;
  moved := v_moved;
  -- A short window was the end of the queue: the next call starts from the top.
  next_after := CASE WHEN v_seen < v_window THEN NULL ELSE v_last END;
  RETURN NEXT;
END $$;
--> statement-breakpoint
ALTER FUNCTION app_promote_wanted_details(uuid, integer) OWNER TO autopilot_migrator;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app_promote_wanted_details(uuid, integer) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app_promote_wanted_details(uuid, integer) TO autopilot_worker;
--> statement-breakpoint
-- The new gate is pinned on every definer function, these two included: it opens it in its own body.
DO $$
DECLARE r record;
BEGIN
  FOR r IN
    SELECT p.oid::regprocedure::text AS fn
      FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
     WHERE n.nspname = 'public' AND p.prosecdef
       AND NOT EXISTS (SELECT 1 FROM pg_depend d WHERE d.objid = p.oid AND d.deptype = 'e')
  LOOP
    EXECUTE format('ALTER FUNCTION %s SET app.detail_request = ''''', r.fn);
  END LOOP;
END $$;
