-- T-704 (docs/design/T-704.md section 3.6): the experience facts a draft cites, so an approval's
-- input fingerprint covers them and a cited fact edited or deleted after the approval makes it
-- stale. Expand only: a nullable column. A draft saved before this migration has no list, and
-- the fingerprint then treats it as citing nothing (the next save fills it).
ALTER TABLE "application_drafts" ADD COLUMN "cited_fact_ids" uuid[];
--> statement-breakpoint
COMMENT ON COLUMN "application_drafts"."cited_fact_ids" IS 'class=S1 flags=';
--> statement-breakpoint
GRANT SELECT ("cited_fact_ids") ON "application_drafts" TO autopilot_analytics;
