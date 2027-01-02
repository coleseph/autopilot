-- T-1014 part 2c (docs/design/T-1013.md section 4.2): boards whose form refused our address or a tag.
-- Expand only: one new table. It names no person and holds no time, so it cannot say who applied where.
CREATE TABLE "mail_address_refusals" (
	"board_id" uuid NOT NULL,
	"way" text NOT NULL,
	"domain" text NOT NULL,
	CONSTRAINT "mail_address_refusals_pk" PRIMARY KEY("board_id","way","domain"),
	CONSTRAINT "mail_address_refusals_way_ck" CHECK ("mail_address_refusals"."way" in ('application', 'forwarding')),
	CONSTRAINT "mail_address_refusals_domain_ck" CHECK (("mail_address_refusals"."way" = 'application') = ("mail_address_refusals"."domain" <> '') and length("mail_address_refusals"."domain") <= 253)
);
--> statement-breakpoint
ALTER TABLE "mail_address_refusals" ADD CONSTRAINT "mail_address_refusals_board_id_company_boards_id_fk" FOREIGN KEY ("board_id") REFERENCES "public"."company_boards"("id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
-- The API adds a row when a send of our own runner ends well on the second address. Nobody changes one.
GRANT SELECT, INSERT ON "mail_address_refusals" TO autopilot_app;
--> statement-breakpoint
GRANT SELECT ON "mail_address_refusals" TO autopilot_worker;
--> statement-breakpoint
GRANT SELECT ("board_id", "way", "domain") ON "mail_address_refusals" TO autopilot_analytics;
--> statement-breakpoint
COMMENT ON COLUMN "mail_address_refusals"."board_id" IS 'class=S0 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "mail_address_refusals"."way" IS 'class=S0 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "mail_address_refusals"."domain" IS 'class=S0 flags=';
