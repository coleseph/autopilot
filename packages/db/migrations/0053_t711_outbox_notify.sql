-- T-711 part 3: wake listening workers when outbox rows are enqueued. One NOTIFY per statement,
-- with no payload (no ids, no topic): a listener learns only that there may be work and claims it
-- through the audited outbox_drain scope as before. Polling remains the fallback.
CREATE FUNCTION app_outbox_notify() RETURNS trigger
  LANGUAGE plpgsql SECURITY INVOKER
  SET search_path = pg_catalog, public
AS $$
BEGIN
  PERFORM pg_notify('outbox_ready', '');
  RETURN NULL;
END $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app_outbox_notify() FROM PUBLIC;
--> statement-breakpoint
CREATE TRIGGER "outbox_notify" AFTER INSERT ON "outbox"
  FOR EACH STATEMENT EXECUTE FUNCTION app_outbox_notify();
