-- CO-22 (TM-AUT-03): the provider session id of the web request that wrote an audit event, so
-- granting and revoking Auto correlate per session. Expand only: rows written before this column,
-- and rows from system actors, stay NULL. S1, so analytics may read it like the other S1 columns.
ALTER TABLE "audit_events" ADD COLUMN "session_id" text;
--> statement-breakpoint
COMMENT ON COLUMN "audit_events"."session_id" IS 'class=S1 flags=';
--> statement-breakpoint
GRANT SELECT ("session_id") ON "audit_events" TO autopilot_analytics;
