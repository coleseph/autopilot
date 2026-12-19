-- T-726 (D-24): the extension sends a random install id when it pairs. A later pairing by the
-- same user from the same install revokes the older pairing in the same transaction, so the
-- device list shows one entry per browser. Expand-only: a nullable column and an index. The id is
-- not a secret and grants nothing; the column keeps the table's existing RLS policy and is not
-- granted to autopilot_analytics.
ALTER TABLE "extension_pairings" ADD COLUMN "installation_id" uuid;
--> statement-breakpoint
CREATE INDEX "extension_pairings_installation_idx" ON "extension_pairings" USING btree ("user_id","installation_id");
