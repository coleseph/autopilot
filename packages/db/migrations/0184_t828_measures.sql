-- T-828 (part 2): the counts behind the four crawl measures. Expand only; global tables, no user data, so no
-- row level security. Written by the role step and the closing step (crawl_latency_hourly) and by the
-- crawl.measures pass (crawl_measures). Retention 90 and 400 days (the retention purge deletes by `hour`).
CREATE TABLE "crawl_latency_hourly" (
	"hour" timestamp with time zone NOT NULL,
	"ats" text NOT NULL,
	"kind" text NOT NULL,
	"within_n" integer DEFAULT 0 NOT NULL,
	"over_n" integer DEFAULT 0 NOT NULL,
	CONSTRAINT "crawl_latency_hourly_pkey" PRIMARY KEY ("hour", "ats", "kind"),
	CONSTRAINT "crawl_latency_hourly_kind_known" CHECK ("kind" IN ('searchable', 'closed'))
);--> statement-breakpoint
CREATE TABLE "crawl_measures" (
	"hour" timestamp with time zone NOT NULL,
	"ats" text NOT NULL,
	"boards_active" integer DEFAULT 0 NOT NULL,
	"boards_never_read" integer DEFAULT 0 NOT NULL,
	"boards_fresh" integer DEFAULT 0 NOT NULL,
	"boards_paused" integer DEFAULT 0 NOT NULL,
	"boards_failing" integer DEFAULT 0 NOT NULL,
	"boards_cut_off" integer DEFAULT 0 NOT NULL,
	"listed" integer DEFAULT 0 NOT NULL,
	"elsewhere" integer DEFAULT 0 NOT NULL,
	"stored" integer DEFAULT 0 NOT NULL,
	"covered" integer DEFAULT 0 NOT NULL,
	"leftover" integer DEFAULT 0 NOT NULL,
	"jobs_open" integer DEFAULT 0 NOT NULL,
	"jobs_unconfirmed" integer DEFAULT 0 NOT NULL,
	"quarantined" integer DEFAULT 0 NOT NULL,
	"details_waiting" integer DEFAULT 0 NOT NULL,
	"searchable_within" integer DEFAULT 0 NOT NULL,
	"searchable_over" integer DEFAULT 0 NOT NULL,
	"searchable_waiting" integer DEFAULT 0 NOT NULL,
	"closed_within" integer DEFAULT 0 NOT NULL,
	"closed_over" integer DEFAULT 0 NOT NULL,
	"closed_waiting" integer DEFAULT 0 NOT NULL,
	"listed_now_cohort" integer DEFAULT 0 NOT NULL,
	"listed_then_cohort" integer DEFAULT 0 NOT NULL,
	"measured_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "crawl_measures_pkey" PRIMARY KEY ("hour", "ats")
);--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE, DELETE ON "crawl_latency_hourly" TO autopilot_worker;--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE, DELETE ON "crawl_measures" TO autopilot_worker;--> statement-breakpoint
GRANT SELECT ("hour", "ats", "kind", "within_n", "over_n") ON "crawl_latency_hourly" TO autopilot_app;--> statement-breakpoint
GRANT SELECT ("hour", "ats", "boards_active", "boards_never_read", "boards_fresh", "boards_paused", "boards_failing", "boards_cut_off", "listed", "elsewhere", "stored", "covered", "leftover", "jobs_open", "jobs_unconfirmed", "quarantined", "details_waiting", "searchable_within", "searchable_over", "searchable_waiting", "closed_within", "closed_over", "closed_waiting", "listed_now_cohort", "listed_then_cohort", "measured_at") ON "crawl_measures" TO autopilot_app;--> statement-breakpoint
GRANT SELECT ("hour", "ats", "kind", "within_n", "over_n") ON "crawl_latency_hourly" TO autopilot_analytics;--> statement-breakpoint
GRANT SELECT ("hour", "ats", "boards_active", "boards_never_read", "boards_fresh", "boards_paused", "boards_failing", "boards_cut_off", "listed", "elsewhere", "stored", "covered", "leftover", "jobs_open", "jobs_unconfirmed", "quarantined", "details_waiting", "searchable_within", "searchable_over", "searchable_waiting", "closed_within", "closed_over", "closed_waiting", "listed_now_cohort", "listed_then_cohort", "measured_at") ON "crawl_measures" TO autopilot_analytics;--> statement-breakpoint
COMMENT ON COLUMN "crawl_latency_hourly"."hour" IS 'class=S0 flags=';--> statement-breakpoint
COMMENT ON COLUMN "crawl_latency_hourly"."ats" IS 'class=S0 flags=';--> statement-breakpoint
COMMENT ON COLUMN "crawl_latency_hourly"."kind" IS 'class=S0 flags=';--> statement-breakpoint
COMMENT ON COLUMN "crawl_latency_hourly"."within_n" IS 'class=S0 flags=';--> statement-breakpoint
COMMENT ON COLUMN "crawl_latency_hourly"."over_n" IS 'class=S0 flags=';--> statement-breakpoint
COMMENT ON COLUMN "crawl_measures"."hour" IS 'class=S0 flags=';--> statement-breakpoint
COMMENT ON COLUMN "crawl_measures"."ats" IS 'class=S0 flags=';--> statement-breakpoint
COMMENT ON COLUMN "crawl_measures"."boards_active" IS 'class=S0 flags=';--> statement-breakpoint
COMMENT ON COLUMN "crawl_measures"."boards_never_read" IS 'class=S0 flags=';--> statement-breakpoint
COMMENT ON COLUMN "crawl_measures"."boards_fresh" IS 'class=S0 flags=';--> statement-breakpoint
COMMENT ON COLUMN "crawl_measures"."boards_paused" IS 'class=S0 flags=';--> statement-breakpoint
COMMENT ON COLUMN "crawl_measures"."boards_failing" IS 'class=S0 flags=';--> statement-breakpoint
COMMENT ON COLUMN "crawl_measures"."boards_cut_off" IS 'class=S0 flags=';--> statement-breakpoint
COMMENT ON COLUMN "crawl_measures"."listed" IS 'class=S0 flags=';--> statement-breakpoint
COMMENT ON COLUMN "crawl_measures"."elsewhere" IS 'class=S0 flags=';--> statement-breakpoint
COMMENT ON COLUMN "crawl_measures"."stored" IS 'class=S0 flags=';--> statement-breakpoint
COMMENT ON COLUMN "crawl_measures"."covered" IS 'class=S0 flags=';--> statement-breakpoint
COMMENT ON COLUMN "crawl_measures"."leftover" IS 'class=S0 flags=';--> statement-breakpoint
COMMENT ON COLUMN "crawl_measures"."jobs_open" IS 'class=S0 flags=';--> statement-breakpoint
COMMENT ON COLUMN "crawl_measures"."jobs_unconfirmed" IS 'class=S0 flags=';--> statement-breakpoint
COMMENT ON COLUMN "crawl_measures"."quarantined" IS 'class=S0 flags=';--> statement-breakpoint
COMMENT ON COLUMN "crawl_measures"."details_waiting" IS 'class=S0 flags=';--> statement-breakpoint
COMMENT ON COLUMN "crawl_measures"."searchable_within" IS 'class=S0 flags=';--> statement-breakpoint
COMMENT ON COLUMN "crawl_measures"."searchable_over" IS 'class=S0 flags=';--> statement-breakpoint
COMMENT ON COLUMN "crawl_measures"."searchable_waiting" IS 'class=S0 flags=';--> statement-breakpoint
COMMENT ON COLUMN "crawl_measures"."closed_within" IS 'class=S0 flags=';--> statement-breakpoint
COMMENT ON COLUMN "crawl_measures"."closed_over" IS 'class=S0 flags=';--> statement-breakpoint
COMMENT ON COLUMN "crawl_measures"."closed_waiting" IS 'class=S0 flags=';--> statement-breakpoint
COMMENT ON COLUMN "crawl_measures"."listed_now_cohort" IS 'class=S0 flags=';--> statement-breakpoint
COMMENT ON COLUMN "crawl_measures"."listed_then_cohort" IS 'class=S0 flags=';--> statement-breakpoint
COMMENT ON COLUMN "crawl_measures"."measured_at" IS 'class=S0 flags=';
