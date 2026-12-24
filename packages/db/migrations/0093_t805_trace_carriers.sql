-- T-805 (docs/design/T-805.md section 4): the trace of the work that queued an outbox row is found
-- by SQL, and an application event can no longer hold a made-up trace id. Expand only.
--
-- outbox.trace_id is the 32-hex trace id read from payload.trace.traceparent (W3C
-- `00-<trace-id>-<span-id>-<flags>`: characters 4 to 35). NULL for rows written before this change
-- (the read schema keeps `trace` optional for the 7-day retention window). STORED, so it can be
-- indexed; the outbox keeps 7 days of rows, so the table rewrite is small. A trace id is random and
-- about no one (S0).
ALTER TABLE "outbox" ADD COLUMN "trace_id" text
  GENERATED ALWAYS AS (substring("payload" -> 'trace' ->> 'traceparent' FROM 4 FOR 32)) STORED;
--> statement-breakpoint
CREATE INDEX "outbox_trace_id_idx" ON "outbox" ("trace_id") WHERE "trace_id" IS NOT NULL;
--> statement-breakpoint
COMMENT ON COLUMN "outbox"."trace_id" IS 'class=S0 flags=';
--> statement-breakpoint
-- Every writer of application_events goes through applyTransition, which now stores the origin's
-- W3C trace id. NOT VALID: existing rows (wf: and uuid forms) are not checked; a later contract
-- migration validates once they are gone. NULL stays allowed until then.
ALTER TABLE "application_events"
  ADD CONSTRAINT "application_events_trace_id_w3c" CHECK ("trace_id" IS NULL OR "trace_id" ~ '^[0-9a-f]{32}$') NOT VALID;
