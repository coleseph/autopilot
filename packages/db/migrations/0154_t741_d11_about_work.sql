-- T-741 D11: the screen on every line the person saves (docs/design/T-741.md section D11).
-- about_work_hash is the hash of the saved text (or title and employer) that the person confirmed
-- to be about their work after the screen was unsure. A text goes to an embedding or a model call
-- only when the screen says clean or this hash fits it. Expand only: nothing reads it before the
-- code that writes it; rows from before the gate have no mark and are screened on every use.
-- S2, not S1: that a mark exists says the screen was unsure about this person's text, so analytics may not read it.
ALTER TABLE "experience_facts" ADD COLUMN "about_work_hash" text;--> statement-breakpoint
ALTER TABLE "experience_items" ADD COLUMN "about_work_hash" text;--> statement-breakpoint
COMMENT ON COLUMN "experience_facts"."about_work_hash" IS 'class=S2 flags=';--> statement-breakpoint
COMMENT ON COLUMN "experience_items"."about_work_hash" IS 'class=S2 flags=';
