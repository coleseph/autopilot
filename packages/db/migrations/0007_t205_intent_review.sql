-- T-205: the exemplar review queue reads users' question observations across accounts, only in the
-- intent_catalog system scope (withSystemTx writes an audit event for every use). Promotion copies
-- normalized text into a new question_intents version and keeps no user link (AB-16).
CREATE POLICY "question_observations_intent_review" ON "question_observations" FOR SELECT TO autopilot_worker
  USING (app_current_system_scope() = 'intent_catalog');
