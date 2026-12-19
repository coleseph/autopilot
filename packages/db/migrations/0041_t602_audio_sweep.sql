-- T-602 part 3b (docs/design/T-602.md section 3): the audio sweeper's scope and policies. Expand only.
-- Scope `audio_sweep` (no subject user) lets the worker see and delete audio file rows older than
-- 23 h 30 min, whatever their scan status, and clear the link from a practice session to such a
-- file. The database clock decides what is due; no other row of either table is visible to it.
CREATE POLICY "files_audio_sweep_select" ON "files" FOR SELECT TO autopilot_worker
  USING (app_current_system_scope() = 'audio_sweep' AND "purpose" = 'audio'
         AND "created_at" < now() - interval '23 hours 30 minutes');
--> statement-breakpoint
CREATE POLICY "files_audio_sweep_delete" ON "files" FOR DELETE TO autopilot_worker
  USING (app_current_system_scope() = 'audio_sweep' AND "purpose" = 'audio'
         AND "created_at" < now() - interval '23 hours 30 minutes');
--> statement-breakpoint
CREATE POLICY "practice_sessions_audio_sweep_select" ON "practice_sessions" FOR SELECT TO autopilot_worker
  -- Postgres also checks an UPDATE's new row against the SELECT policy, so the policy must admit a
  -- session after the unlink; it admits voice sessions only (those that had or have audio).
  USING (app_current_system_scope() = 'audio_sweep'
         AND ("audio_file_id" IS NOT NULL OR "audio_deleted_at" IS NOT NULL));
--> statement-breakpoint
CREATE POLICY "practice_sessions_audio_sweep_update" ON "practice_sessions" FOR UPDATE TO autopilot_worker
  USING (app_current_system_scope() = 'audio_sweep' AND "audio_file_id" IS NOT NULL)
  WITH CHECK (app_current_system_scope() = 'audio_sweep' AND "audio_file_id" IS NULL
              AND "audio_deleted_at" IS NOT NULL);
--> statement-breakpoint
SELECT app_breakglass_cover();
