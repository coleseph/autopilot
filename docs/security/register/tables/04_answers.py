# Answers
table("question_intents", "Answers", "global", "T-205", "versioned; never deleted", G(
    ("key", "S0"), ("version", "S0"), ("label", "S0"), ("risk_class", "S0", "", "risky intents only use confirmed answers"),
    ("sensitivity", "S0", "", "S0..S3: decides value vs enc_value storage and never_llm"),
    ("answer_type", "S0"), ("inheritance_rule", "S0"), ("exemplars", "S0", "", "reviewed text only; no user data")))
table("intent_lexicon", "Answers", "global", "T-205", "versioned", G(
    ("intent_id", "S0"), ("pattern", "S0", "", "regex built from escaped phrases only"), ("kind", "S0"),
    ("weight", "S0"), ("version", "S0")))
table("answers", "Answers", "user", "T-206", KEEP, U(
    ("intent_id", "S0"),
    ("value", "S2", "", "S1/S2 intents: work authorization, salary, notice period, links"),
    ("enc_value", "S3", "EN", "S3 intents: EEO, veteran, disability, criminal history, DOB, government ID"),
    ("source", "S1", "", "user | pack | composed; risky intents must be user"),
    ("fact_ids", "S1"), ("confirmed_at", "S1")),
    note="Viewing or changing an S3 answer writes an audit event (T-206).")
table("field_mapping_confirmations", "Answers", "user", "T-956", KEEP, U(
    ("question_key", "S0", "", "ats-core questionKey: the question on every ATS"),
    ("intent_key", "S0", "", "the intent the person confirmed this question asks"),
    ("confirmed_at", "S1")),
    analytics=False)
table("question_answers", "Answers", "user", "T-956", KEEP, U(
    ("question_key", "S0", "", "ats-core questionKey: the question on every ATS"),
    ("family", "S0", "", "text | long_text | single | multi | boolean"),
    ("value", "S2", "F", "the answer to a plain question; never a risky or S3-looking one; never in audit"),
    ("company_id", "S1", "", "employer it was given for; a long answer is used again only there"),
    ("reuse_everywhere", "S1", "", "the person chose to use a long answer for every employer"),
    ("confirmed_at", "S1")),
    analytics=False)
table("application_answers", "Answers", "user", "T-404", KEEP, U(
    ("application_id", "S1"), ("field_signature", "S0", "", "hash of the form field; unique per application"),
    ("intent_key", "S0", "", "null for unknown questions"),
    ("decision", "S1", "", "stored | derive | compose_text | skip_optional | needs_you"),
    ("status", "S1", "", "pending | ready | needs_you | superseded"),
    ("answer_ref", "S1", "", "reference for stored answers (answers:<id>, override:<id>, account:<field>, pack:<id>); never an S3 value"),
    ("value", "S2", "F", "derived or composed text only"),
    ("fact_ids", "S1", "", "facts a composed or derived answer came from; required when a composed answer is ready"),
    ("validator_report", "S1", "F", "provenance report: issue codes and paths only, never text"),
    ("prompt_version", "S1")),
    note="S3 values are never stored here; at submit time T-411 copies the resolved values into the encrypted snapshot.")
table("question_observations", "Answers", "user", "T-205", "18 months, then aggregated", U(
    ("application_id", "S1"), ("ats", "S0"), ("raw_text", "S1", "UF", "employer-authored label, linked to the user"),
    ("normalized_text", "S1", "UF"), ("intent_id", "S0"), ("confidence", "S1"),
    ("method", "S1", "", "lexicon | embedding | model | user")),
    note="Promotion to a global exemplar strips the user link and needs review (AB-16).")
