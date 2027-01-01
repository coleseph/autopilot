-- T-836 part 1b (docs/design/T-835.md 3.2): a claim gets a `side`. A university that also hires needs
-- two organisations on one domain: the career centre (`campus`, organisation kind `school`) and the HR
-- team (`hiring`, kind `employer`). Uniqueness of a verified claim and of an open dispute is per
-- domain and side. The two organisations share nothing: a campus claim never passes
-- requireOrgKind('employer'), and dns and file stay the only way to a hiring claim.
ALTER TABLE "employer_domain_claims" ADD COLUMN "side" text DEFAULT 'hiring' NOT NULL;--> statement-breakpoint
ALTER TABLE "employer_verification_disputes" ADD COLUMN "side" text DEFAULT 'hiring' NOT NULL;--> statement-breakpoint
ALTER TABLE "employer_domain_claims" ADD CONSTRAINT "employer_domain_claims_side_ck" CHECK ("side" IN ('hiring', 'campus'));--> statement-breakpoint
ALTER TABLE "employer_verification_disputes" ADD CONSTRAINT "employer_verification_disputes_side_ck" CHECK ("side" IN ('hiring', 'campus'));--> statement-breakpoint
ALTER TABLE "employer_domain_claims" DROP CONSTRAINT "employer_domain_claims_method_ck";--> statement-breakpoint
ALTER TABLE "employer_domain_claims" ADD CONSTRAINT "employer_domain_claims_method_ck" CHECK ("method" IN ('dns', 'file', 'school_contact') AND (("side" = 'hiring' AND "method" IN ('dns', 'file')) OR ("side" = 'campus' AND "method" = 'school_contact')));--> statement-breakpoint
CREATE UNIQUE INDEX "employer_domain_claims_verified_side_key" ON "employer_domain_claims" USING btree ("domain", "side") WHERE status = 'verified';--> statement-breakpoint
-- @contract drop-unique employer_domain_claims.employer_domain_claims_verified_key released-in f75a48b1bdc37c8d9ad718a9de2b90b7136215af
DROP INDEX "employer_domain_claims_verified_key";--> statement-breakpoint
CREATE UNIQUE INDEX "employer_verification_disputes_open_side_key" ON "employer_verification_disputes" USING btree ("domain", "side") WHERE status = 'open';--> statement-breakpoint
-- @contract drop-unique employer_verification_disputes.employer_verification_disputes_open_key released-in f75a48b1bdc37c8d9ad718a9de2b90b7136215af
DROP INDEX "employer_verification_disputes_open_key";--> statement-breakpoint
GRANT SELECT ("side") ON "employer_domain_claims" TO autopilot_employer;--> statement-breakpoint
-- The side is the kind of the organisation, set by this trigger (it runs as the inserting role, so it needs
-- no definer rights) and never by the caller. A student organisation has
-- no domain claim (it holds an affiliation to a school), and the claim methods follow the side.
CREATE FUNCTION app_claim_set_side() RETURNS trigger
  LANGUAGE plpgsql VOLATILE
  SET search_path = pg_catalog, public
AS $$
DECLARE v_kind text;
BEGIN
  SELECT o.kind INTO v_kind FROM employer_orgs o WHERE o.id = NEW.org_id;
  IF v_kind = 'employer' THEN NEW.side := 'hiring';
  ELSIF v_kind = 'school' THEN NEW.side := 'campus';
  ELSE RAISE EXCEPTION 'this kind of organisation holds no domain claim' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;
--> statement-breakpoint
CREATE TRIGGER "employer_domain_claims_set_side" BEFORE INSERT ON "employer_domain_claims" FOR EACH ROW EXECUTE FUNCTION app_claim_set_side();--> statement-breakpoint
COMMENT ON COLUMN "employer_domain_claims"."side" IS 'class=S1 flags=';--> statement-breakpoint
COMMENT ON COLUMN "employer_verification_disputes"."side" IS 'class=S1 flags=';
