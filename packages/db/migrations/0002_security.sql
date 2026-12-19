-- T-101 security layer: RLS, grants, append-only and S3 guards, classification comments.
-- Generated once from docs/security/register/classification.py; edit by new migrations only.

-- users (user)
CREATE TRIGGER "users_set_updated_at" BEFORE UPDATE ON "users" FOR EACH ROW EXECUTE FUNCTION app_set_updated_at();
--> statement-breakpoint
ALTER TABLE "users" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "users" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY "users_self" ON "users" FOR ALL TO autopilot_app, autopilot_worker USING ("id" = app_current_user_id()) WITH CHECK ("id" = app_current_user_id());
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE ON "users" TO autopilot_app;
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE, DELETE ON "users" TO autopilot_worker;
--> statement-breakpoint
GRANT SELECT ("id", "workos_user_id", "email", "email_verified_at", "display_name", "legal_name", "phone", "dek_version", "plus_tag", "status", "deleted_at", "created_at", "updated_at") ON "users" TO autopilot_analytics;
--> statement-breakpoint
CREATE POLICY "users_analytics_read" ON "users" FOR SELECT TO autopilot_analytics USING (true);
--> statement-breakpoint
COMMENT ON TABLE "users" IS 'owner=user item=T-101';
--> statement-breakpoint
COMMENT ON COLUMN "users"."id" IS 'class=S1 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "users"."workos_user_id" IS 'class=S2 flags=N';
--> statement-breakpoint
COMMENT ON COLUMN "users"."email" IS 'class=S2 flags=N';
--> statement-breakpoint
COMMENT ON COLUMN "users"."email_verified_at" IS 'class=S1 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "users"."display_name" IS 'class=S2 flags=N';
--> statement-breakpoint
COMMENT ON COLUMN "users"."legal_name" IS 'class=S2 flags=N';
--> statement-breakpoint
COMMENT ON COLUMN "users"."phone" IS 'class=S2 flags=N';
--> statement-breakpoint
COMMENT ON COLUMN "users"."wrapped_dek" IS 'class=S2 flags=K';
--> statement-breakpoint
COMMENT ON COLUMN "users"."dek_version" IS 'class=S1 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "users"."plus_tag" IS 'class=S1 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "users"."status" IS 'class=S1 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "users"."deleted_at" IS 'class=S1 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "users"."created_at" IS 'class=S1 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "users"."updated_at" IS 'class=S1 flags=';
--> statement-breakpoint

-- user_settings (user)
CREATE TRIGGER "user_settings_set_updated_at" BEFORE UPDATE ON "user_settings" FOR EACH ROW EXECUTE FUNCTION app_set_updated_at();
--> statement-breakpoint
ALTER TABLE "user_settings" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "user_settings" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY "user_settings_user_isolation" ON "user_settings" FOR ALL TO autopilot_app, autopilot_worker USING ("user_id" = app_current_user_id()) WITH CHECK ("user_id" = app_current_user_id());
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE, DELETE ON "user_settings" TO autopilot_app, autopilot_worker;
--> statement-breakpoint
GRANT SELECT ("id", "user_id", "timezone", "locale", "notification_prefs", "quiet_hours", "default_autonomy", "created_at", "updated_at") ON "user_settings" TO autopilot_analytics;
--> statement-breakpoint
CREATE POLICY "user_settings_analytics_read" ON "user_settings" FOR SELECT TO autopilot_analytics USING (true);
--> statement-breakpoint
COMMENT ON TABLE "user_settings" IS 'owner=user item=T-101';
--> statement-breakpoint
COMMENT ON COLUMN "user_settings"."id" IS 'class=S1 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "user_settings"."user_id" IS 'class=S1 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "user_settings"."timezone" IS 'class=S1 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "user_settings"."locale" IS 'class=S1 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "user_settings"."notification_prefs" IS 'class=S1 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "user_settings"."quiet_hours" IS 'class=S1 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "user_settings"."default_autonomy" IS 'class=S1 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "user_settings"."created_at" IS 'class=S1 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "user_settings"."updated_at" IS 'class=S1 flags=';
--> statement-breakpoint

-- extension_pairings (user)
CREATE TRIGGER "extension_pairings_set_updated_at" BEFORE UPDATE ON "extension_pairings" FOR EACH ROW EXECUTE FUNCTION app_set_updated_at();
--> statement-breakpoint
ALTER TABLE "extension_pairings" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "extension_pairings" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY "extension_pairings_user_isolation" ON "extension_pairings" FOR ALL TO autopilot_app, autopilot_worker USING ("user_id" = app_current_user_id()) WITH CHECK ("user_id" = app_current_user_id());
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE, DELETE ON "extension_pairings" TO autopilot_app, autopilot_worker;
--> statement-breakpoint
GRANT SELECT ("id", "user_id", "refresh_family_id", "device_label", "audience", "expires_at", "revoked_at", "created_at", "updated_at") ON "extension_pairings" TO autopilot_analytics;
--> statement-breakpoint
CREATE POLICY "extension_pairings_analytics_read" ON "extension_pairings" FOR SELECT TO autopilot_analytics USING (true);
--> statement-breakpoint
COMMENT ON TABLE "extension_pairings" IS 'owner=user item=T-103';
--> statement-breakpoint
COMMENT ON COLUMN "extension_pairings"."id" IS 'class=S1 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "extension_pairings"."user_id" IS 'class=S1 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "extension_pairings"."token_hash" IS 'class=S2 flags=H';
--> statement-breakpoint
COMMENT ON COLUMN "extension_pairings"."refresh_family_id" IS 'class=S1 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "extension_pairings"."device_label" IS 'class=S2 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "extension_pairings"."audience" IS 'class=S1 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "extension_pairings"."expires_at" IS 'class=S1 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "extension_pairings"."revoked_at" IS 'class=S1 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "extension_pairings"."created_at" IS 'class=S1 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "extension_pairings"."updated_at" IS 'class=S1 flags=';
--> statement-breakpoint

-- consents (user)
CREATE TRIGGER "consents_set_updated_at" BEFORE UPDATE ON "consents" FOR EACH ROW EXECUTE FUNCTION app_set_updated_at();
--> statement-breakpoint
ALTER TABLE "consents" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "consents" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY "consents_user_isolation" ON "consents" FOR ALL TO autopilot_app, autopilot_worker USING ("user_id" = app_current_user_id()) WITH CHECK ("user_id" = app_current_user_id());
--> statement-breakpoint
GRANT SELECT, INSERT ON "consents" TO autopilot_app, autopilot_worker;
--> statement-breakpoint
GRANT SELECT ("id", "user_id", "purpose", "policy_version", "granted", "granted_at", "revoked_at", "source", "created_at", "updated_at") ON "consents" TO autopilot_analytics;
--> statement-breakpoint
CREATE POLICY "consents_analytics_read" ON "consents" FOR SELECT TO autopilot_analytics USING (true);
--> statement-breakpoint
CREATE TRIGGER "consents_append_only" BEFORE UPDATE OR DELETE ON "consents" FOR EACH ROW EXECUTE FUNCTION app_reject_mutation();
--> statement-breakpoint
CREATE TRIGGER "consents_no_truncate" BEFORE TRUNCATE ON "consents" FOR EACH STATEMENT EXECUTE FUNCTION app_reject_mutation();
--> statement-breakpoint
COMMENT ON TABLE "consents" IS 'owner=user item=T-210';
--> statement-breakpoint
COMMENT ON COLUMN "consents"."id" IS 'class=S1 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "consents"."user_id" IS 'class=S1 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "consents"."purpose" IS 'class=S1 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "consents"."policy_version" IS 'class=S1 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "consents"."granted" IS 'class=S1 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "consents"."granted_at" IS 'class=S1 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "consents"."revoked_at" IS 'class=S1 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "consents"."source" IS 'class=S1 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "consents"."ip_hash" IS 'class=S2 flags=H';
--> statement-breakpoint
COMMENT ON COLUMN "consents"."created_at" IS 'class=S1 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "consents"."updated_at" IS 'class=S1 flags=';
--> statement-breakpoint

-- profiles (user)
CREATE TRIGGER "profiles_set_updated_at" BEFORE UPDATE ON "profiles" FOR EACH ROW EXECUTE FUNCTION app_set_updated_at();
--> statement-breakpoint
ALTER TABLE "profiles" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "profiles" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY "profiles_user_isolation" ON "profiles" FOR ALL TO autopilot_app, autopilot_worker USING ("user_id" = app_current_user_id()) WITH CHECK ("user_id" = app_current_user_id());
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE, DELETE ON "profiles" TO autopilot_app, autopilot_worker;
--> statement-breakpoint
GRANT SELECT ("id", "user_id", "name", "is_default", "autonomy", "daily_cap", "weekly_cap", "fit_threshold", "contact_email_override", "archived_at", "created_at", "updated_at") ON "profiles" TO autopilot_analytics;
--> statement-breakpoint
CREATE POLICY "profiles_analytics_read" ON "profiles" FOR SELECT TO autopilot_analytics USING (true);
--> statement-breakpoint
COMMENT ON TABLE "profiles" IS 'owner=user item=T-202';
--> statement-breakpoint
COMMENT ON COLUMN "profiles"."id" IS 'class=S1 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "profiles"."user_id" IS 'class=S1 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "profiles"."name" IS 'class=S1 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "profiles"."is_default" IS 'class=S1 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "profiles"."autonomy" IS 'class=S1 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "profiles"."daily_cap" IS 'class=S1 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "profiles"."weekly_cap" IS 'class=S1 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "profiles"."fit_threshold" IS 'class=S1 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "profiles"."contact_email_override" IS 'class=S2 flags=N';
--> statement-breakpoint
COMMENT ON COLUMN "profiles"."archived_at" IS 'class=S1 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "profiles"."created_at" IS 'class=S1 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "profiles"."updated_at" IS 'class=S1 flags=';
--> statement-breakpoint

-- profile_titles (user)
CREATE TRIGGER "profile_titles_set_updated_at" BEFORE UPDATE ON "profile_titles" FOR EACH ROW EXECUTE FUNCTION app_set_updated_at();
--> statement-breakpoint
ALTER TABLE "profile_titles" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "profile_titles" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY "profile_titles_user_isolation" ON "profile_titles" FOR ALL TO autopilot_app, autopilot_worker USING ("user_id" = app_current_user_id()) WITH CHECK ("user_id" = app_current_user_id());
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE, DELETE ON "profile_titles" TO autopilot_app, autopilot_worker;
--> statement-breakpoint
GRANT SELECT ("id", "user_id", "profile_id", "title_id", "seniority_level_id", "priority", "created_at", "updated_at") ON "profile_titles" TO autopilot_analytics;
--> statement-breakpoint
CREATE POLICY "profile_titles_analytics_read" ON "profile_titles" FOR SELECT TO autopilot_analytics USING (true);
--> statement-breakpoint
COMMENT ON TABLE "profile_titles" IS 'owner=user item=T-202';
--> statement-breakpoint
COMMENT ON COLUMN "profile_titles"."id" IS 'class=S1 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "profile_titles"."user_id" IS 'class=S1 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "profile_titles"."profile_id" IS 'class=S1 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "profile_titles"."title_id" IS 'class=S1 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "profile_titles"."seniority_level_id" IS 'class=S1 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "profile_titles"."priority" IS 'class=S1 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "profile_titles"."created_at" IS 'class=S1 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "profile_titles"."updated_at" IS 'class=S1 flags=';
--> statement-breakpoint

-- profile_preferences (user)
CREATE TRIGGER "profile_preferences_set_updated_at" BEFORE UPDATE ON "profile_preferences" FOR EACH ROW EXECUTE FUNCTION app_set_updated_at();
--> statement-breakpoint
ALTER TABLE "profile_preferences" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "profile_preferences" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY "profile_preferences_user_isolation" ON "profile_preferences" FOR ALL TO autopilot_app, autopilot_worker USING ("user_id" = app_current_user_id()) WITH CHECK ("user_id" = app_current_user_id());
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE, DELETE ON "profile_preferences" TO autopilot_app, autopilot_worker;
--> statement-breakpoint
GRANT SELECT ("id", "user_id", "profile_id", "comp_floor", "comp_target", "comp_currency", "comp_basis", "locations", "home_geo", "work_modes", "relocation_ok", "company_sizes", "industries", "excluded_company_ids", "visa_sponsorship_needed", "start_date", "created_at", "updated_at") ON "profile_preferences" TO autopilot_analytics;
--> statement-breakpoint
CREATE POLICY "profile_preferences_analytics_read" ON "profile_preferences" FOR SELECT TO autopilot_analytics USING (true);
--> statement-breakpoint
COMMENT ON TABLE "profile_preferences" IS 'owner=user item=T-204';
--> statement-breakpoint
COMMENT ON COLUMN "profile_preferences"."id" IS 'class=S1 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "profile_preferences"."user_id" IS 'class=S1 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "profile_preferences"."profile_id" IS 'class=S1 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "profile_preferences"."comp_floor" IS 'class=S2 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "profile_preferences"."comp_target" IS 'class=S2 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "profile_preferences"."comp_currency" IS 'class=S1 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "profile_preferences"."comp_basis" IS 'class=S1 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "profile_preferences"."locations" IS 'class=S2 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "profile_preferences"."home_geo" IS 'class=S2 flags=N';
--> statement-breakpoint
COMMENT ON COLUMN "profile_preferences"."work_modes" IS 'class=S1 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "profile_preferences"."relocation_ok" IS 'class=S2 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "profile_preferences"."company_sizes" IS 'class=S1 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "profile_preferences"."industries" IS 'class=S1 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "profile_preferences"."excluded_company_ids" IS 'class=S1 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "profile_preferences"."visa_sponsorship_needed" IS 'class=S2 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "profile_preferences"."start_date" IS 'class=S1 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "profile_preferences"."created_at" IS 'class=S1 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "profile_preferences"."updated_at" IS 'class=S1 flags=';
--> statement-breakpoint

