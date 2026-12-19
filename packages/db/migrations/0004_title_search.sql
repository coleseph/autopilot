-- T-201: title search. pg_trgm powers fuzzy ranking. The catalog is global reference data
-- that nothing has written yet, so tightening family_id to NOT NULL here is safe in one step.
CREATE EXTENSION IF NOT EXISTS pg_trgm;--> statement-breakpoint
ALTER TABLE "title_catalog" ALTER COLUMN "family_id" SET NOT NULL;--> statement-breakpoint
CREATE INDEX "title_catalog_normalized_trgm_idx" ON "title_catalog" USING gin ("normalized" gin_trgm_ops);--> statement-breakpoint
CREATE UNIQUE INDEX "title_families_name_key" ON "title_families" USING btree ("name");--> statement-breakpoint
ALTER TABLE "title_catalog" ADD CONSTRAINT "title_catalog_title_source_key" UNIQUE NULLS NOT DISTINCT("normalized","source","onet_code");