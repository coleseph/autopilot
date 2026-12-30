-- T-950 part 4, two changes to the crawl tables of 0106 and 0112. Both are expand-safe: no column,
-- table or grant is removed, and the previous release inserts and reads as before.
--
-- 1. crawl_board_events keeps one year (docs/design/T-950.md section 3, the register's retention).
--    The table is append-only: UPDATE and TRUNCATE stay rejected for everyone. DELETE is now allowed
--    in exactly one case, a row older than one year removed by the retention job (system scope
--    `retention_purge`), through the worker's table grant (the table has no row level security, as
--    it holds no user data). Any other DELETE, and the cascade allowance of app_reject_mutation, are
--    as before. A purge of a younger row is rejected even in that scope.
-- 2. company_boards derives crawl_lane and host_key again when ats, slug or url change. 0106 filled
--    them on INSERT only, so a board whose page address changed would keep the old host's key and be
--    held, budgeted and counted under the wrong host.
CREATE FUNCTION app_crawl_events_guard()
  RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog, public
AS $$
BEGIN
  IF TG_OP = 'DELETE' AND (
       pg_trigger_depth() > 1
       OR (app_current_system_scope() = 'retention_purge'
           AND OLD.created_at < now() - interval '1 year')) THEN
    RETURN OLD;
  END IF;
  RAISE EXCEPTION '% on append-only table % is not allowed', TG_OP, TG_TABLE_NAME
    USING ERRCODE = 'insufficient_privilege';
END
$$;
--> statement-breakpoint
DROP TRIGGER "crawl_board_events_no_update" ON "crawl_board_events";
--> statement-breakpoint
CREATE TRIGGER "crawl_board_events_no_update" BEFORE UPDATE ON "crawl_board_events"
  FOR EACH ROW EXECUTE FUNCTION app_reject_mutation();
--> statement-breakpoint
CREATE TRIGGER "crawl_board_events_retention" BEFORE DELETE ON "crawl_board_events"
  FOR EACH ROW EXECUTE FUNCTION app_crawl_events_guard();
--> statement-breakpoint
GRANT DELETE ON "crawl_board_events" TO autopilot_worker;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION app_company_boards_crawl_keys()
  RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog, public
AS $$
BEGIN
  IF TG_OP = 'UPDATE'
     AND (NEW.ats, NEW.slug, NEW.url) IS DISTINCT FROM (OLD.ats, OLD.slug, OLD.url) THEN
    NEW.crawl_lane := app_crawl_lane(NEW.ats);
    NEW.host_key := app_crawl_host_key(NEW.ats, NEW.slug, NEW.url);
    RETURN NEW;
  END IF;
  IF NEW.crawl_lane IS NULL THEN NEW.crawl_lane := app_crawl_lane(NEW.ats); END IF;
  IF NEW.host_key IS NULL THEN NEW.host_key := app_crawl_host_key(NEW.ats, NEW.slug, NEW.url); END IF;
  RETURN NEW;
END
$$;
--> statement-breakpoint
CREATE OR REPLACE TRIGGER "company_boards_crawl_keys" BEFORE INSERT OR UPDATE OF "ats", "slug", "url" ON "company_boards"
  FOR EACH ROW EXECUTE FUNCTION app_company_boards_crawl_keys();

-- The crawl keys trigger now also fires on a change of ats, slug or url, and the append-only guard
-- of crawl_board_events is split by statement; the previous release neither updates a board's
-- address nor an event, so it runs as before.
-- @contract trigger company_boards.company_boards_crawl_keys released-in cde7042d718d7476a43779f564cc7ee1255d8493
-- @contract trigger crawl_board_events.crawl_board_events_no_update released-in cde7042d718d7476a43779f564cc7ee1255d8493