-- profile_resume_variants (user)
CREATE TRIGGER "profile_resume_variants_set_updated_at" BEFORE UPDATE ON "profile_resume_variants" FOR EACH ROW EXECUTE FUNCTION app_set_updated_at();
--> statement-breakpoint
ALTER TABLE "profile_resume_variants" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "profile_resume_variants" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY "profile_resume_variants_user_isolation" ON "profile_resume_variants" FOR ALL TO autopilot_app, autopilot_worker USING ("user_id" = app_current_user_id()) WITH CHECK ("user_id" = app_current_user_id());
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE, DELETE ON "profile_resume_variants" TO autopilot_app, autopilot_worker;
--> statement-breakpoint
GRANT SELECT ("id", "user_id", "profile_id", "file_id", "label", "is_primary", "created_at", "updated_at") ON "profile_resume_variants" TO autopilot_analytics;
--> statement-breakpoint
CREATE POLICY "profile_resume_variants_analytics_read" ON "profile_resume_variants" FOR SELECT TO autopilot_analytics USING (true);
--> statement-breakpoint
COMMENT ON TABLE "profile_resume_variants" IS 'owner=user item=T-202';
--> statement-breakpoint
COMMENT ON COLUMN "profile_resume_variants"."id" IS 'class=S1 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "profile_resume_variants"."user_id" IS 'class=S1 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "profile_resume_variants"."profile_id" IS 'class=S1 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "profile_resume_variants"."file_id" IS 'class=S2 flags=P';
--> statement-breakpoint
COMMENT ON COLUMN "profile_resume_variants"."label" IS 'class=S1 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "profile_resume_variants"."is_primary" IS 'class=S1 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "profile_resume_variants"."created_at" IS 'class=S1 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "profile_resume_variants"."updated_at" IS 'class=S1 flags=';
--> statement-breakpoint

-- profile_answer_overrides (user)
CREATE TRIGGER "profile_answer_overrides_set_updated_at" BEFORE UPDATE ON "profile_answer_overrides" FOR EACH ROW EXECUTE FUNCTION app_set_updated_at();
--> statement-breakpoint
ALTER TABLE "profile_answer_overrides" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "profile_answer_overrides" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY "profile_answer_overrides_user_isolation" ON "profile_answer_overrides" FOR ALL TO autopilot_app, autopilot_worker USING ("user_id" = app_current_user_id()) WITH CHECK ("user_id" = app_current_user_id());
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE, DELETE ON "profile_answer_overrides" TO autopilot_app, autopilot_worker;
--> statement-breakpoint
GRANT SELECT ("id", "user_id", "profile_id", "intent_id", "value", "confirmed_at", "created_at", "updated_at") ON "profile_answer_overrides" TO autopilot_analytics;
--> statement-breakpoint
CREATE POLICY "profile_answer_overrides_analytics_read" ON "profile_answer_overrides" FOR SELECT TO autopilot_analytics USING (true);
--> statement-breakpoint
CREATE TRIGGER "profile_answer_overrides_s3_not_plaintext" BEFORE INSERT OR UPDATE ON "profile_answer_overrides" FOR EACH ROW EXECUTE FUNCTION app_reject_plaintext_s3();
--> statement-breakpoint
COMMENT ON TABLE "profile_answer_overrides" IS 'owner=user item=T-202';
--> statement-breakpoint
COMMENT ON COLUMN "profile_answer_overrides"."id" IS 'class=S1 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "profile_answer_overrides"."user_id" IS 'class=S1 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "profile_answer_overrides"."profile_id" IS 'class=S1 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "profile_answer_overrides"."intent_id" IS 'class=S0 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "profile_answer_overrides"."value" IS 'class=S2 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "profile_answer_overrides"."enc_value" IS 'class=S3 flags=EN';
--> statement-breakpoint
COMMENT ON COLUMN "profile_answer_overrides"."confirmed_at" IS 'class=S1 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "profile_answer_overrides"."created_at" IS 'class=S1 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "profile_answer_overrides"."updated_at" IS 'class=S1 flags=';
--> statement-breakpoint

-- experience_items (user)
CREATE TRIGGER "experience_items_set_updated_at" BEFORE UPDATE ON "experience_items" FOR EACH ROW EXECUTE FUNCTION app_set_updated_at();
--> statement-breakpoint
ALTER TABLE "experience_items" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "experience_items" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY "experience_items_user_isolation" ON "experience_items" FOR ALL TO autopilot_app, autopilot_worker USING ("user_id" = app_current_user_id()) WITH CHECK ("user_id" = app_current_user_id());
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE, DELETE ON "experience_items" TO autopilot_app, autopilot_worker;
--> statement-breakpoint
GRANT SELECT ("id", "user_id", "employer", "title", "start_date", "end_date", "location", "employment_type", "source_file_id", "created_at", "updated_at") ON "experience_items" TO autopilot_analytics;
--> statement-breakpoint
CREATE POLICY "experience_items_analytics_read" ON "experience_items" FOR SELECT TO autopilot_analytics USING (true);
--> statement-breakpoint
COMMENT ON TABLE "experience_items" IS 'owner=user item=T-203';
--> statement-breakpoint
COMMENT ON COLUMN "experience_items"."id" IS 'class=S1 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "experience_items"."user_id" IS 'class=S1 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "experience_items"."employer" IS 'class=S1 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "experience_items"."title" IS 'class=S1 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "experience_items"."start_date" IS 'class=S1 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "experience_items"."end_date" IS 'class=S1 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "experience_items"."location" IS 'class=S2 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "experience_items"."employment_type" IS 'class=S1 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "experience_items"."source_file_id" IS 'class=S2 flags=P';
--> statement-breakpoint
COMMENT ON COLUMN "experience_items"."created_at" IS 'class=S1 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "experience_items"."updated_at" IS 'class=S1 flags=';
--> statement-breakpoint

-- experience_facts (user)
CREATE TRIGGER "experience_facts_set_updated_at" BEFORE UPDATE ON "experience_facts" FOR EACH ROW EXECUTE FUNCTION app_set_updated_at();
--> statement-breakpoint
ALTER TABLE "experience_facts" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "experience_facts" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY "experience_facts_user_isolation" ON "experience_facts" FOR ALL TO autopilot_app, autopilot_worker USING ("user_id" = app_current_user_id()) WITH CHECK ("user_id" = app_current_user_id());
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE, DELETE ON "experience_facts" TO autopilot_app, autopilot_worker;
--> statement-breakpoint
GRANT SELECT ("id", "user_id", "experience_item_id", "text", "metric_value", "metric_unit", "tools", "source_span", "never_use", "is_public", "user_verified_at", "embedding", "created_at", "updated_at") ON "experience_facts" TO autopilot_analytics;
--> statement-breakpoint
CREATE POLICY "experience_facts_analytics_read" ON "experience_facts" FOR SELECT TO autopilot_analytics USING (true);
--> statement-breakpoint
COMMENT ON TABLE "experience_facts" IS 'owner=user item=T-203';
--> statement-breakpoint
COMMENT ON COLUMN "experience_facts"."id" IS 'class=S1 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "experience_facts"."user_id" IS 'class=S1 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "experience_facts"."experience_item_id" IS 'class=S1 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "experience_facts"."text" IS 'class=S1 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "experience_facts"."metric_value" IS 'class=S1 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "experience_facts"."metric_unit" IS 'class=S1 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "experience_facts"."tools" IS 'class=S1 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "experience_facts"."source_span" IS 'class=S1 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "experience_facts"."never_use" IS 'class=S1 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "experience_facts"."is_public" IS 'class=S1 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "experience_facts"."user_verified_at" IS 'class=S1 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "experience_facts"."embedding" IS 'class=S1 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "experience_facts"."created_at" IS 'class=S1 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "experience_facts"."updated_at" IS 'class=S1 flags=';
--> statement-breakpoint

-- projects (user)
CREATE TRIGGER "projects_set_updated_at" BEFORE UPDATE ON "projects" FOR EACH ROW EXECUTE FUNCTION app_set_updated_at();
--> statement-breakpoint
ALTER TABLE "projects" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "projects" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY "projects_user_isolation" ON "projects" FOR ALL TO autopilot_app, autopilot_worker USING ("user_id" = app_current_user_id()) WITH CHECK ("user_id" = app_current_user_id());
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE, DELETE ON "projects" TO autopilot_app, autopilot_worker;
--> statement-breakpoint
GRANT SELECT ("id", "user_id", "name", "description", "url", "fact_ids", "is_public", "created_at", "updated_at") ON "projects" TO autopilot_analytics;
--> statement-breakpoint
CREATE POLICY "projects_analytics_read" ON "projects" FOR SELECT TO autopilot_analytics USING (true);
--> statement-breakpoint
COMMENT ON TABLE "projects" IS 'owner=user item=T-203';
--> statement-breakpoint
COMMENT ON COLUMN "projects"."id" IS 'class=S1 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "projects"."user_id" IS 'class=S1 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "projects"."name" IS 'class=S1 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "projects"."description" IS 'class=S1 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "projects"."url" IS 'class=S1 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "projects"."fact_ids" IS 'class=S1 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "projects"."is_public" IS 'class=S1 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "projects"."created_at" IS 'class=S1 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "projects"."updated_at" IS 'class=S1 flags=';
--> statement-breakpoint

-- skills (user)
CREATE TRIGGER "skills_set_updated_at" BEFORE UPDATE ON "skills" FOR EACH ROW EXECUTE FUNCTION app_set_updated_at();
--> statement-breakpoint
ALTER TABLE "skills" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "skills" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY "skills_user_isolation" ON "skills" FOR ALL TO autopilot_app, autopilot_worker USING ("user_id" = app_current_user_id()) WITH CHECK ("user_id" = app_current_user_id());
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE, DELETE ON "skills" TO autopilot_app, autopilot_worker;
--> statement-breakpoint
GRANT SELECT ("id", "user_id", "name", "level", "years", "source", "created_at", "updated_at") ON "skills" TO autopilot_analytics;
--> statement-breakpoint
CREATE POLICY "skills_analytics_read" ON "skills" FOR SELECT TO autopilot_analytics USING (true);
--> statement-breakpoint
COMMENT ON TABLE "skills" IS 'owner=user item=T-203';
--> statement-breakpoint
COMMENT ON COLUMN "skills"."id" IS 'class=S1 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "skills"."user_id" IS 'class=S1 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "skills"."name" IS 'class=S1 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "skills"."level" IS 'class=S1 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "skills"."years" IS 'class=S1 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "skills"."source" IS 'class=S1 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "skills"."created_at" IS 'class=S1 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "skills"."updated_at" IS 'class=S1 flags=';
--> statement-breakpoint

-- voice_profile (user)
CREATE TRIGGER "voice_profile_set_updated_at" BEFORE UPDATE ON "voice_profile" FOR EACH ROW EXECUTE FUNCTION app_set_updated_at();
--> statement-breakpoint
ALTER TABLE "voice_profile" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "voice_profile" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY "voice_profile_user_isolation" ON "voice_profile" FOR ALL TO autopilot_app, autopilot_worker USING ("user_id" = app_current_user_id()) WITH CHECK ("user_id" = app_current_user_id());
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE, DELETE ON "voice_profile" TO autopilot_app, autopilot_worker;
--> statement-breakpoint
GRANT SELECT ("id", "user_id", "sample_file_ids", "style_features", "banned_phrases", "created_at", "updated_at") ON "voice_profile" TO autopilot_analytics;
--> statement-breakpoint
CREATE POLICY "voice_profile_analytics_read" ON "voice_profile" FOR SELECT TO autopilot_analytics USING (true);
--> statement-breakpoint
COMMENT ON TABLE "voice_profile" IS 'owner=user item=T-209';
--> statement-breakpoint
COMMENT ON COLUMN "voice_profile"."id" IS 'class=S1 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "voice_profile"."user_id" IS 'class=S1 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "voice_profile"."sample_file_ids" IS 'class=S1 flags=P';
--> statement-breakpoint
COMMENT ON COLUMN "voice_profile"."style_features" IS 'class=S1 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "voice_profile"."banned_phrases" IS 'class=S1 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "voice_profile"."created_at" IS 'class=S1 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "voice_profile"."updated_at" IS 'class=S1 flags=';
--> statement-breakpoint

-- question_intents (global)
CREATE TRIGGER "question_intents_set_updated_at" BEFORE UPDATE ON "question_intents" FOR EACH ROW EXECUTE FUNCTION app_set_updated_at();
--> statement-breakpoint
GRANT SELECT ON "question_intents" TO autopilot_app;
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE, DELETE ON "question_intents" TO autopilot_worker;
--> statement-breakpoint
GRANT SELECT ("id", "key", "version", "label", "risk_class", "sensitivity", "answer_type", "inheritance_rule", "exemplars", "created_at", "updated_at") ON "question_intents" TO autopilot_analytics;
--> statement-breakpoint
COMMENT ON TABLE "question_intents" IS 'owner=global item=T-205';
--> statement-breakpoint
COMMENT ON COLUMN "question_intents"."id" IS 'class=S0 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "question_intents"."key" IS 'class=S0 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "question_intents"."version" IS 'class=S0 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "question_intents"."label" IS 'class=S0 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "question_intents"."risk_class" IS 'class=S0 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "question_intents"."sensitivity" IS 'class=S0 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "question_intents"."answer_type" IS 'class=S0 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "question_intents"."inheritance_rule" IS 'class=S0 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "question_intents"."exemplars" IS 'class=S0 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "question_intents"."created_at" IS 'class=S0 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "question_intents"."updated_at" IS 'class=S0 flags=';
--> statement-breakpoint

-- intent_lexicon (global)
CREATE TRIGGER "intent_lexicon_set_updated_at" BEFORE UPDATE ON "intent_lexicon" FOR EACH ROW EXECUTE FUNCTION app_set_updated_at();
--> statement-breakpoint
GRANT SELECT ON "intent_lexicon" TO autopilot_app;
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE, DELETE ON "intent_lexicon" TO autopilot_worker;
--> statement-breakpoint
GRANT SELECT ("id", "intent_id", "pattern", "kind", "weight", "version", "created_at", "updated_at") ON "intent_lexicon" TO autopilot_analytics;
--> statement-breakpoint
COMMENT ON TABLE "intent_lexicon" IS 'owner=global item=T-205';
--> statement-breakpoint
COMMENT ON COLUMN "intent_lexicon"."id" IS 'class=S0 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "intent_lexicon"."intent_id" IS 'class=S0 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "intent_lexicon"."pattern" IS 'class=S0 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "intent_lexicon"."kind" IS 'class=S0 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "intent_lexicon"."weight" IS 'class=S0 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "intent_lexicon"."version" IS 'class=S0 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "intent_lexicon"."created_at" IS 'class=S0 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "intent_lexicon"."updated_at" IS 'class=S0 flags=';
--> statement-breakpoint

