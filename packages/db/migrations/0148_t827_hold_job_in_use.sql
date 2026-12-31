-- T-827 follow-up (W2 on #944): a use of a job that has not committed yet holds the job.
-- The archive locks its rows FOR UPDATE and asks app_jobs_in_use, which sees only what is
-- committed. A write that makes a job "in use" without changing a foreign key (a save, an unskip,
-- a flag set on an existing counter row) took no lock on the job, so it could commit between the
-- question and the clearing of the text. Inserts and key changes already lock the job through their
-- foreign key. These two triggers add the lock for the rest, for every writer, now and later: the
-- archive's `FOR UPDATE SKIP LOCKED` then passes the job by, and a writer that comes second waits
-- for the archive and saves a job that has already been archived, as it would a moment later.
GRANT UPDATE ("scam_scored_hash") ON "jobs" TO autopilot_migrator;
--> statement-breakpoint
CREATE FUNCTION app_hold_job_in_use() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER VOLATILE PARALLEL UNSAFE
  SET search_path = pg_catalog, public
  SET app.billing_lookup = '' SET app.gmail_lookup = '' SET app.auth_lookup = ''
  SET app.support_user = '' SET app.support_scope = '' SET app.support_check = ''
  SET app.audio_sweep = '' SET app.job_closure = '' SET app.llm_budget = '' SET app.notify_lookup = ''
  SET app.files_sweep = '' SET app.outbox_admin = '' SET app.enrich_demand = ''
  SET app.match_fanout = '' SET app.ops_metrics = '' SET app.audit_export = ''
  SET app.email_fingerprint = '' SET app.account_flags = '' SET app.posting_clear = ''
  SET app.push_token_claim = '' SET app.send_pilot = ''
  SET app.employer_user_id = '' SET app.employer_org_id = '' SET app.employer_sign_in = '' SET app.send_health = ''
  SET app.crawl_demand = '' SET app.detail_request = '' SET app.job_archive = '' SET app.invite_redeem = ''
AS $$
BEGIN
  PERFORM 1 FROM jobs WHERE id = NEW.job_id FOR KEY SHARE;
  RETURN NEW;
END $$;
--> statement-breakpoint
ALTER FUNCTION app_hold_job_in_use() OWNER TO autopilot_migrator;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app_hold_job_in_use() FROM PUBLIC;
--> statement-breakpoint
CREATE TRIGGER "matches_hold_job_in_use" BEFORE UPDATE OF "saved_at", "status" ON "matches"
  FOR EACH ROW EXECUTE FUNCTION app_hold_job_in_use();
--> statement-breakpoint
CREATE TRIGGER "posting_report_flags_hold_job_in_use"
  BEFORE UPDATE OF "flagged_at", "auto_flagged_at", "auto_cleared_at" ON "posting_report_flags"
  FOR EACH ROW EXECUTE FUNCTION app_hold_job_in_use();
