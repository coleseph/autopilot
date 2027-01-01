-- T-971 part 2 (docs/design/T-971.md D3): a finder run holds a lease. Expand only: two nullable
-- columns and one index on source_finder_runs (added by the part 1 migration, nothing reads it yet).
--
-- A run row is its own lease: `leased_by` and `lease_until` say who holds it, and the partial unique
-- index allows one unfinished run per finder. Every write of a run (its cursor, its counts, the
-- candidates it proposes) happens in one transaction that first updates the row by id and holder
-- while it is unfinished; a run that was taken over finds no row and writes nothing (the T-950 rule).
ALTER TABLE "source_finder_runs" ADD COLUMN "leased_by" text;
--> statement-breakpoint
ALTER TABLE "source_finder_runs" ADD COLUMN "lease_until" timestamp with time zone;
--> statement-breakpoint
CREATE UNIQUE INDEX "source_finder_runs_live_key" ON "source_finder_runs" USING btree ("finder") WHERE "source_finder_runs"."stopped_at" IS NULL;
--> statement-breakpoint
GRANT SELECT ("leased_by", "lease_until") ON "source_finder_runs" TO autopilot_analytics;
--> statement-breakpoint
COMMENT ON COLUMN "source_finder_runs"."leased_by" IS 'class=S0 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "source_finder_runs"."lease_until" IS 'class=S0 flags=';