-- answers (user)
CREATE TRIGGER "answers_set_updated_at" BEFORE UPDATE ON "answers" FOR EACH ROW EXECUTE FUNCTION app_set_updated_at();
--> statement-breakpoint
ALTER TABLE "answers" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "answers" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY "answers_user_isolation" ON "answers" FOR ALL TO autopilot_app, autopilot_worker USING ("user_id" = app_current_user_id()) WITH CHECK ("user_id" = app_current_user_id());
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE, DELETE ON "answers" TO autopilot_app, autopilot_worker;
--> statement-breakpoint
GRANT SELECT ("id", "user_id", "intent_id", "value", "source", "fact_ids", "confirmed_at", "created_at", "updated_at") ON "answers" TO autopilot_analytics;
--> statement-breakpoint
CREATE POLICY "answers_analytics_read" ON "answers" FOR SELECT TO autopilot_analytics USING (true);
--> statement-breakpoint
CREATE TRIGGER "answers_s3_not_plaintext" BEFORE INSERT OR UPDATE ON "answers" FOR EACH ROW EXECUTE FUNCTION app_reject_plaintext_s3();
--> statement-breakpoint
COMMENT ON TABLE "answers" IS 'owner=user item=T-206';
--> statement-breakpoint
COMMENT ON COLUMN "answers"."id" IS 'class=S1 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "answers"."user_id" IS 'class=S1 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "answers"."intent_id" IS 'class=S0 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "answers"."value" IS 'class=S2 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "answers"."enc_value" IS 'class=S3 flags=EN';
--> statement-breakpoint
COMMENT ON COLUMN "answers"."source" IS 'class=S1 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "answers"."fact_ids" IS 'class=S1 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "answers"."confirmed_at" IS 'class=S1 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "answers"."created_at" IS 'class=S1 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "answers"."updated_at" IS 'class=S1 flags=';
--> statement-breakpoint

-- question_observations (user)
CREATE TRIGGER "question_observations_set_updated_at" BEFORE UPDATE ON "question_observations" FOR EACH ROW EXECUTE FUNCTION app_set_updated_at();
--> statement-breakpoint
ALTER TABLE "question_observations" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "question_observations" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY "question_observations_user_isolation" ON "question_observations" FOR ALL TO autopilot_app, autopilot_worker USING ("user_id" = app_current_user_id()) WITH CHECK ("user_id" = app_current_user_id());
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE, DELETE ON "question_observations" TO autopilot_app, autopilot_worker;
--> statement-breakpoint
GRANT SELECT ("id", "user_id", "application_id", "ats", "raw_text", "normalized_text", "intent_id", "confidence", "method", "created_at", "updated_at") ON "question_observations" TO autopilot_analytics;
--> statement-breakpoint
CREATE POLICY "question_observations_analytics_read" ON "question_observations" FOR SELECT TO autopilot_analytics USING (true);
--> statement-breakpoint
COMMENT ON TABLE "question_observations" IS 'owner=user item=T-205';
--> statement-breakpoint
COMMENT ON COLUMN "question_observations"."id" IS 'class=S1 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "question_observations"."user_id" IS 'class=S1 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "question_observations"."application_id" IS 'class=S1 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "question_observations"."ats" IS 'class=S0 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "question_observations"."raw_text" IS 'class=S1 flags=U';
--> statement-breakpoint
COMMENT ON COLUMN "question_observations"."normalized_text" IS 'class=S1 flags=U';
--> statement-breakpoint
COMMENT ON COLUMN "question_observations"."intent_id" IS 'class=S0 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "question_observations"."confidence" IS 'class=S1 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "question_observations"."method" IS 'class=S1 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "question_observations"."created_at" IS 'class=S1 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "question_observations"."updated_at" IS 'class=S1 flags=';
--> statement-breakpoint

-- title_catalog (global)
CREATE TRIGGER "title_catalog_set_updated_at" BEFORE UPDATE ON "title_catalog" FOR EACH ROW EXECUTE FUNCTION app_set_updated_at();
--> statement-breakpoint
GRANT SELECT ON "title_catalog" TO autopilot_app;
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE, DELETE ON "title_catalog" TO autopilot_worker;
--> statement-breakpoint
GRANT SELECT ("id", "title", "normalized", "onet_code", "family_id", "synonyms", "source", "attribution", "created_at", "updated_at") ON "title_catalog" TO autopilot_analytics;
--> statement-breakpoint
COMMENT ON TABLE "title_catalog" IS 'owner=global item=T-201';
--> statement-breakpoint
COMMENT ON COLUMN "title_catalog"."id" IS 'class=S0 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "title_catalog"."title" IS 'class=S0 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "title_catalog"."normalized" IS 'class=S0 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "title_catalog"."onet_code" IS 'class=S0 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "title_catalog"."family_id" IS 'class=S0 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "title_catalog"."synonyms" IS 'class=S0 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "title_catalog"."source" IS 'class=S0 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "title_catalog"."attribution" IS 'class=S0 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "title_catalog"."created_at" IS 'class=S0 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "title_catalog"."updated_at" IS 'class=S0 flags=';
--> statement-breakpoint

-- title_families (global)
CREATE TRIGGER "title_families_set_updated_at" BEFORE UPDATE ON "title_families" FOR EACH ROW EXECUTE FUNCTION app_set_updated_at();
--> statement-breakpoint
GRANT SELECT ON "title_families" TO autopilot_app;
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE, DELETE ON "title_families" TO autopilot_worker;
--> statement-breakpoint
GRANT SELECT ("id", "name", "track", "created_at", "updated_at") ON "title_families" TO autopilot_analytics;
--> statement-breakpoint
COMMENT ON TABLE "title_families" IS 'owner=global item=T-201';
--> statement-breakpoint
COMMENT ON COLUMN "title_families"."id" IS 'class=S0 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "title_families"."name" IS 'class=S0 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "title_families"."track" IS 'class=S0 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "title_families"."created_at" IS 'class=S0 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "title_families"."updated_at" IS 'class=S0 flags=';
--> statement-breakpoint

-- title_family_question_packs (global)
CREATE TRIGGER "title_family_question_packs_set_updated_at" BEFORE UPDATE ON "title_family_question_packs" FOR EACH ROW EXECUTE FUNCTION app_set_updated_at();
--> statement-breakpoint
GRANT SELECT ON "title_family_question_packs" TO autopilot_app;
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE, DELETE ON "title_family_question_packs" TO autopilot_worker;
--> statement-breakpoint
GRANT SELECT ("id", "family_id", "intent_id", "prompt_text", "help_text", "answer_type", "position", "version", "created_at", "updated_at") ON "title_family_question_packs" TO autopilot_analytics;
--> statement-breakpoint
COMMENT ON TABLE "title_family_question_packs" IS 'owner=global item=T-207';
--> statement-breakpoint
COMMENT ON COLUMN "title_family_question_packs"."id" IS 'class=S0 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "title_family_question_packs"."family_id" IS 'class=S0 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "title_family_question_packs"."intent_id" IS 'class=S0 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "title_family_question_packs"."prompt_text" IS 'class=S0 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "title_family_question_packs"."help_text" IS 'class=S0 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "title_family_question_packs"."answer_type" IS 'class=S0 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "title_family_question_packs"."position" IS 'class=S0 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "title_family_question_packs"."version" IS 'class=S0 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "title_family_question_packs"."created_at" IS 'class=S0 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "title_family_question_packs"."updated_at" IS 'class=S0 flags=';
--> statement-breakpoint

-- seniority_levels (global)
CREATE TRIGGER "seniority_levels_set_updated_at" BEFORE UPDATE ON "seniority_levels" FOR EACH ROW EXECUTE FUNCTION app_set_updated_at();
--> statement-breakpoint
GRANT SELECT ON "seniority_levels" TO autopilot_app;
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE, DELETE ON "seniority_levels" TO autopilot_worker;
--> statement-breakpoint
GRANT SELECT ("id", "key", "label", "rank", "track", "created_at", "updated_at") ON "seniority_levels" TO autopilot_analytics;
--> statement-breakpoint
COMMENT ON TABLE "seniority_levels" IS 'owner=global item=T-201';
--> statement-breakpoint
COMMENT ON COLUMN "seniority_levels"."id" IS 'class=S0 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "seniority_levels"."key" IS 'class=S0 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "seniority_levels"."label" IS 'class=S0 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "seniority_levels"."rank" IS 'class=S0 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "seniority_levels"."track" IS 'class=S0 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "seniority_levels"."created_at" IS 'class=S0 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "seniority_levels"."updated_at" IS 'class=S0 flags=';
--> statement-breakpoint

-- companies (global)
CREATE TRIGGER "companies_set_updated_at" BEFORE UPDATE ON "companies" FOR EACH ROW EXECUTE FUNCTION app_set_updated_at();
--> statement-breakpoint
GRANT SELECT ON "companies" TO autopilot_app;
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE, DELETE ON "companies" TO autopilot_worker;
--> statement-breakpoint
GRANT SELECT ("id", "name", "normalized_name", "domain", "size_band", "industry", "added_by_user_id", "created_at", "updated_at") ON "companies" TO autopilot_analytics;
--> statement-breakpoint
COMMENT ON TABLE "companies" IS 'owner=global item=T-304';
--> statement-breakpoint
COMMENT ON COLUMN "companies"."id" IS 'class=S0 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "companies"."name" IS 'class=S0 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "companies"."normalized_name" IS 'class=S0 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "companies"."domain" IS 'class=S0 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "companies"."size_band" IS 'class=S0 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "companies"."industry" IS 'class=S0 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "companies"."added_by_user_id" IS 'class=S1 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "companies"."created_at" IS 'class=S0 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "companies"."updated_at" IS 'class=S0 flags=';
--> statement-breakpoint

-- company_boards (global)
CREATE TRIGGER "company_boards_set_updated_at" BEFORE UPDATE ON "company_boards" FOR EACH ROW EXECUTE FUNCTION app_set_updated_at();
--> statement-breakpoint
GRANT SELECT ON "company_boards" TO autopilot_app;
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE, DELETE ON "company_boards" TO autopilot_worker;
--> statement-breakpoint
GRANT SELECT ("id", "company_id", "ats", "slug", "url", "health", "last_checked_at", "etag", "failure_count", "retired_at", "discovered_via", "created_at", "updated_at") ON "company_boards" TO autopilot_analytics;
--> statement-breakpoint
COMMENT ON TABLE "company_boards" IS 'owner=global item=T-304';
--> statement-breakpoint
COMMENT ON COLUMN "company_boards"."id" IS 'class=S0 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "company_boards"."company_id" IS 'class=S0 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "company_boards"."ats" IS 'class=S0 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "company_boards"."slug" IS 'class=S0 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "company_boards"."url" IS 'class=S0 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "company_boards"."health" IS 'class=S0 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "company_boards"."last_checked_at" IS 'class=S0 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "company_boards"."etag" IS 'class=S0 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "company_boards"."failure_count" IS 'class=S0 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "company_boards"."retired_at" IS 'class=S0 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "company_boards"."discovered_via" IS 'class=S0 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "company_boards"."created_at" IS 'class=S0 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "company_boards"."updated_at" IS 'class=S0 flags=';
--> statement-breakpoint

-- job_sources (global)
CREATE TRIGGER "job_sources_set_updated_at" BEFORE UPDATE ON "job_sources" FOR EACH ROW EXECUTE FUNCTION app_set_updated_at();
--> statement-breakpoint
GRANT SELECT ON "job_sources" TO autopilot_app;
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE, DELETE ON "job_sources" TO autopilot_worker;
--> statement-breakpoint
GRANT SELECT ("id", "key", "name", "terms_flags", "licence_note", "enabled", "created_at", "updated_at") ON "job_sources" TO autopilot_analytics;
--> statement-breakpoint
COMMENT ON TABLE "job_sources" IS 'owner=global item=T-301';
--> statement-breakpoint
COMMENT ON COLUMN "job_sources"."id" IS 'class=S0 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "job_sources"."key" IS 'class=S0 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "job_sources"."name" IS 'class=S0 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "job_sources"."terms_flags" IS 'class=S0 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "job_sources"."licence_note" IS 'class=S0 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "job_sources"."enabled" IS 'class=S0 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "job_sources"."created_at" IS 'class=S0 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "job_sources"."updated_at" IS 'class=S0 flags=';
--> statement-breakpoint

-- jobs (global)
CREATE TRIGGER "jobs_set_updated_at" BEFORE UPDATE ON "jobs" FOR EACH ROW EXECUTE FUNCTION app_set_updated_at();
--> statement-breakpoint
GRANT SELECT ON "jobs" TO autopilot_app;
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE, DELETE ON "jobs" TO autopilot_worker;
--> statement-breakpoint
GRANT SELECT ("id", "source_id", "company_id", "board_id", "external_id", "canonical_url", "title", "title_id", "seniority", "location", "remote_type", "comp_min", "comp_max", "comp_currency", "description_text", "posted_at", "first_seen_at", "last_seen_at", "closed_at", "content_hash", "version", "terms_flags", "ghost_score", "dedupe_fingerprint", "form_schema_id", "created_at", "updated_at") ON "jobs" TO autopilot_analytics;
--> statement-breakpoint
COMMENT ON TABLE "jobs" IS 'owner=global item=T-306';
--> statement-breakpoint
COMMENT ON COLUMN "jobs"."id" IS 'class=S0 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "jobs"."source_id" IS 'class=S0 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "jobs"."company_id" IS 'class=S0 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "jobs"."board_id" IS 'class=S0 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "jobs"."external_id" IS 'class=S0 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "jobs"."canonical_url" IS 'class=S0 flags=U';
--> statement-breakpoint
COMMENT ON COLUMN "jobs"."title" IS 'class=S0 flags=U';
--> statement-breakpoint
COMMENT ON COLUMN "jobs"."title_id" IS 'class=S0 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "jobs"."seniority" IS 'class=S0 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "jobs"."location" IS 'class=S0 flags=U';
--> statement-breakpoint
COMMENT ON COLUMN "jobs"."remote_type" IS 'class=S0 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "jobs"."comp_min" IS 'class=S0 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "jobs"."comp_max" IS 'class=S0 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "jobs"."comp_currency" IS 'class=S0 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "jobs"."description_text" IS 'class=S0 flags=U';
--> statement-breakpoint
COMMENT ON COLUMN "jobs"."posted_at" IS 'class=S0 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "jobs"."first_seen_at" IS 'class=S0 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "jobs"."last_seen_at" IS 'class=S0 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "jobs"."closed_at" IS 'class=S0 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "jobs"."content_hash" IS 'class=S0 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "jobs"."version" IS 'class=S0 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "jobs"."terms_flags" IS 'class=S0 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "jobs"."ghost_score" IS 'class=S0 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "jobs"."dedupe_fingerprint" IS 'class=S0 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "jobs"."form_schema_id" IS 'class=S0 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "jobs"."created_at" IS 'class=S0 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "jobs"."updated_at" IS 'class=S0 flags=';
--> statement-breakpoint

-- job_raw (global)
CREATE TRIGGER "job_raw_set_updated_at" BEFORE UPDATE ON "job_raw" FOR EACH ROW EXECUTE FUNCTION app_set_updated_at();
--> statement-breakpoint
GRANT SELECT ON "job_raw" TO autopilot_app;
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE, DELETE ON "job_raw" TO autopilot_worker;
--> statement-breakpoint
GRANT SELECT ("id", "job_id", "payload_sha256", "object_key", "fetched_at", "http_status", "etag", "created_at", "updated_at") ON "job_raw" TO autopilot_analytics;
--> statement-breakpoint
COMMENT ON TABLE "job_raw" IS 'owner=global item=T-301';
--> statement-breakpoint
COMMENT ON COLUMN "job_raw"."id" IS 'class=S0 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "job_raw"."job_id" IS 'class=S0 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "job_raw"."payload_sha256" IS 'class=S0 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "job_raw"."object_key" IS 'class=S0 flags=PU';
--> statement-breakpoint
COMMENT ON COLUMN "job_raw"."fetched_at" IS 'class=S0 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "job_raw"."http_status" IS 'class=S0 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "job_raw"."etag" IS 'class=S0 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "job_raw"."created_at" IS 'class=S0 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "job_raw"."updated_at" IS 'class=S0 flags=';
--> statement-breakpoint

