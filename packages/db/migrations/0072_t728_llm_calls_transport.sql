-- T-728 (D12 amendment): which transport answered each model call. `scripted` rows come only from
-- the full-stack system test (dev and test) and always cost 0, so COGS leaves them out. Expand
-- only: rows written before this column stay NULL.
ALTER TABLE "llm_calls" ADD COLUMN "transport" text;
--> statement-breakpoint
COMMENT ON COLUMN "llm_calls"."transport" IS 'class=S1 flags=';
--> statement-breakpoint
GRANT SELECT ("transport") ON "llm_calls" TO autopilot_analytics;
