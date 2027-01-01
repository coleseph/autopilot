-- T-971 part 3 (docs/design/T-971.md D4 step 5): the checker records where an employer moved from.
-- Expand only: one nullable column on source_candidates, written only by the checker.
--
-- `moved_from_board_id` is set on an accepted candidate whose listing has the jobs of a board that
-- is retired or failing: the new board is that employer's new home. The design named an event in
-- crawl_board_events for this; that table is the pause log (every row carries a pause count), so
-- the move is kept on the candidate, where the weekly report reads it.
ALTER TABLE "source_candidates" ADD COLUMN "moved_from_board_id" uuid;
--> statement-breakpoint
ALTER TABLE "source_candidates" ADD CONSTRAINT "source_candidates_moved_from_board_id_company_boards_id_fk" FOREIGN KEY ("moved_from_board_id") REFERENCES "public"."company_boards"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "source_candidates" ADD CONSTRAINT "source_candidates_moved_only_accepted" CHECK ("source_candidates"."moved_from_board_id" IS NULL OR "source_candidates"."status" = 'accepted');
--> statement-breakpoint
CREATE INDEX "source_candidates_moved_from_idx" ON "source_candidates" USING btree ("moved_from_board_id");
--> statement-breakpoint
GRANT SELECT ("moved_from_board_id") ON "source_candidates" TO autopilot_analytics;
--> statement-breakpoint
COMMENT ON COLUMN "source_candidates"."moved_from_board_id" IS 'class=S0 flags=';
--> statement-breakpoint
-- A board another lane proposes as where a retired board's employer moved (T-829 part 2,
-- `board_proposals`) is checked like any other candidate, under a finder name of its own, so the
-- weekly figures keep it apart from the three finders.
ALTER TABLE "source_candidates" DROP CONSTRAINT "source_candidates_finder_known";
--> statement-breakpoint
ALTER TABLE "source_candidates" ADD CONSTRAINT "source_candidates_finder_known" CHECK ("source_candidates"."finder" IN ('common_crawl', 'homepage', 'posting_link', 'user', 'employer', 'directory', 'board_move'));