-- job_requirements (global)
CREATE TRIGGER "job_requirements_set_updated_at" BEFORE UPDATE ON "job_requirements" FOR EACH ROW EXECUTE FUNCTION app_set_updated_at();
--> statement-breakpoint
GRANT SELECT ON "job_requirements" TO autopilot_app;
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE, DELETE ON "job_requirements" TO autopilot_worker;
--> statement-breakpoint
GRANT SELECT ("id", "job_id", "kind", "text", "importance", "route", "prompt_version", "created_at", "updated_at") ON "job_requirements" TO autopilot_analytics;
--> statement-breakpoint
COMMENT ON TABLE "job_requirements" IS 'owner=global item=T-306';
--> statement-breakpoint
COMMENT ON COLUMN "job_requirements"."id" IS 'class=S0 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "job_requirements"."job_id" IS 'class=S0 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "job_requirements"."kind" IS 'class=S0 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "job_requirements"."text" IS 'class=S0 flags=U';
--> statement-breakpoint
COMMENT ON COLUMN "job_requirements"."importance" IS 'class=S0 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "job_requirements"."route" IS 'class=S0 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "job_requirements"."prompt_version" IS 'class=S0 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "job_requirements"."created_at" IS 'class=S0 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "job_requirements"."updated_at" IS 'class=S0 flags=';
--> statement-breakpoint

-- job_knockouts (global)
CREATE TRIGGER "job_knockouts_set_updated_at" BEFORE UPDATE ON "job_knockouts" FOR EACH ROW EXECUTE FUNCTION app_set_updated_at();
--> statement-breakpoint
GRANT SELECT ON "job_knockouts" TO autopilot_app;
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE, DELETE ON "job_knockouts" TO autopilot_worker;
--> statement-breakpoint
GRANT SELECT ("id", "job_id", "kind", "text", "confidence", "created_at", "updated_at") ON "job_knockouts" TO autopilot_analytics;
--> statement-breakpoint
COMMENT ON TABLE "job_knockouts" IS 'owner=global item=T-306';
--> statement-breakpoint
COMMENT ON COLUMN "job_knockouts"."id" IS 'class=S0 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "job_knockouts"."job_id" IS 'class=S0 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "job_knockouts"."kind" IS 'class=S0 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "job_knockouts"."text" IS 'class=S0 flags=U';
--> statement-breakpoint
COMMENT ON COLUMN "job_knockouts"."confidence" IS 'class=S0 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "job_knockouts"."created_at" IS 'class=S0 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "job_knockouts"."updated_at" IS 'class=S0 flags=';
--> statement-breakpoint

-- job_embeddings (global)
CREATE TRIGGER "job_embeddings_set_updated_at" BEFORE UPDATE ON "job_embeddings" FOR EACH ROW EXECUTE FUNCTION app_set_updated_at();
--> statement-breakpoint
GRANT SELECT ON "job_embeddings" TO autopilot_app;
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE, DELETE ON "job_embeddings" TO autopilot_worker;
--> statement-breakpoint
GRANT SELECT ("id", "job_id", "model", "vector", "content_hash", "created_at", "updated_at") ON "job_embeddings" TO autopilot_analytics;
--> statement-breakpoint
COMMENT ON TABLE "job_embeddings" IS 'owner=global item=T-308';
--> statement-breakpoint
COMMENT ON COLUMN "job_embeddings"."id" IS 'class=S0 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "job_embeddings"."job_id" IS 'class=S0 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "job_embeddings"."model" IS 'class=S0 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "job_embeddings"."vector" IS 'class=S0 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "job_embeddings"."content_hash" IS 'class=S0 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "job_embeddings"."created_at" IS 'class=S0 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "job_embeddings"."updated_at" IS 'class=S0 flags=';
--> statement-breakpoint

-- saved_links (user)
CREATE TRIGGER "saved_links_set_updated_at" BEFORE UPDATE ON "saved_links" FOR EACH ROW EXECUTE FUNCTION app_set_updated_at();
--> statement-breakpoint
ALTER TABLE "saved_links" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "saved_links" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY "saved_links_user_isolation" ON "saved_links" FOR ALL TO autopilot_app, autopilot_worker USING ("user_id" = app_current_user_id()) WITH CHECK ("user_id" = app_current_user_id());
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE, DELETE ON "saved_links" TO autopilot_app, autopilot_worker;
--> statement-breakpoint
GRANT SELECT ("id", "user_id", "url", "title", "resolved_job_id", "resolution_status", "created_at", "updated_at") ON "saved_links" TO autopilot_analytics;
--> statement-breakpoint
CREATE POLICY "saved_links_analytics_read" ON "saved_links" FOR SELECT TO autopilot_analytics USING (true);
--> statement-breakpoint
COMMENT ON TABLE "saved_links" IS 'owner=user item=T-408';
--> statement-breakpoint
COMMENT ON COLUMN "saved_links"."id" IS 'class=S1 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "saved_links"."user_id" IS 'class=S1 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "saved_links"."url" IS 'class=S1 flags=U';
--> statement-breakpoint
COMMENT ON COLUMN "saved_links"."title" IS 'class=S1 flags=U';
--> statement-breakpoint
COMMENT ON COLUMN "saved_links"."resolved_job_id" IS 'class=S0 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "saved_links"."resolution_status" IS 'class=S1 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "saved_links"."created_at" IS 'class=S1 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "saved_links"."updated_at" IS 'class=S1 flags=';
--> statement-breakpoint

-- matches (user)
CREATE TRIGGER "matches_set_updated_at" BEFORE UPDATE ON "matches" FOR EACH ROW EXECUTE FUNCTION app_set_updated_at();
--> statement-breakpoint
ALTER TABLE "matches" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "matches" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY "matches_user_isolation" ON "matches" FOR ALL TO autopilot_app, autopilot_worker USING ("user_id" = app_current_user_id()) WITH CHECK ("user_id" = app_current_user_id());
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE, DELETE ON "matches" TO autopilot_app, autopilot_worker;
--> statement-breakpoint
GRANT SELECT ("id", "user_id", "profile_id", "job_id", "score", "components", "explanation", "lane", "lane_reasons", "policy_version", "weights_version", "status", "skip_reason", "created_at", "updated_at") ON "matches" TO autopilot_analytics;
--> statement-breakpoint
CREATE POLICY "matches_analytics_read" ON "matches" FOR SELECT TO autopilot_analytics USING (true);
--> statement-breakpoint
COMMENT ON TABLE "matches" IS 'owner=user item=T-309';
--> statement-breakpoint
COMMENT ON COLUMN "matches"."id" IS 'class=S1 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "matches"."user_id" IS 'class=S1 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "matches"."profile_id" IS 'class=S1 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "matches"."job_id" IS 'class=S0 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "matches"."score" IS 'class=S1 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "matches"."components" IS 'class=S1 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "matches"."explanation" IS 'class=S1 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "matches"."lane" IS 'class=S1 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "matches"."lane_reasons" IS 'class=S1 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "matches"."policy_version" IS 'class=S1 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "matches"."weights_version" IS 'class=S1 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "matches"."status" IS 'class=S1 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "matches"."skip_reason" IS 'class=S1 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "matches"."created_at" IS 'class=S1 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "matches"."updated_at" IS 'class=S1 flags=';
--> statement-breakpoint

-- applications (user)
CREATE TRIGGER "applications_set_updated_at" BEFORE UPDATE ON "applications" FOR EACH ROW EXECUTE FUNCTION app_set_updated_at();
--> statement-breakpoint
ALTER TABLE "applications" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "applications" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY "applications_user_isolation" ON "applications" FOR ALL TO autopilot_app, autopilot_worker USING ("user_id" = app_current_user_id()) WITH CHECK ("user_id" = app_current_user_id());
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE, DELETE ON "applications" TO autopilot_app, autopilot_worker;
--> statement-breakpoint
GRANT SELECT ("id", "user_id", "profile_id", "job_id", "match_id", "state", "state_changed_at", "lane", "ats", "external_application_id", "submitted_at", "idempotency_key", "created_at", "updated_at") ON "applications" TO autopilot_analytics;
--> statement-breakpoint
CREATE POLICY "applications_analytics_read" ON "applications" FOR SELECT TO autopilot_analytics USING (true);
--> statement-breakpoint
COMMENT ON TABLE "applications" IS 'owner=user item=T-107';
--> statement-breakpoint
COMMENT ON COLUMN "applications"."id" IS 'class=S1 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "applications"."user_id" IS 'class=S1 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "applications"."profile_id" IS 'class=S1 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "applications"."job_id" IS 'class=S0 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "applications"."match_id" IS 'class=S1 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "applications"."state" IS 'class=S1 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "applications"."state_changed_at" IS 'class=S1 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "applications"."lane" IS 'class=S1 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "applications"."ats" IS 'class=S0 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "applications"."external_application_id" IS 'class=S1 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "applications"."submitted_at" IS 'class=S1 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "applications"."idempotency_key" IS 'class=S1 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "applications"."created_at" IS 'class=S1 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "applications"."updated_at" IS 'class=S1 flags=';
--> statement-breakpoint

-- application_events (user)
CREATE TRIGGER "application_events_set_updated_at" BEFORE UPDATE ON "application_events" FOR EACH ROW EXECUTE FUNCTION app_set_updated_at();
--> statement-breakpoint
ALTER TABLE "application_events" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "application_events" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY "application_events_user_isolation" ON "application_events" FOR ALL TO autopilot_app, autopilot_worker USING ("user_id" = app_current_user_id()) WITH CHECK ("user_id" = app_current_user_id());
--> statement-breakpoint
GRANT SELECT, INSERT ON "application_events" TO autopilot_app, autopilot_worker;
--> statement-breakpoint
GRANT SELECT ("id", "user_id", "application_id", "from_state", "to_state", "event", "actor", "reason", "trace_id", "created_at", "updated_at") ON "application_events" TO autopilot_analytics;
--> statement-breakpoint
CREATE POLICY "application_events_analytics_read" ON "application_events" FOR SELECT TO autopilot_analytics USING (true);
--> statement-breakpoint
CREATE TRIGGER "application_events_append_only" BEFORE UPDATE OR DELETE ON "application_events" FOR EACH ROW EXECUTE FUNCTION app_reject_mutation();
--> statement-breakpoint
CREATE TRIGGER "application_events_no_truncate" BEFORE TRUNCATE ON "application_events" FOR EACH STATEMENT EXECUTE FUNCTION app_reject_mutation();
--> statement-breakpoint
COMMENT ON TABLE "application_events" IS 'owner=user item=T-107';
--> statement-breakpoint
COMMENT ON COLUMN "application_events"."id" IS 'class=S1 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "application_events"."user_id" IS 'class=S1 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "application_events"."application_id" IS 'class=S1 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "application_events"."from_state" IS 'class=S1 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "application_events"."to_state" IS 'class=S1 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "application_events"."event" IS 'class=S1 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "application_events"."actor" IS 'class=S1 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "application_events"."reason" IS 'class=S1 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "application_events"."trace_id" IS 'class=S1 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "application_events"."created_at" IS 'class=S1 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "application_events"."updated_at" IS 'class=S1 flags=';
--> statement-breakpoint

-- artifacts (user)
CREATE TRIGGER "artifacts_set_updated_at" BEFORE UPDATE ON "artifacts" FOR EACH ROW EXECUTE FUNCTION app_set_updated_at();
--> statement-breakpoint
ALTER TABLE "artifacts" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "artifacts" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY "artifacts_user_isolation" ON "artifacts" FOR ALL TO autopilot_app, autopilot_worker USING ("user_id" = app_current_user_id()) WITH CHECK ("user_id" = app_current_user_id());
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE, DELETE ON "artifacts" TO autopilot_app, autopilot_worker;
--> statement-breakpoint
GRANT SELECT ("id", "user_id", "application_id", "kind", "file_id", "content_sha256", "fact_ids", "prompt_version", "validator_report", "created_at", "updated_at") ON "artifacts" TO autopilot_analytics;
--> statement-breakpoint
CREATE POLICY "artifacts_analytics_read" ON "artifacts" FOR SELECT TO autopilot_analytics USING (true);
--> statement-breakpoint
COMMENT ON TABLE "artifacts" IS 'owner=user item=T-411';
--> statement-breakpoint
COMMENT ON COLUMN "artifacts"."id" IS 'class=S1 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "artifacts"."user_id" IS 'class=S1 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "artifacts"."application_id" IS 'class=S1 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "artifacts"."kind" IS 'class=S1 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "artifacts"."file_id" IS 'class=S2 flags=P';
--> statement-breakpoint
COMMENT ON COLUMN "artifacts"."content_sha256" IS 'class=S1 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "artifacts"."fact_ids" IS 'class=S1 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "artifacts"."prompt_version" IS 'class=S1 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "artifacts"."validator_report" IS 'class=S1 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "artifacts"."created_at" IS 'class=S1 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "artifacts"."updated_at" IS 'class=S1 flags=';
--> statement-breakpoint

-- application_snapshots (user)
CREATE TRIGGER "application_snapshots_set_updated_at" BEFORE UPDATE ON "application_snapshots" FOR EACH ROW EXECUTE FUNCTION app_set_updated_at();
--> statement-breakpoint
ALTER TABLE "application_snapshots" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "application_snapshots" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY "application_snapshots_user_isolation" ON "application_snapshots" FOR ALL TO autopilot_app, autopilot_worker USING ("user_id" = app_current_user_id()) WITH CHECK ("user_id" = app_current_user_id());
--> statement-breakpoint
GRANT SELECT, INSERT ON "application_snapshots" TO autopilot_app, autopilot_worker;
--> statement-breakpoint
GRANT SELECT ("id", "user_id", "application_id", "resume_artifact_id", "cover_artifact_id", "form_schema_id", "answers_digest", "submitted_at", "created_at", "updated_at") ON "application_snapshots" TO autopilot_analytics;
--> statement-breakpoint
CREATE POLICY "application_snapshots_analytics_read" ON "application_snapshots" FOR SELECT TO autopilot_analytics USING (true);
--> statement-breakpoint
CREATE TRIGGER "application_snapshots_append_only" BEFORE UPDATE OR DELETE ON "application_snapshots" FOR EACH ROW EXECUTE FUNCTION app_reject_mutation();
--> statement-breakpoint
CREATE TRIGGER "application_snapshots_no_truncate" BEFORE TRUNCATE ON "application_snapshots" FOR EACH STATEMENT EXECUTE FUNCTION app_reject_mutation();
--> statement-breakpoint
COMMENT ON TABLE "application_snapshots" IS 'owner=user item=T-411';
--> statement-breakpoint
COMMENT ON COLUMN "application_snapshots"."id" IS 'class=S1 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "application_snapshots"."user_id" IS 'class=S1 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "application_snapshots"."application_id" IS 'class=S1 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "application_snapshots"."resume_artifact_id" IS 'class=S1 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "application_snapshots"."cover_artifact_id" IS 'class=S1 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "application_snapshots"."form_schema_id" IS 'class=S0 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "application_snapshots"."enc_answers" IS 'class=S3 flags=EN';
--> statement-breakpoint
COMMENT ON COLUMN "application_snapshots"."answers_digest" IS 'class=S1 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "application_snapshots"."submitted_at" IS 'class=S1 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "application_snapshots"."created_at" IS 'class=S1 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "application_snapshots"."updated_at" IS 'class=S1 flags=';
--> statement-breakpoint

