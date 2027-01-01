# Identity
table("users", "Identity", "user", "T-101", KEEP, [
    ("id", "S1", "", "uuid v7; also the RLS key (policy id = app.user_id)"),
    ("workos_user_id", "S2", "N", "WorkOS AuthKit user id, external reference (ADR-0006)"),
    ("email", "S2", "N", "login email; also the base of the +jobs address (D-04b)"),
    ("email_verified_at", "S1"),
    ("display_name", "S2", "N"),
    ("legal_name", "S2", "N", "name used on applications; resolved into fill plans, not prompts"),
    ("phone", "S2", "N"),
    ("wrapped_dek", "S2", "K", "user DEK wrapped by the environment KMS key; destroyed on deletion"),
    ("dek_version", "S1"),
    ("plus_tag", "S1", "", "default 'jobs' (D-04b)"),
    ("status", "S1", "", "active | disabled | pending_deletion"),
    ("auth_link_pending", "S1", "", "true while an identity link awaits user confirmation (T-103 S4)"),
    ("deleted_at", "S1"),
    ("last_active_at", "S1", "", "UTC day of the last authenticated request, written at most once a day (T-705)"),
    ("ai_consent", "S1", "", "granted | declined | null (never asked); the gateway refuses user calls unless granted at the current version (T-924)"),
    ("ai_consent_version", "S1", "", "version of the disclosure the answer was given to (packages/contracts ai-consent.generated.ts)"),
    ("ai_consent_at", "S1", "", "when the current answer was given; the history is ai_consent.* rows in audit_events"),
    ("created_at", "S1"), ("updated_at", "S1")],
    note="Contact fields are fill-plan inputs; tailoring prompts use placeholders, not values.")
table("user_settings", "Identity", "user", "T-101", KEEP, U(
    ("timezone", "S1"), ("locale", "S1"), ("notification_prefs", "S1", "", "jsonb"),
    ("quiet_hours", "S1"), ("default_autonomy", "S1", "", "manual | one_tap | auto; auto needs step-up MFA"),
    ("reply_address", "S1", "", "application | forwarding: the address forms get for employers' replies (T-1014); null is the plain one"),
    ("rejection_mail", "S1", "", "forward | summary: whether a rejection that is sure enough waits for the summary (T-1016)")))
table("onboarding_steps", "Identity", "user", "T-208", KEEP, U(
    ("step", "S1", "", "closed enum of onboarding steps"), ("outcome", "S1", "", "done | skipped"),
    ("completed_at", "S1")))
table("known_devices", "Identity", "user", "T-510", "400 days after last seen", U(
    ("device_hash", "S1", "H", "HMAC of the user id and the __Host-ap_device cookie id; never the id itself"),
    ("first_seen_at", "S1"), ("last_seen_at", "S1"),
    ("notified_at", "S1", "", "NULL while a new-device notice is held back by the hourly cap")),
    analytics=False, note="CO-21 new-device sign-in notice (TM-AUT-01, AB-15). No device label, IP or user agent.")
table("extension_pairings", "Identity", "user", "T-103", "90 days after revoke or expiry", U(
    ("token_hash", "S2", "H", "short-lived, audience 'extension'"),
    ("refresh_family_id", "S1", "", "refresh-token rotation family; reuse revokes the family"),
    ("pairing_id", "S1", "", "groups every refresh-token row of one paired device"),
    ("used_at", "S1", "", "set on rotation; a second presentation is reuse (TM-EXT-03)"),
    ("device_label", "S2"),
    ("installation_id", "S1", "", "random id of one extension install (T-726); links a user's own re-pairs, grants nothing"),
    ("audience", "S1", "", "extension | mobile (T-901)"), ("expires_at", "S1"), ("revoked_at", "S1"),
    ("device_public_jwk", "S2", "", "public P-256 JWK of the phone's hardware key (T-901 T2b); a stable device id, so S2; null for the extension"),
    ("device_key_thumbprint", "S2", "", "RFC 7638 thumbprint of device_public_jwk; keys the DPoP jti replay set"),
    ("platform", "S1", "", "ios | android, sent at phone pairing so the device list names the phone (T-931); the OS only. Client-asserted: display label only, never used for authorization, rate limits or push routing")))
table("consents", "Identity", "user", "T-210", "life of account + 3 years (legal proof), then deleted", U(
    ("purpose", "S1", "", "tos | privacy | gmail | voice_audio | llm_processing | agent_sending | auto_lane"),
    ("policy_version", "S1"), ("granted", "S1"), ("granted_at", "S1"), ("revoked_at", "S1"),
    ("source", "S1", "", "onboarding | settings | oauth"), ("ip_hash", "S2", "H")),
    note="Append-only (new row per change).")
