-- T-845 (expand): the kind of an interview, suggested from the invitation or chosen by the person.
ALTER TABLE "interview_items" ADD COLUMN "kind" text;--> statement-breakpoint
ALTER TABLE "interview_items" ADD COLUMN "kind_source" text;--> statement-breakpoint
ALTER TABLE "interview_items" ADD CONSTRAINT "interview_items_kind_ck" CHECK ("interview_items"."kind" is null or "interview_items"."kind" in ('recruiter_screen', 'hiring_manager', 'technical', 'onsite', 'one_way_video', 'ai_interviewer', 'online_assessment', 'take_home', 'coding', 'system_design', 'case', 'panel'));--> statement-breakpoint
ALTER TABLE "interview_items" ADD CONSTRAINT "interview_items_kind_source_ck" CHECK (("interview_items"."kind" is null) = ("interview_items"."kind_source" is null) and ("interview_items"."kind_source" is null or "interview_items"."kind_source" in ('suggested', 'chosen')));--> statement-breakpoint
COMMENT ON COLUMN "interview_items"."kind" IS 'class=S1 flags=';--> statement-breakpoint
COMMENT ON COLUMN "interview_items"."kind_source" IS 'class=S1 flags=';

--> statement-breakpoint
GRANT SELECT ("kind", "kind_source") ON "interview_items" TO autopilot_analytics;