-- form_schemas (global)
CREATE TRIGGER "form_schemas_set_updated_at" BEFORE UPDATE ON "form_schemas" FOR EACH ROW EXECUTE FUNCTION app_set_updated_at();
--> statement-breakpoint
GRANT SELECT ON "form_schemas" TO autopilot_app;
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE, DELETE ON "form_schemas" TO autopilot_worker;
--> statement-breakpoint
GRANT SELECT ("id", "ats", "signature", "schema", "source", "version", "created_at", "updated_at") ON "form_schemas" TO autopilot_analytics;
--> statement-breakpoint
COMMENT ON TABLE "form_schemas" IS 'owner=global item=T-405';
--> statement-breakpoint
COMMENT ON COLUMN "form_schemas"."id" IS 'class=S0 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "form_schemas"."ats" IS 'class=S0 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "form_schemas"."signature" IS 'class=S0 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "form_schemas"."schema" IS 'class=S0 flags=U';
--> statement-breakpoint
COMMENT ON COLUMN "form_schemas"."source" IS 'class=S0 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "form_schemas"."version" IS 'class=S0 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "form_schemas"."created_at" IS 'class=S0 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "form_schemas"."updated_at" IS 'class=S0 flags=';
--> statement-breakpoint

-- field_mappings (global)
CREATE TRIGGER "field_mappings_set_updated_at" BEFORE UPDATE ON "field_mappings" FOR EACH ROW EXECUTE FUNCTION app_set_updated_at();
--> statement-breakpoint
GRANT SELECT ON "field_mappings" TO autopilot_app;
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE, DELETE ON "field_mappings" TO autopilot_worker;
--> statement-breakpoint
GRANT SELECT ("id", "signature", "intent_id", "value_rule", "confidence", "method", "evidence_count", "reviewed_at", "created_at", "updated_at") ON "field_mappings" TO autopilot_analytics;
--> statement-breakpoint
COMMENT ON TABLE "field_mappings" IS 'owner=global item=T-405';
--> statement-breakpoint
COMMENT ON COLUMN "field_mappings"."id" IS 'class=S0 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "field_mappings"."signature" IS 'class=S0 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "field_mappings"."intent_id" IS 'class=S0 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "field_mappings"."value_rule" IS 'class=S0 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "field_mappings"."confidence" IS 'class=S0 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "field_mappings"."method" IS 'class=S0 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "field_mappings"."evidence_count" IS 'class=S0 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "field_mappings"."reviewed_at" IS 'class=S0 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "field_mappings"."created_at" IS 'class=S0 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "field_mappings"."updated_at" IS 'class=S0 flags=';
--> statement-breakpoint

-- needs_you_items (user)
CREATE TRIGGER "needs_you_items_set_updated_at" BEFORE UPDATE ON "needs_you_items" FOR EACH ROW EXECUTE FUNCTION app_set_updated_at();
--> statement-breakpoint
ALTER TABLE "needs_you_items" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "needs_you_items" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY "needs_you_items_user_isolation" ON "needs_you_items" FOR ALL TO autopilot_app, autopilot_worker USING ("user_id" = app_current_user_id()) WITH CHECK ("user_id" = app_current_user_id());
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE, DELETE ON "needs_you_items" TO autopilot_app, autopilot_worker;
--> statement-breakpoint
GRANT SELECT ("id", "user_id", "application_id", "kind", "reason", "question_text", "context", "suggested_answer", "suggested_fact_ids", "resolution", "resolved_at", "created_at", "updated_at") ON "needs_you_items" TO autopilot_analytics;
--> statement-breakpoint
CREATE POLICY "needs_you_items_analytics_read" ON "needs_you_items" FOR SELECT TO autopilot_analytics USING (true);
--> statement-breakpoint
COMMENT ON TABLE "needs_you_items" IS 'owner=user item=T-410';
--> statement-breakpoint
COMMENT ON COLUMN "needs_you_items"."id" IS 'class=S1 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "needs_you_items"."user_id" IS 'class=S1 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "needs_you_items"."application_id" IS 'class=S1 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "needs_you_items"."kind" IS 'class=S1 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "needs_you_items"."reason" IS 'class=S1 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "needs_you_items"."question_text" IS 'class=S1 flags=U';
--> statement-breakpoint
COMMENT ON COLUMN "needs_you_items"."context" IS 'class=S1 flags=U';
--> statement-breakpoint
COMMENT ON COLUMN "needs_you_items"."suggested_answer" IS 'class=S2 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "needs_you_items"."suggested_fact_ids" IS 'class=S1 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "needs_you_items"."resolution" IS 'class=S2 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "needs_you_items"."resolved_at" IS 'class=S1 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "needs_you_items"."created_at" IS 'class=S1 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "needs_you_items"."updated_at" IS 'class=S1 flags=';
--> statement-breakpoint

-- attempt_traces (user)
CREATE TRIGGER "attempt_traces_set_updated_at" BEFORE UPDATE ON "attempt_traces" FOR EACH ROW EXECUTE FUNCTION app_set_updated_at();
--> statement-breakpoint
ALTER TABLE "attempt_traces" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "attempt_traces" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY "attempt_traces_user_isolation" ON "attempt_traces" FOR ALL TO autopilot_app, autopilot_worker USING ("user_id" = app_current_user_id()) WITH CHECK ("user_id" = app_current_user_id());
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE, DELETE ON "attempt_traces" TO autopilot_app, autopilot_worker;
--> statement-breakpoint
GRANT SELECT ("id", "user_id", "application_id", "runtime", "outcome", "challenge_detected", "started_at", "ended_at", "created_at", "updated_at") ON "attempt_traces" TO autopilot_analytics;
--> statement-breakpoint
CREATE POLICY "attempt_traces_analytics_read" ON "attempt_traces" FOR SELECT TO autopilot_analytics USING (true);
--> statement-breakpoint
COMMENT ON TABLE "attempt_traces" IS 'owner=user item=T-405';
--> statement-breakpoint
COMMENT ON COLUMN "attempt_traces"."id" IS 'class=S1 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "attempt_traces"."user_id" IS 'class=S1 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "attempt_traces"."application_id" IS 'class=S1 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "attempt_traces"."runtime" IS 'class=S1 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "attempt_traces"."trace_file_id" IS 'class=S3 flags=P';
--> statement-breakpoint
COMMENT ON COLUMN "attempt_traces"."outcome" IS 'class=S1 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "attempt_traces"."challenge_detected" IS 'class=S1 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "attempt_traces"."started_at" IS 'class=S1 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "attempt_traces"."ended_at" IS 'class=S1 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "attempt_traces"."created_at" IS 'class=S1 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "attempt_traces"."updated_at" IS 'class=S1 flags=';
--> statement-breakpoint

-- gmail_connections (user)
CREATE TRIGGER "gmail_connections_set_updated_at" BEFORE UPDATE ON "gmail_connections" FOR EACH ROW EXECUTE FUNCTION app_set_updated_at();
--> statement-breakpoint
ALTER TABLE "gmail_connections" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "gmail_connections" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY "gmail_connections_user_isolation" ON "gmail_connections" FOR ALL TO autopilot_app, autopilot_worker USING ("user_id" = app_current_user_id()) WITH CHECK ("user_id" = app_current_user_id());
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE, DELETE ON "gmail_connections" TO autopilot_app, autopilot_worker;
--> statement-breakpoint
GRANT SELECT ("id", "user_id", "google_sub", "email", "scopes", "history_id", "watch_expires_at", "mode", "status", "revoked_at", "created_at", "updated_at") ON "gmail_connections" TO autopilot_analytics;
--> statement-breakpoint
CREATE POLICY "gmail_connections_analytics_read" ON "gmail_connections" FOR SELECT TO autopilot_analytics USING (true);
--> statement-breakpoint
COMMENT ON TABLE "gmail_connections" IS 'owner=user item=T-504';
--> statement-breakpoint
COMMENT ON COLUMN "gmail_connections"."id" IS 'class=S1 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "gmail_connections"."user_id" IS 'class=S1 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "gmail_connections"."google_sub" IS 'class=S2 flags=N';
--> statement-breakpoint
COMMENT ON COLUMN "gmail_connections"."email" IS 'class=S2 flags=N';
--> statement-breakpoint
COMMENT ON COLUMN "gmail_connections"."enc_refresh_token" IS 'class=S2 flags=KN';
--> statement-breakpoint
COMMENT ON COLUMN "gmail_connections"."enc_access_token" IS 'class=S2 flags=KN';
--> statement-breakpoint
COMMENT ON COLUMN "gmail_connections"."scopes" IS 'class=S1 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "gmail_connections"."history_id" IS 'class=S1 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "gmail_connections"."watch_expires_at" IS 'class=S1 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "gmail_connections"."mode" IS 'class=S1 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "gmail_connections"."status" IS 'class=S1 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "gmail_connections"."revoked_at" IS 'class=S1 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "gmail_connections"."created_at" IS 'class=S1 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "gmail_connections"."updated_at" IS 'class=S1 flags=';
--> statement-breakpoint

-- email_rules (user)
CREATE TRIGGER "email_rules_set_updated_at" BEFORE UPDATE ON "email_rules" FOR EACH ROW EXECUTE FUNCTION app_set_updated_at();
--> statement-breakpoint
ALTER TABLE "email_rules" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "email_rules" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY "email_rules_user_isolation" ON "email_rules" FOR ALL TO autopilot_app, autopilot_worker USING ("user_id" = app_current_user_id()) WITH CHECK ("user_id" = app_current_user_id());
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE, DELETE ON "email_rules" TO autopilot_app, autopilot_worker;
--> statement-breakpoint
GRANT SELECT ("id", "user_id", "kind", "query", "label", "action", "version", "created_at", "updated_at") ON "email_rules" TO autopilot_analytics;
--> statement-breakpoint
CREATE POLICY "email_rules_analytics_read" ON "email_rules" FOR SELECT TO autopilot_analytics USING (true);
--> statement-breakpoint
COMMENT ON TABLE "email_rules" IS 'owner=user item=T-501';
--> statement-breakpoint
COMMENT ON COLUMN "email_rules"."id" IS 'class=S1 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "email_rules"."user_id" IS 'class=S1 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "email_rules"."kind" IS 'class=S1 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "email_rules"."query" IS 'class=S2 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "email_rules"."label" IS 'class=S1 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "email_rules"."action" IS 'class=S1 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "email_rules"."version" IS 'class=S1 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "email_rules"."created_at" IS 'class=S1 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "email_rules"."updated_at" IS 'class=S1 flags=';
--> statement-breakpoint

-- email_events (user)
CREATE TRIGGER "email_events_set_updated_at" BEFORE UPDATE ON "email_events" FOR EACH ROW EXECUTE FUNCTION app_set_updated_at();
--> statement-breakpoint
ALTER TABLE "email_events" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "email_events" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY "email_events_user_isolation" ON "email_events" FOR ALL TO autopilot_app, autopilot_worker USING ("user_id" = app_current_user_id()) WITH CHECK ("user_id" = app_current_user_id());
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE, DELETE ON "email_events" TO autopilot_app, autopilot_worker;
--> statement-breakpoint
GRANT SELECT ("id", "user_id", "gmail_message_id", "gmail_thread_id", "sender_domain", "sender_address", "category", "confidence", "method", "action_taken", "linked_application_id", "received_at", "dry_run", "created_at", "updated_at") ON "email_events" TO autopilot_analytics;
--> statement-breakpoint
CREATE POLICY "email_events_analytics_read" ON "email_events" FOR SELECT TO autopilot_analytics USING (true);
--> statement-breakpoint
COMMENT ON TABLE "email_events" IS 'owner=user item=T-504';
--> statement-breakpoint
COMMENT ON COLUMN "email_events"."id" IS 'class=S1 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "email_events"."user_id" IS 'class=S1 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "email_events"."gmail_message_id" IS 'class=S2 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "email_events"."gmail_thread_id" IS 'class=S2 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "email_events"."sender_domain" IS 'class=S1 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "email_events"."sender_address" IS 'class=S2 flags=N';
--> statement-breakpoint
COMMENT ON COLUMN "email_events"."subject_hash" IS 'class=S2 flags=H';
--> statement-breakpoint
COMMENT ON COLUMN "email_events"."category" IS 'class=S1 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "email_events"."confidence" IS 'class=S1 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "email_events"."method" IS 'class=S1 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "email_events"."action_taken" IS 'class=S1 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "email_events"."linked_application_id" IS 'class=S1 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "email_events"."received_at" IS 'class=S1 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "email_events"."dry_run" IS 'class=S1 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "email_events"."created_at" IS 'class=S1 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "email_events"."updated_at" IS 'class=S1 flags=';
--> statement-breakpoint

-- undo_log (user)
CREATE TRIGGER "undo_log_set_updated_at" BEFORE UPDATE ON "undo_log" FOR EACH ROW EXECUTE FUNCTION app_set_updated_at();
--> statement-breakpoint
ALTER TABLE "undo_log" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "undo_log" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY "undo_log_user_isolation" ON "undo_log" FOR ALL TO autopilot_app, autopilot_worker USING ("user_id" = app_current_user_id()) WITH CHECK ("user_id" = app_current_user_id());
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE, DELETE ON "undo_log" TO autopilot_app, autopilot_worker;
--> statement-breakpoint
GRANT SELECT ("id", "user_id", "email_event_id", "action", "labels_before", "labels_after", "undone_at", "expires_at", "created_at", "updated_at") ON "undo_log" TO autopilot_analytics;
--> statement-breakpoint
CREATE POLICY "undo_log_analytics_read" ON "undo_log" FOR SELECT TO autopilot_analytics USING (true);
--> statement-breakpoint
COMMENT ON TABLE "undo_log" IS 'owner=user item=T-504';
--> statement-breakpoint
COMMENT ON COLUMN "undo_log"."id" IS 'class=S1 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "undo_log"."user_id" IS 'class=S1 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "undo_log"."email_event_id" IS 'class=S1 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "undo_log"."action" IS 'class=S1 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "undo_log"."labels_before" IS 'class=S1 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "undo_log"."labels_after" IS 'class=S1 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "undo_log"."undone_at" IS 'class=S1 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "undo_log"."expires_at" IS 'class=S1 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "undo_log"."created_at" IS 'class=S1 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "undo_log"."updated_at" IS 'class=S1 flags=';
--> statement-breakpoint

