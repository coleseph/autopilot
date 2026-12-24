-- T-901 (docs/design/T-901.md T2b, T3): mobile pairings live in extension_pairings with
-- audience 'mobile', and their refresh tokens are bound to a non-exportable P-256 key on the
-- phone. The key's public JWK and its RFC 7638 thumbprint are stored on every row of the pairing.
-- Expand-only: two nullable columns, plus two checks: a row has both key columns exactly when it
-- is a mobile row (extension rows keep them null), and a stored JWK never holds a private `d`. A public key is not a secret, but it is a stable device identifier, so both columns
-- are S2: redacted in logs and not readable by autopilot_analytics. They keep the table's
-- existing RLS policy and grants.
ALTER TABLE "extension_pairings" ADD COLUMN "device_public_jwk" jsonb;
--> statement-breakpoint
ALTER TABLE "extension_pairings" ADD COLUMN "device_key_thumbprint" text;
--> statement-breakpoint
ALTER TABLE "extension_pairings" ADD CONSTRAINT "extension_pairings_mobile_key_ck" CHECK (("extension_pairings"."audience" = 'mobile') = ("extension_pairings"."device_public_jwk" IS NOT NULL AND "extension_pairings"."device_key_thumbprint" IS NOT NULL));
--> statement-breakpoint
ALTER TABLE "extension_pairings" ADD CONSTRAINT "extension_pairings_public_jwk_ck" CHECK ("extension_pairings"."device_public_jwk" IS NULL OR NOT ("extension_pairings"."device_public_jwk" ? 'd'));
--> statement-breakpoint
COMMENT ON COLUMN "extension_pairings"."device_public_jwk" IS 'class=S2 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "extension_pairings"."device_key_thumbprint" IS 'class=S2 flags=';
