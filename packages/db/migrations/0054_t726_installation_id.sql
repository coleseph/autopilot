-- T-726 (D-24): the extension sends a random install id when it pairs. A later pairing by the
-- same user from the same install revokes the older pairing in the same transaction, so the
-- device list shows one entry per browser. Expand-only: a nullable column and an index. The id is
-- not a secret and grants nothing; the column keeps the table's existing RLS policy. As an S1
-- column with no flags it is readable by autopilot_analytics like the table's other S1 columns
-- (the register-driven grant test requires it).
ALTER TABLE "extension_pairings" ADD COLUMN "installation_id" uuid;
--> statement-breakpoint
CREATE INDEX "extension_pairings_installation_idx" ON "extension_pairings" USING btree ("user_id","installation_id");
--> statement-breakpoint
COMMENT ON COLUMN "extension_pairings"."installation_id" IS 'class=S1 flags=';
--> statement-breakpoint
GRANT SELECT ("installation_id") ON "extension_pairings" TO autopilot_analytics;