-- outcome_facts (user)
CREATE TRIGGER "outcome_facts_set_updated_at" BEFORE UPDATE ON "outcome_facts" FOR EACH ROW EXECUTE FUNCTION app_set_updated_at();
--> statement-breakpoint
ALTER TABLE "outcome_facts" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "outcome_facts" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY "outcome_facts_user_isolation" ON "outcome_facts" FOR ALL TO autopilot_app, autopilot_worker USING ("user_id" = app_current_user_id()) WITH CHECK ("user_id" = app_current_user_id());
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE, DELETE ON "outcome_facts" TO autopilot_app, autopilot_worker;
--> statement-breakpoint
GRANT SELECT ("id", "user_id", "application_id", "profile_id", "lane", "title_family_id", "fit_band", "source", "posting_age_days", "resume_variant_id", "cover_letter", "response", "time_to_response_h", "stage_reached", "created_at", "updated_at") ON "outcome_facts" TO autopilot_analytics;
--> statement-breakpoint
CREATE POLICY "outcome_facts_analytics_read" ON "outcome_facts" FOR SELECT TO autopilot_analytics USING (true);
--> statement-breakpoint
COMMENT ON TABLE "outcome_facts" IS 'owner=user item=T-507';
--> statement-breakpoint
COMMENT ON COLUMN "outcome_facts"."id" IS 'class=S1 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "outcome_facts"."user_id" IS 'class=S1 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "outcome_facts"."application_id" IS 'class=S1 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "outcome_facts"."profile_id" IS 'class=S1 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "outcome_facts"."lane" IS 'class=S1 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "outcome_facts"."title_family_id" IS 'class=S0 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "outcome_facts"."fit_band" IS 'class=S1 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "outcome_facts"."source" IS 'class=S1 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "outcome_facts"."posting_age_days" IS 'class=S1 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "outcome_facts"."resume_variant_id" IS 'class=S1 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "outcome_facts"."cover_letter" IS 'class=S1 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "outcome_facts"."response" IS 'class=S1 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "outcome_facts"."time_to_response_h" IS 'class=S1 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "outcome_facts"."stage_reached" IS 'class=S1 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "outcome_facts"."created_at" IS 'class=S1 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "outcome_facts"."updated_at" IS 'class=S1 flags=';
--> statement-breakpoint

-- recommendations (user)
CREATE TRIGGER "recommendations_set_updated_at" BEFORE UPDATE ON "recommendations" FOR EACH ROW EXECUTE FUNCTION app_set_updated_at();
--> statement-breakpoint
ALTER TABLE "recommendations" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "recommendations" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY "recommendations_user_isolation" ON "recommendations" FOR ALL TO autopilot_app, autopilot_worker USING ("user_id" = app_current_user_id()) WITH CHECK ("user_id" = app_current_user_id());
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE, DELETE ON "recommendations" TO autopilot_app, autopilot_worker;
--> statement-breakpoint
GRANT SELECT ("id", "user_id", "rule_key", "payload", "stats_payload", "narrative", "status", "created_at", "updated_at") ON "recommendations" TO autopilot_analytics;
--> statement-breakpoint
CREATE POLICY "recommendations_analytics_read" ON "recommendations" FOR SELECT TO autopilot_analytics USING (true);
--> statement-breakpoint
COMMENT ON TABLE "recommendations" IS 'owner=user item=T-507';
--> statement-breakpoint
COMMENT ON COLUMN "recommendations"."id" IS 'class=S1 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "recommendations"."user_id" IS 'class=S1 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "recommendations"."rule_key" IS 'class=S1 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "recommendations"."payload" IS 'class=S1 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "recommendations"."stats_payload" IS 'class=S1 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "recommendations"."narrative" IS 'class=S1 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "recommendations"."status" IS 'class=S1 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "recommendations"."created_at" IS 'class=S1 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "recommendations"."updated_at" IS 'class=S1 flags=';
--> statement-breakpoint

-- interview_items (user)
CREATE TRIGGER "interview_items_set_updated_at" BEFORE UPDATE ON "interview_items" FOR EACH ROW EXECUTE FUNCTION app_set_updated_at();
--> statement-breakpoint
ALTER TABLE "interview_items" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "interview_items" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY "interview_items_user_isolation" ON "interview_items" FOR ALL TO autopilot_app, autopilot_worker USING ("user_id" = app_current_user_id()) WITH CHECK ("user_id" = app_current_user_id());
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE, DELETE ON "interview_items" TO autopilot_app, autopilot_worker;
--> statement-breakpoint
GRANT SELECT ("id", "user_id", "application_id", "email_event_id", "scheduling_url", "deadline_at", "status", "created_at", "updated_at") ON "interview_items" TO autopilot_analytics;
--> statement-breakpoint
CREATE POLICY "interview_items_analytics_read" ON "interview_items" FOR SELECT TO autopilot_analytics USING (true);
--> statement-breakpoint
COMMENT ON TABLE "interview_items" IS 'owner=user item=T-506';
--> statement-breakpoint
COMMENT ON COLUMN "interview_items"."id" IS 'class=S1 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "interview_items"."user_id" IS 'class=S1 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "interview_items"."application_id" IS 'class=S1 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "interview_items"."email_event_id" IS 'class=S1 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "interview_items"."scheduling_url" IS 'class=S2 flags=U';
--> statement-breakpoint
COMMENT ON COLUMN "interview_items"."deadline_at" IS 'class=S1 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "interview_items"."status" IS 'class=S1 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "interview_items"."created_at" IS 'class=S1 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "interview_items"."updated_at" IS 'class=S1 flags=';
--> statement-breakpoint

-- prep_packs (user)
CREATE TRIGGER "prep_packs_set_updated_at" BEFORE UPDATE ON "prep_packs" FOR EACH ROW EXECUTE FUNCTION app_set_updated_at();
--> statement-breakpoint
ALTER TABLE "prep_packs" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "prep_packs" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY "prep_packs_user_isolation" ON "prep_packs" FOR ALL TO autopilot_app, autopilot_worker USING ("user_id" = app_current_user_id()) WITH CHECK ("user_id" = app_current_user_id());
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE, DELETE ON "prep_packs" TO autopilot_app, autopilot_worker;
--> statement-breakpoint
GRANT SELECT ("id", "user_id", "application_id", "questions", "company_brief", "sources", "fact_ids", "created_at", "updated_at") ON "prep_packs" TO autopilot_analytics;
--> statement-breakpoint
CREATE POLICY "prep_packs_analytics_read" ON "prep_packs" FOR SELECT TO autopilot_analytics USING (true);
--> statement-breakpoint
COMMENT ON TABLE "prep_packs" IS 'owner=user item=T-601';
--> statement-breakpoint
COMMENT ON COLUMN "prep_packs"."id" IS 'class=S1 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "prep_packs"."user_id" IS 'class=S1 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "prep_packs"."application_id" IS 'class=S1 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "prep_packs"."questions" IS 'class=S1 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "prep_packs"."company_brief" IS 'class=S1 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "prep_packs"."sources" IS 'class=S0 flags=U';
--> statement-breakpoint
COMMENT ON COLUMN "prep_packs"."fact_ids" IS 'class=S1 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "prep_packs"."created_at" IS 'class=S1 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "prep_packs"."updated_at" IS 'class=S1 flags=';
--> statement-breakpoint

-- story_bank (user)
CREATE TRIGGER "story_bank_set_updated_at" BEFORE UPDATE ON "story_bank" FOR EACH ROW EXECUTE FUNCTION app_set_updated_at();
--> statement-breakpoint
ALTER TABLE "story_bank" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "story_bank" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY "story_bank_user_isolation" ON "story_bank" FOR ALL TO autopilot_app, autopilot_worker USING ("user_id" = app_current_user_id()) WITH CHECK ("user_id" = app_current_user_id());
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE, DELETE ON "story_bank" TO autopilot_app, autopilot_worker;
--> statement-breakpoint
GRANT SELECT ("id", "user_id", "title", "situation", "task", "action", "result", "fact_ids", "question_ids", "created_at", "updated_at") ON "story_bank" TO autopilot_analytics;
--> statement-breakpoint
CREATE POLICY "story_bank_analytics_read" ON "story_bank" FOR SELECT TO autopilot_analytics USING (true);
--> statement-breakpoint
COMMENT ON TABLE "story_bank" IS 'owner=user item=T-601';
--> statement-breakpoint
COMMENT ON COLUMN "story_bank"."id" IS 'class=S1 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "story_bank"."user_id" IS 'class=S1 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "story_bank"."title" IS 'class=S1 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "story_bank"."situation" IS 'class=S1 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "story_bank"."task" IS 'class=S1 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "story_bank"."action" IS 'class=S1 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "story_bank"."result" IS 'class=S1 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "story_bank"."fact_ids" IS 'class=S1 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "story_bank"."question_ids" IS 'class=S1 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "story_bank"."created_at" IS 'class=S1 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "story_bank"."updated_at" IS 'class=S1 flags=';
--> statement-breakpoint

-- practice_sessions (user)
CREATE TRIGGER "practice_sessions_set_updated_at" BEFORE UPDATE ON "practice_sessions" FOR EACH ROW EXECUTE FUNCTION app_set_updated_at();
--> statement-breakpoint
ALTER TABLE "practice_sessions" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "practice_sessions" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY "practice_sessions_user_isolation" ON "practice_sessions" FOR ALL TO autopilot_app, autopilot_worker USING ("user_id" = app_current_user_id()) WITH CHECK ("user_id" = app_current_user_id());
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE, DELETE ON "practice_sessions" TO autopilot_app, autopilot_worker;
--> statement-breakpoint
GRANT SELECT ("id", "user_id", "prep_pack_id", "question_id", "audio_file_id", "audio_deleted_at", "transcript", "rubric_scores", "feedback", "created_at", "updated_at") ON "practice_sessions" TO autopilot_analytics;
--> statement-breakpoint
CREATE POLICY "practice_sessions_analytics_read" ON "practice_sessions" FOR SELECT TO autopilot_analytics USING (true);
--> statement-breakpoint
COMMENT ON TABLE "practice_sessions" IS 'owner=user item=T-602';
--> statement-breakpoint
COMMENT ON COLUMN "practice_sessions"."id" IS 'class=S1 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "practice_sessions"."user_id" IS 'class=S1 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "practice_sessions"."prep_pack_id" IS 'class=S1 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "practice_sessions"."question_id" IS 'class=S1 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "practice_sessions"."audio_file_id" IS 'class=S2 flags=P';
--> statement-breakpoint
COMMENT ON COLUMN "practice_sessions"."audio_deleted_at" IS 'class=S1 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "practice_sessions"."transcript" IS 'class=S2 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "practice_sessions"."rubric_scores" IS 'class=S1 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "practice_sessions"."feedback" IS 'class=S1 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "practice_sessions"."created_at" IS 'class=S1 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "practice_sessions"."updated_at" IS 'class=S1 flags=';
--> statement-breakpoint

-- agent_runs (user)
CREATE TRIGGER "agent_runs_set_updated_at" BEFORE UPDATE ON "agent_runs" FOR EACH ROW EXECUTE FUNCTION app_set_updated_at();
--> statement-breakpoint
ALTER TABLE "agent_runs" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "agent_runs" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY "agent_runs_user_isolation" ON "agent_runs" FOR ALL TO autopilot_app, autopilot_worker USING ("user_id" = app_current_user_id()) WITH CHECK ("user_id" = app_current_user_id());
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE, DELETE ON "agent_runs" TO autopilot_app, autopilot_worker;
--> statement-breakpoint
GRANT SELECT ("id", "user_id", "agent_type", "status", "budget", "started_at", "ended_at", "killed_by", "created_at", "updated_at") ON "agent_runs" TO autopilot_analytics;
--> statement-breakpoint
CREATE POLICY "agent_runs_analytics_read" ON "agent_runs" FOR SELECT TO autopilot_analytics USING (true);
--> statement-breakpoint
COMMENT ON TABLE "agent_runs" IS 'owner=user item=T-607';
--> statement-breakpoint
COMMENT ON COLUMN "agent_runs"."id" IS 'class=S1 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "agent_runs"."user_id" IS 'class=S1 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "agent_runs"."agent_type" IS 'class=S1 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "agent_runs"."status" IS 'class=S1 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "agent_runs"."budget" IS 'class=S1 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "agent_runs"."started_at" IS 'class=S1 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "agent_runs"."ended_at" IS 'class=S1 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "agent_runs"."killed_by" IS 'class=S1 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "agent_runs"."created_at" IS 'class=S1 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "agent_runs"."updated_at" IS 'class=S1 flags=';
--> statement-breakpoint

-- agent_actions (user)
CREATE TRIGGER "agent_actions_set_updated_at" BEFORE UPDATE ON "agent_actions" FOR EACH ROW EXECUTE FUNCTION app_set_updated_at();
--> statement-breakpoint
ALTER TABLE "agent_actions" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "agent_actions" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY "agent_actions_user_isolation" ON "agent_actions" FOR ALL TO autopilot_app, autopilot_worker USING ("user_id" = app_current_user_id()) WITH CHECK ("user_id" = app_current_user_id());
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE, DELETE ON "agent_actions" TO autopilot_app, autopilot_worker;
--> statement-breakpoint
GRANT SELECT ("id", "user_id", "run_id", "kind", "target", "draft_id", "status", "approved_at", "approved_session_id", "executed_at", "created_at", "updated_at") ON "agent_actions" TO autopilot_analytics;
--> statement-breakpoint
CREATE POLICY "agent_actions_analytics_read" ON "agent_actions" FOR SELECT TO autopilot_analytics USING (true);
--> statement-breakpoint
COMMENT ON TABLE "agent_actions" IS 'owner=user item=T-607';
--> statement-breakpoint
COMMENT ON COLUMN "agent_actions"."id" IS 'class=S1 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "agent_actions"."user_id" IS 'class=S1 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "agent_actions"."run_id" IS 'class=S1 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "agent_actions"."kind" IS 'class=S1 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "agent_actions"."target" IS 'class=S2 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "agent_actions"."draft_id" IS 'class=S1 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "agent_actions"."status" IS 'class=S1 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "agent_actions"."approved_at" IS 'class=S1 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "agent_actions"."approved_session_id" IS 'class=S1 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "agent_actions"."executed_at" IS 'class=S1 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "agent_actions"."created_at" IS 'class=S1 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "agent_actions"."updated_at" IS 'class=S1 flags=';
--> statement-breakpoint

