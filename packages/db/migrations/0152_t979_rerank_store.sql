-- T-979 (docs/design/T-979.md D1): the model's second opinion of a match is stored with what it was
-- about, so a later run asks again only when that changed. Expand only: three nullable columns on a
-- user table that already has row security. Old code ignores them.
ALTER TABLE "matches" ADD COLUMN "rerank_key" text;--> statement-breakpoint
ALTER TABLE "matches" ADD COLUMN "rerank_tries" smallint;--> statement-breakpoint
ALTER TABLE "matches" ADD COLUMN "rerank_tried_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "matches" ADD CONSTRAINT "matches_rerank_tries_ck" CHECK ("matches"."rerank_tries" is null or "matches"."rerank_tries" between 0 and 3);--> statement-breakpoint
-- The key is a digest over the person's titles and skills (S1, flag F: derived from the person's own titles and skills): analytics does not read it.
COMMENT ON COLUMN "matches"."rerank_key" IS 'class=S1 flags=F';--> statement-breakpoint
COMMENT ON COLUMN "matches"."rerank_tries" IS 'class=S1 flags=';--> statement-breakpoint
COMMENT ON COLUMN "matches"."rerank_tried_at" IS 'class=S1 flags=';
--> statement-breakpoint
-- Counts and times are plain S1 columns, which analytics reads like the rest of the table.
GRANT SELECT ("rerank_tries", "rerank_tried_at") ON "matches" TO autopilot_analytics;
