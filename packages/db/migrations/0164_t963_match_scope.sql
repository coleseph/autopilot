-- T-963 part 2: matching new jobs to saved searches as they arrive (expand only).
--   * job_search gets an index on indexed_seq, so "the jobs indexed since this search last looked"
--     reads only the new rows, not the whole index, once per saved search per run.
--   * One scope, `saved_search_match`, with no user: the matcher reads the live saved searches of
--     everyone, records the alerts it finds and moves each search's `seen_seq`, all in one
--     transaction with one audit row. The policies below answer only that scope; every other worker
--     use of these tables stays in the one user's own transaction.
--   * The worker may change nothing in saved_searches but `seen_seq`.
CREATE INDEX "job_search_indexed_seq_idx" ON "job_search" USING btree ("indexed_seq");--> statement-breakpoint
REVOKE UPDATE ON "saved_searches" FROM autopilot_worker;--> statement-breakpoint
GRANT UPDATE ("seen_seq") ON "saved_searches" TO autopilot_worker;--> statement-breakpoint
CREATE POLICY "saved_searches_match_select" ON "saved_searches" FOR SELECT TO autopilot_worker USING (app_current_system_scope() = 'saved_search_match');--> statement-breakpoint
CREATE POLICY "saved_searches_match_update" ON "saved_searches" FOR UPDATE TO autopilot_worker USING (app_current_system_scope() = 'saved_search_match') WITH CHECK (app_current_system_scope() = 'saved_search_match');--> statement-breakpoint
CREATE POLICY "saved_search_alerts_match_select" ON "saved_search_alerts" FOR SELECT TO autopilot_worker USING (app_current_system_scope() = 'saved_search_match');--> statement-breakpoint
CREATE POLICY "saved_search_alerts_match_insert" ON "saved_search_alerts" FOR INSERT TO autopilot_worker WITH CHECK (app_current_system_scope() = 'saved_search_match');