-- outbound_drafts (user)
CREATE TRIGGER "outbound_drafts_set_updated_at" BEFORE UPDATE ON "outbound_drafts" FOR EACH ROW EXECUTE FUNCTION app_set_updated_at();
--> statement-breakpoint
ALTER TABLE "outbound_drafts" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "outbound_drafts" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY "outbound_drafts_user_isolation" ON "outbound_drafts" FOR ALL TO autopilot_app, autopilot_worker USING ("user_id" = app_current_user_id()) WITH CHECK ("user_id" = app_current_user_id());
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE, DELETE ON "outbound_drafts" TO autopilot_app, autopilot_worker;
--> statement-breakpoint
GRANT SELECT ("id", "user_id", "action_id", "channel", "recipient_name", "recipient_email", "subject", "body", "fact_ids", "created_at", "updated_at") ON "outbound_drafts" TO autopilot_analytics;
--> statement-breakpoint
CREATE POLICY "outbound_drafts_analytics_read" ON "outbound_drafts" FOR SELECT TO autopilot_analytics USING (true);
--> statement-breakpoint
COMMENT ON TABLE "outbound_drafts" IS 'owner=user item=T-607';
--> statement-breakpoint
COMMENT ON COLUMN "outbound_drafts"."id" IS 'class=S1 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "outbound_drafts"."user_id" IS 'class=S1 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "outbound_drafts"."action_id" IS 'class=S1 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "outbound_drafts"."channel" IS 'class=S1 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "outbound_drafts"."recipient_name" IS 'class=S2 flags=N';
--> statement-breakpoint
COMMENT ON COLUMN "outbound_drafts"."recipient_email" IS 'class=S2 flags=N';
--> statement-breakpoint
COMMENT ON COLUMN "outbound_drafts"."subject" IS 'class=S1 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "outbound_drafts"."body" IS 'class=S1 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "outbound_drafts"."fact_ids" IS 'class=S1 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "outbound_drafts"."created_at" IS 'class=S1 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "outbound_drafts"."updated_at" IS 'class=S1 flags=';
--> statement-breakpoint

-- contacts (user)
CREATE TRIGGER "contacts_set_updated_at" BEFORE UPDATE ON "contacts" FOR EACH ROW EXECUTE FUNCTION app_set_updated_at();
--> statement-breakpoint
ALTER TABLE "contacts" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "contacts" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY "contacts_user_isolation" ON "contacts" FOR ALL TO autopilot_app, autopilot_worker USING ("user_id" = app_current_user_id()) WITH CHECK ("user_id" = app_current_user_id());
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE, DELETE ON "contacts" TO autopilot_app, autopilot_worker;
--> statement-breakpoint
GRANT SELECT ("id", "user_id", "company_id", "name", "role_title", "email", "source_url", "source", "suppressed", "created_at", "updated_at") ON "contacts" TO autopilot_analytics;
--> statement-breakpoint
CREATE POLICY "contacts_analytics_read" ON "contacts" FOR SELECT TO autopilot_analytics USING (true);
--> statement-breakpoint
COMMENT ON TABLE "contacts" IS 'owner=user item=T-604';
--> statement-breakpoint
COMMENT ON COLUMN "contacts"."id" IS 'class=S1 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "contacts"."user_id" IS 'class=S1 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "contacts"."company_id" IS 'class=S0 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "contacts"."name" IS 'class=S2 flags=N';
--> statement-breakpoint
COMMENT ON COLUMN "contacts"."role_title" IS 'class=S1 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "contacts"."email" IS 'class=S2 flags=N';
--> statement-breakpoint
COMMENT ON COLUMN "contacts"."source_url" IS 'class=S0 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "contacts"."source" IS 'class=S1 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "contacts"."suppressed" IS 'class=S1 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "contacts"."created_at" IS 'class=S1 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "contacts"."updated_at" IS 'class=S1 flags=';
--> statement-breakpoint

-- contact_suppressions (system)
CREATE TRIGGER "contact_suppressions_set_updated_at" BEFORE UPDATE ON "contact_suppressions" FOR EACH ROW EXECUTE FUNCTION app_set_updated_at();
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE, DELETE ON "contact_suppressions" TO autopilot_worker;
--> statement-breakpoint
COMMENT ON TABLE "contact_suppressions" IS 'owner=system item=T-604';
--> statement-breakpoint
COMMENT ON COLUMN "contact_suppressions"."id" IS 'class=S0 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "contact_suppressions"."email_hash" IS 'class=S2 flags=H';
--> statement-breakpoint
COMMENT ON COLUMN "contact_suppressions"."created_at" IS 'class=S0 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "contact_suppressions"."updated_at" IS 'class=S0 flags=';
--> statement-breakpoint

-- portfolio_sites (user)
CREATE TRIGGER "portfolio_sites_set_updated_at" BEFORE UPDATE ON "portfolio_sites" FOR EACH ROW EXECUTE FUNCTION app_set_updated_at();
--> statement-breakpoint
ALTER TABLE "portfolio_sites" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "portfolio_sites" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY "portfolio_sites_user_isolation" ON "portfolio_sites" FOR ALL TO autopilot_app, autopilot_worker USING ("user_id" = app_current_user_id()) WITH CHECK ("user_id" = app_current_user_id());
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE, DELETE ON "portfolio_sites" TO autopilot_app, autopilot_worker;
--> statement-breakpoint
GRANT SELECT ("id", "user_id", "hostname", "theme", "published_at", "public_fact_ids", "export_target", "created_at", "updated_at") ON "portfolio_sites" TO autopilot_analytics;
--> statement-breakpoint
CREATE POLICY "portfolio_sites_analytics_read" ON "portfolio_sites" FOR SELECT TO autopilot_analytics USING (true);
--> statement-breakpoint
COMMENT ON TABLE "portfolio_sites" IS 'owner=user item=T-605';
--> statement-breakpoint
COMMENT ON COLUMN "portfolio_sites"."id" IS 'class=S1 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "portfolio_sites"."user_id" IS 'class=S1 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "portfolio_sites"."hostname" IS 'class=S1 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "portfolio_sites"."theme" IS 'class=S1 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "portfolio_sites"."published_at" IS 'class=S1 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "portfolio_sites"."public_fact_ids" IS 'class=S1 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "portfolio_sites"."export_target" IS 'class=S1 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "portfolio_sites"."created_at" IS 'class=S1 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "portfolio_sites"."updated_at" IS 'class=S1 flags=';
--> statement-breakpoint

-- files (user)
CREATE TRIGGER "files_set_updated_at" BEFORE UPDATE ON "files" FOR EACH ROW EXECUTE FUNCTION app_set_updated_at();
--> statement-breakpoint
ALTER TABLE "files" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "files" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY "files_user_isolation" ON "files" FOR ALL TO autopilot_app, autopilot_worker USING ("user_id" = app_current_user_id()) WITH CHECK ("user_id" = app_current_user_id());
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE, DELETE ON "files" TO autopilot_app, autopilot_worker;
--> statement-breakpoint
GRANT SELECT ("id", "user_id", "purpose", "object_key", "original_filename", "mime_sniffed", "size_bytes", "sha256", "scan_status", "scan_engine_version", "dek_encrypted", "created_at", "updated_at") ON "files" TO autopilot_analytics;
--> statement-breakpoint
CREATE POLICY "files_analytics_read" ON "files" FOR SELECT TO autopilot_analytics USING (true);
--> statement-breakpoint
COMMENT ON TABLE "files" IS 'owner=user item=T-109';
--> statement-breakpoint
COMMENT ON COLUMN "files"."id" IS 'class=S1 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "files"."user_id" IS 'class=S1 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "files"."purpose" IS 'class=S1 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "files"."object_key" IS 'class=S2 flags=P';
--> statement-breakpoint
COMMENT ON COLUMN "files"."original_filename" IS 'class=S2 flags=U';
--> statement-breakpoint
COMMENT ON COLUMN "files"."mime_sniffed" IS 'class=S1 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "files"."size_bytes" IS 'class=S1 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "files"."sha256" IS 'class=S1 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "files"."scan_status" IS 'class=S1 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "files"."scan_engine_version" IS 'class=S1 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "files"."dek_encrypted" IS 'class=S1 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "files"."created_at" IS 'class=S1 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "files"."updated_at" IS 'class=S1 flags=';
--> statement-breakpoint

-- export_jobs (user)
CREATE TRIGGER "export_jobs_set_updated_at" BEFORE UPDATE ON "export_jobs" FOR EACH ROW EXECUTE FUNCTION app_set_updated_at();
--> statement-breakpoint
ALTER TABLE "export_jobs" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "export_jobs" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY "export_jobs_user_isolation" ON "export_jobs" FOR ALL TO autopilot_app, autopilot_worker USING ("user_id" = app_current_user_id()) WITH CHECK ("user_id" = app_current_user_id());
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE, DELETE ON "export_jobs" TO autopilot_app, autopilot_worker;
--> statement-breakpoint
GRANT SELECT ("id", "user_id", "status", "expires_at", "created_at", "updated_at") ON "export_jobs" TO autopilot_analytics;
--> statement-breakpoint
CREATE POLICY "export_jobs_analytics_read" ON "export_jobs" FOR SELECT TO autopilot_analytics USING (true);
--> statement-breakpoint
COMMENT ON TABLE "export_jobs" IS 'owner=user item=T-210';
--> statement-breakpoint
COMMENT ON COLUMN "export_jobs"."id" IS 'class=S1 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "export_jobs"."user_id" IS 'class=S1 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "export_jobs"."status" IS 'class=S1 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "export_jobs"."file_id" IS 'class=S3 flags=P';
--> statement-breakpoint
COMMENT ON COLUMN "export_jobs"."expires_at" IS 'class=S1 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "export_jobs"."created_at" IS 'class=S1 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "export_jobs"."updated_at" IS 'class=S1 flags=';
--> statement-breakpoint

-- deletion_requests (system)
CREATE TRIGGER "deletion_requests_set_updated_at" BEFORE UPDATE ON "deletion_requests" FOR EACH ROW EXECUTE FUNCTION app_set_updated_at();
--> statement-breakpoint
ALTER TABLE "deletion_requests" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "deletion_requests" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY "deletion_requests_worker" ON "deletion_requests" FOR ALL TO autopilot_worker USING (true) WITH CHECK (true);
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE, DELETE ON "deletion_requests" TO autopilot_worker;
--> statement-breakpoint
COMMENT ON TABLE "deletion_requests" IS 'owner=system item=T-210';
--> statement-breakpoint
COMMENT ON COLUMN "deletion_requests"."id" IS 'class=S0 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "deletion_requests"."user_id" IS 'class=S1 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "deletion_requests"."requested_at" IS 'class=S0 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "deletion_requests"."scheduled_for" IS 'class=S0 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "deletion_requests"."completed_at" IS 'class=S0 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "deletion_requests"."status" IS 'class=S0 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "deletion_requests"."created_at" IS 'class=S0 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "deletion_requests"."updated_at" IS 'class=S0 flags=';
--> statement-breakpoint

-- audit_events (user)
CREATE TRIGGER "audit_events_set_updated_at" BEFORE UPDATE ON "audit_events" FOR EACH ROW EXECUTE FUNCTION app_set_updated_at();
--> statement-breakpoint
ALTER TABLE "audit_events" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "audit_events" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY "audit_events_user_isolation" ON "audit_events" FOR ALL TO autopilot_app, autopilot_worker USING ("user_id" = app_current_user_id()) WITH CHECK ("user_id" = app_current_user_id());
--> statement-breakpoint
GRANT SELECT, INSERT ON "audit_events" TO autopilot_app, autopilot_worker;
--> statement-breakpoint
GRANT SELECT ("id", "user_id", "actor", "action", "target_type", "target_id", "reason", "trace_id", "created_at", "updated_at") ON "audit_events" TO autopilot_analytics;
--> statement-breakpoint
CREATE POLICY "audit_events_analytics_read" ON "audit_events" FOR SELECT TO autopilot_analytics USING (true);
--> statement-breakpoint
CREATE TRIGGER "audit_events_append_only" BEFORE UPDATE OR DELETE ON "audit_events" FOR EACH ROW EXECUTE FUNCTION app_reject_mutation();
--> statement-breakpoint
CREATE TRIGGER "audit_events_no_truncate" BEFORE TRUNCATE ON "audit_events" FOR EACH STATEMENT EXECUTE FUNCTION app_reject_mutation();
--> statement-breakpoint
COMMENT ON TABLE "audit_events" IS 'owner=user item=T-105';
--> statement-breakpoint
COMMENT ON COLUMN "audit_events"."id" IS 'class=S1 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "audit_events"."user_id" IS 'class=S1 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "audit_events"."actor" IS 'class=S1 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "audit_events"."action" IS 'class=S1 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "audit_events"."target_type" IS 'class=S1 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "audit_events"."target_id" IS 'class=S1 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "audit_events"."reason" IS 'class=S1 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "audit_events"."trace_id" IS 'class=S1 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "audit_events"."ip_hash" IS 'class=S2 flags=H';
--> statement-breakpoint
COMMENT ON COLUMN "audit_events"."created_at" IS 'class=S1 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "audit_events"."updated_at" IS 'class=S1 flags=';
--> statement-breakpoint

-- llm_calls (user)
CREATE TRIGGER "llm_calls_set_updated_at" BEFORE UPDATE ON "llm_calls" FOR EACH ROW EXECUTE FUNCTION app_set_updated_at();
--> statement-breakpoint
ALTER TABLE "llm_calls" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "llm_calls" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY "llm_calls_user_isolation" ON "llm_calls" FOR ALL TO autopilot_app, autopilot_worker USING ("user_id" = app_current_user_id()) WITH CHECK ("user_id" = app_current_user_id());
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE, DELETE ON "llm_calls" TO autopilot_app, autopilot_worker;
--> statement-breakpoint
GRANT SELECT ("id", "user_id", "route", "model", "effort", "input_tokens", "output_tokens", "cost_usd_micros", "prompt_version", "cache_hit", "outcome", "trace_id", "created_at", "updated_at") ON "llm_calls" TO autopilot_analytics;
--> statement-breakpoint
CREATE POLICY "llm_calls_analytics_read" ON "llm_calls" FOR SELECT TO autopilot_analytics USING (true);
--> statement-breakpoint
COMMENT ON TABLE "llm_calls" IS 'owner=user item=T-106';
--> statement-breakpoint
COMMENT ON COLUMN "llm_calls"."id" IS 'class=S1 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "llm_calls"."user_id" IS 'class=S1 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "llm_calls"."route" IS 'class=S1 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "llm_calls"."model" IS 'class=S1 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "llm_calls"."effort" IS 'class=S1 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "llm_calls"."input_tokens" IS 'class=S1 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "llm_calls"."output_tokens" IS 'class=S1 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "llm_calls"."cost_usd_micros" IS 'class=S1 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "llm_calls"."prompt_version" IS 'class=S1 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "llm_calls"."cache_hit" IS 'class=S1 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "llm_calls"."outcome" IS 'class=S1 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "llm_calls"."trace_id" IS 'class=S1 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "llm_calls"."created_at" IS 'class=S1 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "llm_calls"."updated_at" IS 'class=S1 flags=';
--> statement-breakpoint

