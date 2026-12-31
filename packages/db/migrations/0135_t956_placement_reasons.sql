-- T-956 part 4b (W2's condition on #899; design D1): why the lane policy placed an application where
-- it is. Expand only: one nullable column holding the policy's reason codes (`terms_need_person`,
-- `system_not_open`, `review_chosen`, ...), written in the same transaction as the move that the
-- placement caused. Null means no placement has been stored (every row from before this column).
-- The codes are a closed list of the policy's own words, not text the person wrote, so the column is
-- S1 and keeps the table's existing RLS policy and grants.
ALTER TABLE "applications" ADD COLUMN "placement_reasons" text[];
--> statement-breakpoint
COMMENT ON COLUMN "applications"."placement_reasons" IS 'class=S1 flags=';
--> statement-breakpoint
GRANT SELECT ("placement_reasons") ON "applications" TO autopilot_analytics;
