-- T-829 (part 2): when a board is retired as gone, look for the employer on the other hiring systems
-- and propose the new board with the evidence. Expand only.
--   company_boards.move_checked_at: when the search for a moved employer ran for this retired board.
--   board_proposals: a board that may be where an employer moved to. A proposal is only a proposal:
--     nothing here registers a board or crawls it; a person or a later step decides. Holds no user data.
ALTER TABLE "company_boards" ADD COLUMN "move_checked_at" timestamp with time zone;--> statement-breakpoint
CREATE TABLE "board_proposals" (
	"id" uuid PRIMARY KEY DEFAULT uuid_generate_v7() NOT NULL,
	"retired_board_id" uuid NOT NULL,
	"company_id" uuid,
	"ats" text NOT NULL,
	"slug" text NOT NULL,
	"evidence" text NOT NULL,
	"detail" text,
	"status" text DEFAULT 'open' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "board_proposals_evidence_known" CHECK ("evidence" IN ('same_slug', 'careers_link')),
	CONSTRAINT "board_proposals_status_known" CHECK ("status" IN ('open', 'accepted', 'dismissed'))
);--> statement-breakpoint
ALTER TABLE "board_proposals" ADD CONSTRAINT "board_proposals_retired_board_id_company_boards_id_fk" FOREIGN KEY ("retired_board_id") REFERENCES "public"."company_boards"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "board_proposals" ADD CONSTRAINT "board_proposals_company_id_companies_id_fk" FOREIGN KEY ("company_id") REFERENCES "public"."companies"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "board_proposals_board_ats_slug_key" ON "board_proposals" USING btree ("retired_board_id", "ats", "slug");--> statement-breakpoint
CREATE INDEX "board_proposals_company_idx" ON "board_proposals" USING btree ("company_id");--> statement-breakpoint
GRANT SELECT, INSERT ON "board_proposals" TO autopilot_worker;--> statement-breakpoint
GRANT UPDATE ("status", "updated_at") ON "board_proposals" TO autopilot_worker;--> statement-breakpoint
GRANT SELECT ("move_checked_at") ON "company_boards" TO autopilot_analytics;--> statement-breakpoint
GRANT SELECT ("id", "retired_board_id", "company_id", "ats", "slug", "evidence", "detail", "status", "created_at", "updated_at") ON "board_proposals" TO autopilot_analytics;--> statement-breakpoint
COMMENT ON COLUMN "company_boards"."move_checked_at" IS 'class=S0 flags=';--> statement-breakpoint
COMMENT ON COLUMN "board_proposals"."id" IS 'class=S0 flags=';--> statement-breakpoint
COMMENT ON COLUMN "board_proposals"."retired_board_id" IS 'class=S0 flags=';--> statement-breakpoint
COMMENT ON COLUMN "board_proposals"."company_id" IS 'class=S0 flags=';--> statement-breakpoint
COMMENT ON COLUMN "board_proposals"."ats" IS 'class=S0 flags=';--> statement-breakpoint
COMMENT ON COLUMN "board_proposals"."slug" IS 'class=S0 flags=';--> statement-breakpoint
COMMENT ON COLUMN "board_proposals"."evidence" IS 'class=S0 flags=';--> statement-breakpoint
COMMENT ON COLUMN "board_proposals"."detail" IS 'class=S0 flags=';--> statement-breakpoint
COMMENT ON COLUMN "board_proposals"."status" IS 'class=S0 flags=';--> statement-breakpoint
COMMENT ON COLUMN "board_proposals"."created_at" IS 'class=S0 flags=';--> statement-breakpoint
COMMENT ON COLUMN "board_proposals"."updated_at" IS 'class=S0 flags=';