-- usage_ledger (user)
CREATE TRIGGER "usage_ledger_set_updated_at" BEFORE UPDATE ON "usage_ledger" FOR EACH ROW EXECUTE FUNCTION app_set_updated_at();
--> statement-breakpoint
ALTER TABLE "usage_ledger" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "usage_ledger" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY "usage_ledger_user_isolation" ON "usage_ledger" FOR ALL TO autopilot_app, autopilot_worker USING ("user_id" = app_current_user_id()) WITH CHECK ("user_id" = app_current_user_id());
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE, DELETE ON "usage_ledger" TO autopilot_app, autopilot_worker;
--> statement-breakpoint
GRANT SELECT ("id", "user_id", "meter", "quantity", "period", "created_at", "updated_at") ON "usage_ledger" TO autopilot_analytics;
--> statement-breakpoint
CREATE POLICY "usage_ledger_analytics_read" ON "usage_ledger" FOR SELECT TO autopilot_analytics USING (true);
--> statement-breakpoint
COMMENT ON TABLE "usage_ledger" IS 'owner=user item=T-508';
--> statement-breakpoint
COMMENT ON COLUMN "usage_ledger"."id" IS 'class=S1 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "usage_ledger"."user_id" IS 'class=S1 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "usage_ledger"."meter" IS 'class=S1 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "usage_ledger"."quantity" IS 'class=S1 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "usage_ledger"."period" IS 'class=S1 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "usage_ledger"."created_at" IS 'class=S1 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "usage_ledger"."updated_at" IS 'class=S1 flags=';
--> statement-breakpoint

-- subscriptions (user)
CREATE TRIGGER "subscriptions_set_updated_at" BEFORE UPDATE ON "subscriptions" FOR EACH ROW EXECUTE FUNCTION app_set_updated_at();
--> statement-breakpoint
ALTER TABLE "subscriptions" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "subscriptions" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY "subscriptions_user_isolation" ON "subscriptions" FOR ALL TO autopilot_app, autopilot_worker USING ("user_id" = app_current_user_id()) WITH CHECK ("user_id" = app_current_user_id());
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE, DELETE ON "subscriptions" TO autopilot_app, autopilot_worker;
--> statement-breakpoint
GRANT SELECT ("id", "user_id", "stripe_customer_id", "stripe_subscription_id", "plan", "status", "current_period_end", "created_at", "updated_at") ON "subscriptions" TO autopilot_analytics;
--> statement-breakpoint
CREATE POLICY "subscriptions_analytics_read" ON "subscriptions" FOR SELECT TO autopilot_analytics USING (true);
--> statement-breakpoint
COMMENT ON TABLE "subscriptions" IS 'owner=user item=T-508';
--> statement-breakpoint
COMMENT ON COLUMN "subscriptions"."id" IS 'class=S1 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "subscriptions"."user_id" IS 'class=S1 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "subscriptions"."stripe_customer_id" IS 'class=S2 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "subscriptions"."stripe_subscription_id" IS 'class=S2 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "subscriptions"."plan" IS 'class=S1 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "subscriptions"."status" IS 'class=S1 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "subscriptions"."current_period_end" IS 'class=S1 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "subscriptions"."created_at" IS 'class=S1 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "subscriptions"."updated_at" IS 'class=S1 flags=';
--> statement-breakpoint

-- stripe_webhook_events (system)
CREATE TRIGGER "stripe_webhook_events_set_updated_at" BEFORE UPDATE ON "stripe_webhook_events" FOR EACH ROW EXECUTE FUNCTION app_set_updated_at();
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE, DELETE ON "stripe_webhook_events" TO autopilot_worker;
--> statement-breakpoint
COMMENT ON TABLE "stripe_webhook_events" IS 'owner=system item=T-508';
--> statement-breakpoint
COMMENT ON COLUMN "stripe_webhook_events"."id" IS 'class=S0 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "stripe_webhook_events"."stripe_event_id" IS 'class=S1 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "stripe_webhook_events"."type" IS 'class=S0 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "stripe_webhook_events"."payload_sha256" IS 'class=S1 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "stripe_webhook_events"."processed_at" IS 'class=S0 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "stripe_webhook_events"."created_at" IS 'class=S0 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "stripe_webhook_events"."updated_at" IS 'class=S0 flags=';
--> statement-breakpoint

-- feature_flags (global)
CREATE TRIGGER "feature_flags_set_updated_at" BEFORE UPDATE ON "feature_flags" FOR EACH ROW EXECUTE FUNCTION app_set_updated_at();
--> statement-breakpoint
GRANT SELECT ON "feature_flags" TO autopilot_app;
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE, DELETE ON "feature_flags" TO autopilot_worker;
--> statement-breakpoint
GRANT SELECT ("id", "key", "description", "default_value", "rollout", "created_at", "updated_at") ON "feature_flags" TO autopilot_analytics;
--> statement-breakpoint
COMMENT ON TABLE "feature_flags" IS 'owner=global item=T-111';
--> statement-breakpoint
COMMENT ON COLUMN "feature_flags"."id" IS 'class=S0 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "feature_flags"."key" IS 'class=S0 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "feature_flags"."description" IS 'class=S0 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "feature_flags"."default_value" IS 'class=S0 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "feature_flags"."rollout" IS 'class=S0 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "feature_flags"."created_at" IS 'class=S0 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "feature_flags"."updated_at" IS 'class=S0 flags=';
--> statement-breakpoint

-- feature_flag_overrides (user)
CREATE TRIGGER "feature_flag_overrides_set_updated_at" BEFORE UPDATE ON "feature_flag_overrides" FOR EACH ROW EXECUTE FUNCTION app_set_updated_at();
--> statement-breakpoint
ALTER TABLE "feature_flag_overrides" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "feature_flag_overrides" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY "feature_flag_overrides_user_isolation" ON "feature_flag_overrides" FOR ALL TO autopilot_app, autopilot_worker USING ("user_id" = app_current_user_id()) WITH CHECK ("user_id" = app_current_user_id());
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE, DELETE ON "feature_flag_overrides" TO autopilot_app, autopilot_worker;
--> statement-breakpoint
GRANT SELECT ("id", "user_id", "flag_key", "value", "set_by", "created_at", "updated_at") ON "feature_flag_overrides" TO autopilot_analytics;
--> statement-breakpoint
CREATE POLICY "feature_flag_overrides_analytics_read" ON "feature_flag_overrides" FOR SELECT TO autopilot_analytics USING (true);
--> statement-breakpoint
COMMENT ON TABLE "feature_flag_overrides" IS 'owner=user item=T-111';
--> statement-breakpoint
COMMENT ON COLUMN "feature_flag_overrides"."id" IS 'class=S1 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "feature_flag_overrides"."user_id" IS 'class=S1 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "feature_flag_overrides"."flag_key" IS 'class=S0 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "feature_flag_overrides"."value" IS 'class=S1 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "feature_flag_overrides"."set_by" IS 'class=S1 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "feature_flag_overrides"."created_at" IS 'class=S1 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "feature_flag_overrides"."updated_at" IS 'class=S1 flags=';
--> statement-breakpoint

-- outbox (system)
CREATE TRIGGER "outbox_set_updated_at" BEFORE UPDATE ON "outbox" FOR EACH ROW EXECUTE FUNCTION app_set_updated_at();
--> statement-breakpoint
ALTER TABLE "outbox" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "outbox" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY "outbox_user_isolation" ON "outbox" FOR ALL TO autopilot_app, autopilot_worker USING ("user_id" = app_current_user_id()) WITH CHECK ("user_id" = app_current_user_id());
--> statement-breakpoint
GRANT SELECT, INSERT ON "outbox" TO autopilot_app;
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE, DELETE ON "outbox" TO autopilot_worker;
--> statement-breakpoint
COMMENT ON TABLE "outbox" IS 'owner=system item=T-107';
--> statement-breakpoint
COMMENT ON COLUMN "outbox"."id" IS 'class=S0 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "outbox"."user_id" IS 'class=S1 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "outbox"."topic" IS 'class=S0 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "outbox"."payload" IS 'class=S1 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "outbox"."idempotency_key" IS 'class=S1 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "outbox"."status" IS 'class=S0 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "outbox"."attempts" IS 'class=S0 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "outbox"."available_at" IS 'class=S0 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "outbox"."created_at" IS 'class=S0 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "outbox"."updated_at" IS 'class=S0 flags=';
--> statement-breakpoint

-- notifications (user)
CREATE TRIGGER "notifications_set_updated_at" BEFORE UPDATE ON "notifications" FOR EACH ROW EXECUTE FUNCTION app_set_updated_at();
--> statement-breakpoint
ALTER TABLE "notifications" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "notifications" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY "notifications_user_isolation" ON "notifications" FOR ALL TO autopilot_app, autopilot_worker USING ("user_id" = app_current_user_id()) WITH CHECK ("user_id" = app_current_user_id());
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE, DELETE ON "notifications" TO autopilot_app, autopilot_worker;
--> statement-breakpoint
GRANT SELECT ("id", "user_id", "channel", "kind", "payload", "dedupe_key", "sent_at", "created_at", "updated_at") ON "notifications" TO autopilot_analytics;
--> statement-breakpoint
CREATE POLICY "notifications_analytics_read" ON "notifications" FOR SELECT TO autopilot_analytics USING (true);
--> statement-breakpoint
COMMENT ON TABLE "notifications" IS 'owner=user item=T-509';
--> statement-breakpoint
COMMENT ON COLUMN "notifications"."id" IS 'class=S1 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "notifications"."user_id" IS 'class=S1 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "notifications"."channel" IS 'class=S1 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "notifications"."kind" IS 'class=S1 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "notifications"."payload" IS 'class=S1 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "notifications"."dedupe_key" IS 'class=S1 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "notifications"."sent_at" IS 'class=S1 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "notifications"."created_at" IS 'class=S1 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "notifications"."updated_at" IS 'class=S1 flags=';
--> statement-breakpoint

-- push_subscriptions (user)
CREATE TRIGGER "push_subscriptions_set_updated_at" BEFORE UPDATE ON "push_subscriptions" FOR EACH ROW EXECUTE FUNCTION app_set_updated_at();
--> statement-breakpoint
ALTER TABLE "push_subscriptions" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "push_subscriptions" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY "push_subscriptions_user_isolation" ON "push_subscriptions" FOR ALL TO autopilot_app, autopilot_worker USING ("user_id" = app_current_user_id()) WITH CHECK ("user_id" = app_current_user_id());
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE, DELETE ON "push_subscriptions" TO autopilot_app, autopilot_worker;
--> statement-breakpoint
GRANT SELECT ("id", "user_id", "endpoint", "p256dh", "created_at", "updated_at") ON "push_subscriptions" TO autopilot_analytics;
--> statement-breakpoint
CREATE POLICY "push_subscriptions_analytics_read" ON "push_subscriptions" FOR SELECT TO autopilot_analytics USING (true);
--> statement-breakpoint
COMMENT ON TABLE "push_subscriptions" IS 'owner=user item=T-509';
--> statement-breakpoint
COMMENT ON COLUMN "push_subscriptions"."id" IS 'class=S1 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "push_subscriptions"."user_id" IS 'class=S1 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "push_subscriptions"."endpoint" IS 'class=S2 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "push_subscriptions"."p256dh" IS 'class=S2 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "push_subscriptions"."enc_auth_secret" IS 'class=S2 flags=K';
--> statement-breakpoint
COMMENT ON COLUMN "push_subscriptions"."created_at" IS 'class=S1 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "push_subscriptions"."updated_at" IS 'class=S1 flags=';
--> statement-breakpoint

-- staff_users (system)
CREATE TRIGGER "staff_users_set_updated_at" BEFORE UPDATE ON "staff_users" FOR EACH ROW EXECUTE FUNCTION app_set_updated_at();
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE, DELETE ON "staff_users" TO autopilot_worker;
--> statement-breakpoint
COMMENT ON TABLE "staff_users" IS 'owner=system item=T-512';
--> statement-breakpoint
COMMENT ON COLUMN "staff_users"."id" IS 'class=S0 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "staff_users"."auth_subject" IS 'class=S2 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "staff_users"."email" IS 'class=S2 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "staff_users"."role" IS 'class=S0 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "staff_users"."disabled_at" IS 'class=S0 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "staff_users"."created_at" IS 'class=S0 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "staff_users"."updated_at" IS 'class=S0 flags=';
--> statement-breakpoint

-- support_access_grants (user)
CREATE TRIGGER "support_access_grants_set_updated_at" BEFORE UPDATE ON "support_access_grants" FOR EACH ROW EXECUTE FUNCTION app_set_updated_at();
--> statement-breakpoint
ALTER TABLE "support_access_grants" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "support_access_grants" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY "support_access_grants_user_isolation" ON "support_access_grants" FOR ALL TO autopilot_app, autopilot_worker USING ("user_id" = app_current_user_id()) WITH CHECK ("user_id" = app_current_user_id());
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE, DELETE ON "support_access_grants" TO autopilot_app, autopilot_worker;
--> statement-breakpoint
GRANT SELECT ("id", "user_id", "staff_user_id", "scope", "reason", "expires_at", "revoked_at", "created_at", "updated_at") ON "support_access_grants" TO autopilot_analytics;
--> statement-breakpoint
CREATE POLICY "support_access_grants_analytics_read" ON "support_access_grants" FOR SELECT TO autopilot_analytics USING (true);
--> statement-breakpoint
COMMENT ON TABLE "support_access_grants" IS 'owner=user item=T-512';
--> statement-breakpoint
COMMENT ON COLUMN "support_access_grants"."id" IS 'class=S1 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "support_access_grants"."user_id" IS 'class=S1 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "support_access_grants"."staff_user_id" IS 'class=S1 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "support_access_grants"."scope" IS 'class=S1 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "support_access_grants"."reason" IS 'class=S1 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "support_access_grants"."expires_at" IS 'class=S1 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "support_access_grants"."revoked_at" IS 'class=S1 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "support_access_grants"."created_at" IS 'class=S1 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "support_access_grants"."updated_at" IS 'class=S1 flags=';
--> statement-breakpoint
