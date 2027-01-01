"""Self-tests for the launch gate tool (T-510 design section 12). Run: python3 -m pytest docs/security/tools"""
import copy
import datetime as dt
import json
import pathlib
import sys
import tempfile
import types
import unittest

sys.dont_write_bytecode = True
sys.path.insert(0, str(pathlib.Path(__file__).resolve().parent))
import launch_gate as lg  # noqa: E402

AS_OF = dt.date(2027, 3, 1)
G11 = lg.G11_TEST


def green_register():
    return types.SimpleNamespace(
        AS_OF="2027-03-01",
        RTO_MINUTES=240,
        RPO_MINUTES=15,
        EVIDENCE={
            "V1.1.1": [{"kind": "test", "path": "a.test.ts", "name": "decodes once"}],
            "V2.1.1": [{"kind": "ci", "job": "unit"}],
            "V3.1.1": [{"kind": "doc", "path": "docs/x.md", "heading": "Validation rules"}],
            "V4.1.1": [{"kind": "provider", "provider": "AWS"}],
            "V5.1.1": [{"kind": "manual", "verifier": "o3", "on": "2027-02-01", "method": "header scan",
                        "result": "pass"}],
        },
        EXCEPTIONS=[],
        PROVIDERS={"AWS": {"report": "SOC 2 Type II", "periodEnd": "2026-09-30", "filedOn": "2027-01-10",
                           "objectKey": "providers/aws-soc2.pdf"}},
        PENTEST={"vendor": "Example Security", "reportFiledOn": "2027-02-10"},
        FINDINGS=[{"id": "PT-1", "severity": "high", "title": "IDOR", "status": "fixed", "fixPr": 301,
                   "retestedOn": "2027-02-20"}],
        TABLETOP_ON="2027-02-15",
        DRILLS=[{"on": "2027-02-20", "env": "staging", "rtoMinutes": 95, "rpoMinutes": 6,
                 "redeletedSecondRun": 0, "ledgerSource": "object_lock", "runner": "cole"}],
        THREAT_REVIEW={"TM-WEB-01": {"reviewedOn": "2027-02-01", "reviewer": "watchdog", "residual": "Low"},
                       "AB-01": {"reviewedOn": "2027-02-01", "reviewer": "watchdog", "residual": "Medium",
                                 "owner": "O3", "dueOn": "public-beta"}},
        TERMS={"board:greenhouse": {"decision": "allowed", "reviewedOn": "2027-01-20", "reviewer": "counsel"},
               "aggregator:adzuna": {"decision": "not_allowed", "reviewedOn": "2027-01-20", "reviewer": "counsel",
                                     "keptOffBy": "source_adzuna"}},
        CARRYOVERS=[{"id": "CO-1", "sourcePr": 113, "status": "done", "fixPr": 400, "summary": "undo"},
                    {"id": "CO-7", "sourcePr": None, "status": "superseded", "by": "G4", "summary": "policy"}],
    )


MAPPED = ["V1.1.1", "V2.1.1", "V3.1.1", "V4.1.1", "V5.1.1"]
THREATS = {"TM-WEB-01", "AB-01"}


class GateTest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        root = pathlib.Path(self.tmp.name)
        self.root = root

        def w(rel, text):
            p = root / rel
            p.parent.mkdir(parents=True, exist_ok=True)
            p.write_text(text, encoding="utf-8")

        w("a.test.ts", "it('decodes once', () => {})")
        w(".github/workflows/ci.yml", "name: ci\non: push\njobs:\n  unit:\n    runs-on: x\n  lint:\n    runs-on: x\n")
        w("docs/x.md", "# Doc\n\n## Validation rules\n")
        w("docs/legal/review.json", json.dumps({"documents": {
            n: {"counselReviewedOn": "2027-01-15"} for n in ("privacy-policy", "terms-of-service",
                                                             "state-privacy-notices")}}))
        w("docs/legal/subprocessors.md", "# Subprocessors\n")
        w("docs/runbooks/incident-response.md", "".join(f"## {s}\n\ntext\n\n" for s in lg.IR_SECTIONS))
        w("docs/security/casa/status.json", json.dumps({"gmailOffered": True, "letterOfValidationOn": "2027-02-01",
                                                       "restrictedScopeApprovedOn": "2027-02-05",
                                                       "addendumAnswerRecordedOn": "2027-02-05"}))
        w("infra/test/policy.test.ts", f"it('{G11}', () => {{}})")
        w("infra/test/services.test.ts", f"it('{lg.G11_SERVICES_TEST}', () => {{}})")
        w("packages/sources/src/ats/greenhouse.ts", "export {}")
        w("packages/sources/src/ats/common.ts", "export {}")
        w("packages/sources/src/aggregators/gated.ts", "export const ADZUNA_SOURCE_KEY = 'adzuna';")

    def tearDown(self):
        self.tmp.cleanup()

    def run_gate(self, reg, as_of=AS_OF):
        res = lg.evaluate(reg, lg.Ctx(self.root), as_of, na=[], threat_ids=THREATS, mapped=MAPPED)
        _md, js = lg.report(reg, res, as_of)
        return res, json.loads(js)

    def blocking(self, data, gate):
        return [b for b in data["blocking"] if b.startswith(gate + ":")]

    # T-940: the mobile-only carve-out from G8 holds only while mobile pairing is provably off.
    def mobile_root(self):
        for rel, line in lg.MOBILE_PAIRING_DEFAULTS.items():
            p = self.root / rel
            p.parent.mkdir(parents=True, exist_ok=True)
            p.write_text(line + "\n", encoding="utf-8")

    def run_mobile(self, reg):
        res = lg.evaluate(reg, lg.Ctx(self.root), AS_OF, na=[], threat_ids=THREATS | {"TM-APP-01"}, mapped=MAPPED,
                          mobile_rows={"TM-APP-01"})
        _md, js = lg.report(reg, res, AS_OF)
        return res, json.loads(js)

    def test_mobile_rows_left_to_t943_while_pairing_is_off(self):
        self.mobile_root()
        res, data = self.run_mobile(green_register())
        self.assertFalse(self.blocking(data, "G8"))
        self.assertIn("left to the mobile launch gate (T-943)", res["G8"]["detail"])

    def test_mobile_rows_count_once_infra_sets_redirect_uris(self):
        self.mobile_root()
        p = self.root / "infra/src/constructs/service-env.ts"
        p.parent.mkdir(parents=True, exist_ok=True)
        p.write_text("const env = { MOBILE_REDIRECT_URIS: 'https://app.example/m' };\n", encoding="utf-8")
        res, data = self.run_mobile(green_register())
        self.assertIn("G8: 1 threat(s) or abuse case(s) not re-reviewed", data["blocking"])
        self.assertIn("infra/src/constructs/service-env.ts", res["G8"]["detail"])

    def test_forwarding_the_context_value_alone_keeps_pairing_off(self):
        self.mobile_root()
        p = self.root / "infra/src/constructs/service-env.ts"
        p.parent.mkdir(parents=True, exist_ok=True)
        p.write_text("  ...(services.mobileRedirectUris === undefined\n    ? {}\n"
                     "    : { MOBILE_REDIRECT_URIS: services.mobileRedirectUris }),\n", encoding="utf-8")
        (self.root / "infra/src/config.ts").write_text(
            "mobileRedirectUris: lookup(`${name}MobileRedirectUris`),\n", encoding="utf-8")
        (self.root / "infra/cdk.json").write_text('{ "context": { "prodMobileRedirectUris": "none" } }\n',
                                                  encoding="utf-8")
        self.assertEqual(lg.mobile_pairing_on(lg.Ctx(self.root)), [])

    def test_mobile_rows_count_once_a_context_value_turns_pairing_on(self):
        self.mobile_root()
        (self.root / "infra/cdk.json").write_text(
            '{ "context": { "prodMobileRedirectUris": "https://app.example/m/callback" } }\n', encoding="utf-8")
        res, data = self.run_mobile(green_register())
        self.assertTrue(self.blocking(data, "G8"))
        self.assertIn("infra/cdk.json gives the MobileRedirectUris context", res["G8"]["detail"])
        (self.root / ".github/workflows/deploy.yml").write_text(
            "run: cdk deploy -c stagingMobileRedirectUris=https://x/m/callback\n", encoding="utf-8")
        reasons = lg.mobile_pairing_on(lg.Ctx(self.root))
        self.assertIn(".github/workflows/deploy.yml gives the MobileRedirectUris context a value other than none",
                      reasons)

    def test_mobile_rows_count_once_a_deploy_workflow_sets_them(self):
        self.mobile_root()
        (self.root / ".github/workflows/deploy.yml").write_text("env:\n  MOBILE_REDIRECT_URIS: x\n", encoding="utf-8")
        self.assertTrue(self.blocking(self.run_mobile(green_register())[1], "G8"))

    def test_a_workflow_line_that_fixes_the_value_to_none_keeps_pairing_off(self):
        self.mobile_root()
        wf = self.root / ".github/workflows/deploy.yml"
        wf.write_text("      CDK_PROD_MOBILE_REDIRECT_URIS: none\n", encoding="utf-8")
        self.assertEqual(lg.mobile_pairing_on(lg.Ctx(self.root)), [])
        for value in ("${{ vars.AWS_PROD_MOBILE_REDIRECT_URIS }}", "https://x/m/callback", "none https://x", "nonexistent"):
            wf.write_text(f"      CDK_PROD_MOBILE_REDIRECT_URIS: {value}\n", encoding="utf-8")
            self.assertTrue(lg.mobile_pairing_on(lg.Ctx(self.root)), value)

    def test_mobile_rows_count_once_the_api_default_changes(self):
        self.mobile_root()
        (self.root / "apps/api/src/compose.ts").write_text("mobileRedirectUris: ['https://x'],\n", encoding="utf-8")
        self.assertTrue(self.blocking(self.run_mobile(green_register())[1], "G8"))

    def test_infra_tests_and_node_modules_do_not_count(self):
        self.mobile_root()
        for rel in ("infra/test/env.test.ts", "infra/node_modules/x/index.js"):
            p = self.root / rel
            p.parent.mkdir(parents=True, exist_ok=True)
            p.write_text("MOBILE_REDIRECT_URIS\n", encoding="utf-8")
        self.assertEqual(lg.mobile_pairing_on(lg.Ctx(self.root)), [])

    def test_real_repo_has_mobile_pairing_off(self):
        self.assertEqual(lg.mobile_pairing_on(lg.Ctx(lg.secdocs.REPO)), [])

    def test_all_green_is_go(self):
        _res, data = self.run_gate(green_register())
        self.assertEqual(data["blocking"], [])
        self.assertTrue(data["go"])

    def test_shape_of_green_register_is_valid(self):
        self.assertEqual(lg.shape_errors(green_register(), set(MAPPED), set(), THREATS), [])

    def test_unresolvable_test_reference_fails_g1(self):
        reg = green_register()
        reg.EVIDENCE["V1.1.1"] = [{"kind": "test", "path": "a.test.ts", "name": "renamed test"}]
        _res, data = self.run_gate(reg)
        self.assertFalse(data["go"])
        self.assertTrue(any("V1.1.1" in b for b in self.blocking(data, "G1")))

    def test_test_evidence_must_name_a_test_title(self):
        (self.root / "a.test.ts").write_text("// decodes once\nit('other', () => {})", encoding="utf-8")
        _res, data = self.run_gate(green_register())
        self.assertTrue(any("V1.1.1" in b for b in self.blocking(data, "G1")))
        (self.root / "a.test.ts").write_text("it.each([1])(\n  'decodes once per %s', () => {})", encoding="utf-8")
        self.assertFalse(self.blocking(self.run_gate(green_register())[1], "G1"))

    def test_every_evidence_pointer_must_resolve(self):
        # A stale pointer next to a good one still fails: a split or renamed test file must be followed.
        reg = green_register()
        reg.EVIDENCE["V2.1.1"].append({"kind": "test", "path": "gone.test.ts", "name": "moved away"})
        self.assertTrue(any("V2.1.1" in b for b in self.blocking(self.run_gate(reg)[1], "G1")))

    def test_unfiled_provider_beside_a_resolving_test_still_counts(self):
        reg = green_register()
        reg.EVIDENCE["V1.1.1"].append({"kind": "provider", "provider": "NotFiled"})
        self.assertFalse(self.blocking(self.run_gate(reg)[1], "G1"))

    def test_titles_after_each_with_nested_calls(self):
        src = "it.each(stacks.map((s) => [s.stackName, s] as const))(\n  '%s identity policies list exact actions',\n"
        self.assertEqual(lg.test_titles(src), ["%s identity policies list exact actions"])
        self.assertEqual(lg.test_titles("describe.each([[1, (2)]])('a %s', () => {}); it(`b`, f)"), ["a %s", "b"])

    def test_missing_ci_job_fails_g1(self):
        reg = green_register()
        reg.EVIDENCE["V2.1.1"] = [{"kind": "ci", "job": "nonexistent"}]
        self.assertFalse(self.run_gate(reg)[1]["go"])

    def test_stale_manual_check_fails(self):
        reg = green_register()
        reg.EVIDENCE["V5.1.1"][0]["on"] = "2026-11-01"  # 120 days before AS_OF
        self.assertTrue(self.blocking(self.run_gate(reg)[1], "G1"))

    def test_pending_requirement_fails(self):
        reg = green_register()
        del reg.EVIDENCE["V3.1.1"]
        self.assertIn("G1: 1 requirement(s) without evidence", self.run_gate(reg)[1]["blocking"])

    def exception(self, **over):
        x = {"id": "EX-1", "scope": "V3.1.1", "reason": "r", "compensatingControl": "c", "risk": "low",
             "signedBy": "cole", "signedOn": "2027-02-01", "expiresOn": "2027-06-01", "trackingItem": "T-110",
             "approvalLink": "https://example.test/thread"}
        x.update(over)
        return x

    def test_valid_exception_counts_as_evidence(self):
        reg = green_register()
        reg.EXCEPTIONS = [self.exception()]
        reg.EVIDENCE["V3.1.1"] = [{"kind": "exception", "id": "EX-1"}]
        self.assertTrue(self.run_gate(reg)[1]["go"])

    def test_exception_rules(self):
        for over, why in (({"signedBy": "watchdog"}, "not signed by cole"),
                          ({"risk": "high"}, "risk must be low or medium"),
                          ({"expiresOn": "2027-09-01"}, "longer than 180 days"),
                          ({"signedOn": "2026-10-01", "expiresOn": "2027-02-01"}, "expired")):
            self.assertEqual(lg.exception_problem(self.exception(**over), AS_OF), why)
            reg = green_register()
            reg.EXCEPTIONS = [self.exception(**over)]
            reg.EVIDENCE["V3.1.1"] = [{"kind": "exception", "id": "EX-1"}]
            self.assertFalse(self.run_gate(reg)[1]["go"], why)

    def test_gate_level_exception_turns_gate_excepted_not_silent(self):
        reg = green_register()
        reg.TABLETOP_ON = None
        reg.EXCEPTIONS = [self.exception(scope="G6")]
        res, data = self.run_gate(reg)
        self.assertTrue(res["G6"]["excepted"])
        self.assertTrue(data["go"])
        md, _ = lg.report(reg, res, AS_OF)
        self.assertIn("| G6 | Incident response runbook and tabletop | excepted |", md)

    def test_high_finding_needs_merged_fix_and_retest(self):
        for over in ({"status": "open"}, {"fixPr": None}, {"retestedOn": None}):
            reg = green_register()
            reg.FINDINGS[0].update(over)
            self.assertTrue(self.blocking(self.run_gate(reg)[1], "G3"), over)

    def test_medium_finding_needs_fix_or_exception(self):
        reg = green_register()
        reg.FINDINGS.append({"id": "PT-2", "severity": "medium", "title": "x", "status": "open"})
        self.assertTrue(self.blocking(self.run_gate(reg)[1], "G3"))
        reg.EXCEPTIONS = [self.exception(scope="PT-2")]
        self.assertFalse(self.blocking(self.run_gate(reg)[1], "G3"))

    def test_drill_rules(self):
        for over in ({"rtoMinutes": 300}, {"rpoMinutes": 20}, {"redeletedSecondRun": 1},
                     {"ledgerSource": "deletion_requests"}, {"env": "prod"}, {"on": "2027-01-01"}):
            reg = green_register()
            reg.DRILLS[0].update(over)
            self.assertTrue(self.blocking(self.run_gate(reg)[1], "G7"), over)

    def test_provider_report_older_than_a_year_fails(self):
        reg = green_register()
        reg.PROVIDERS["AWS"]["periodEnd"] = "2025-12-31"
        self.assertTrue(self.blocking(self.run_gate(reg)[1], "G2"))

    def test_source_in_code_without_terms_row_fails(self):
        (self.root / "packages/sources/src/ats/workable.ts").write_text("export {}", encoding="utf-8")
        data = self.run_gate(green_register())[1]
        self.assertIn("G9: board:workable: no terms review", data["blocking"])

    def test_not_allowed_source_must_be_kept_off(self):
        reg = green_register()
        del reg.TERMS["aggregator:adzuna"]["keptOffBy"]
        self.assertTrue(self.blocking(self.run_gate(reg)[1], "G9"))

    def test_high_residual_needs_owner_and_date(self):
        reg = green_register()
        reg.THREAT_REVIEW["AB-01"]["residual"] = "High"
        del reg.THREAT_REVIEW["AB-01"]["owner"], reg.THREAT_REVIEW["AB-01"]["dueOn"]
        self.assertTrue(self.blocking(self.run_gate(reg)[1], "G8"))
        reg.THREAT_REVIEW["AB-01"].update(owner="O3", dueOn="2027-04-01")
        self.assertFalse(self.blocking(self.run_gate(reg)[1], "G8"))

    def test_medium_residual_needs_owner_and_date_or_milestone(self):
        reg = green_register()
        del reg.THREAT_REVIEW["AB-01"]["owner"], reg.THREAT_REVIEW["AB-01"]["dueOn"]
        self.assertTrue(self.blocking(self.run_gate(reg)[1], "G8"))
        reg.THREAT_REVIEW["AB-01"].update(owner="O3")
        self.assertTrue(self.blocking(self.run_gate(reg)[1], "G8"))
        reg.THREAT_REVIEW["AB-01"].update(dueOn="public-beta")
        self.assertFalse(self.blocking(self.run_gate(reg)[1], "G8"))

    def test_due_on_must_be_a_date_or_a_known_milestone(self):
        reg = green_register()
        reg.THREAT_REVIEW["AB-01"].update(residual="Medium", owner="O3", dueOn="someday")
        errs = "\n".join(lg.shape_errors(reg, set(MAPPED), {"V8.8.8"}, THREATS))
        self.assertIn("AB-01: dueOn must be an ISO date or one of", errs)
        reg.THREAT_REVIEW["AB-01"].update(residual="Severe", dueOn="2027-04-01")
        errs = "\n".join(lg.shape_errors(reg, set(MAPPED), {"V8.8.8"}, THREATS))
        self.assertIn("AB-01: residual must be Low, Medium or High", errs)
        self.assertNotIn("dueOn must be", errs)

    def test_threat_review_shape(self):
        reg = green_register()
        reg.THREAT_REVIEW["AB-01"] = {"reviewedOn": "1 Feb", "reviewer": "watchdog", "residual": "Meh"}
        errs = lg.shape_errors(reg, set(MAPPED), set(), THREATS)
        self.assertTrue(any("residual must be" in e for e in errs))
        self.assertTrue(any("YYYY-MM-DD" in e for e in errs))

    def test_g8_cited_tests_must_resolve(self):
        reg = green_register()
        row = reg.THREAT_REVIEW["TM-WEB-01"]
        row["evidence"] = ["#1 a.test.ts is not a repo path, so it is prose",
                           "docs/x.md 'Validation rules' and 'Doc', ok; docs/x.md 'Valid ... rules'"]
        self.assertFalse(self.blocking(self.run_gate(reg)[1], "G8"))
        row["evidence"].append("moved: docs/gone.test.ts 'decodes once'")
        row["evidence"].append("renamed: docs/x.md 'Validation rulez', 'rules ... Valid'")
        g8 = "\n".join(self.blocking(self.run_gate(reg)[1], "G8"))
        self.assertIn("TM-WEB-01: docs/gone.test.ts not found", g8)
        self.assertIn("has no test 'Validation rulez'", g8)
        self.assertIn("has no test 'rules ... Valid'", g8)

    def test_g8_report_counts_residuals(self):
        md, _js = lg.report(green_register(), self.run_gate(green_register())[0], AS_OF)
        self.assertIn("Residuals: 0 High, 1 Medium, 1 Low.", md)
        self.assertIn("holds trivially while there are no High rows", md)

    def test_missing_services_test_blocks_g11(self):
        (self.root / "infra/test/services.test.ts").write_text("", encoding="utf-8")
        data = self.run_gate(green_register())[1]
        self.assertTrue(self.blocking(data, "G11"))

    def test_open_carryover_and_missing_g11_test_block(self):
        reg = green_register()
        reg.CARRYOVERS[0]["status"] = "open"
        (self.root / "infra/test/policy.test.ts").write_text("", encoding="utf-8")
        data = self.run_gate(reg)[1]
        self.assertTrue(self.blocking(data, "G12"))
        self.assertTrue(self.blocking(data, "G11"))

    def test_casa_and_legal_and_incident_runbook(self):
        (self.root / "docs/security/casa/status.json").write_text("{}", encoding="utf-8")
        (self.root / "docs/legal/review.json").write_text('{"documents": {}}', encoding="utf-8")
        (self.root / "docs/runbooks/incident-response.md").write_text("## Severity\n", encoding="utf-8")
        data = self.run_gate(green_register())[1]
        for g in ("G10", "G4", "G6"):
            self.assertTrue(self.blocking(data, g), g)

    def casa(self, **kw):
        (self.root / "docs/security/casa/status.json").write_text(json.dumps(kw), encoding="utf-8")
        return self.run_gate(green_register())[1]

    def test_t1018_ac1_gmail_off_passes_without_a_letter_and_on_fails_without_one(self):
        """T-1018 AC 1: the gate passes without a Letter of Validation when Gmail is off, fails when it is on."""
        self.assertFalse(self.blocking(self.casa(gmailOffered=False), "G10"))
        # ... and fails when it is on without one, or without the answer on Google's AI addendum (question 39).
        self.assertTrue(self.blocking(self.casa(gmailOffered=True), "G10"))
        self.assertTrue(self.blocking(self.casa(gmailOffered=True, restrictedScopeApprovedOn="2027-02-05"), "G10"))
        self.assertTrue(self.blocking(self.casa(gmailOffered=True, letterOfValidationOn="2027-02-01",
                                                restrictedScopeApprovedOn="2027-02-05"), "G10"))
        self.assertFalse(self.blocking(self.casa(gmailOffered=True, letterOfValidationOn="2027-02-01",
                                                 restrictedScopeApprovedOn="2027-02-05",
                                                 addendumAnswerRecordedOn="2027-02-05"), "G10"))
        # A file that does not say fails closed.
        self.assertTrue(self.blocking(self.casa(letterOfValidationOn="2027-02-01"), "G10"))

    def test_runbook_gap_needs_an_open_carry_over(self):
        ir = self.root / "docs/runbooks/incident-response.md"
        base = ir.read_text(encoding="utf-8")
        ir.write_text(base + "| Extension | **gap**: minimum version (CO-1) |\n", encoding="utf-8")
        reg = green_register()
        self.assertTrue(self.blocking(self.run_gate(reg)[1], "G6"))  # CO-1 is done: stale gap
        reg.CARRYOVERS[0]["status"] = "open"
        self.assertFalse(self.blocking(self.run_gate(reg)[1], "G6"))
        ir.write_text(base + "| Extension | **gap**: minimum version |\n", encoding="utf-8")
        self.assertTrue(self.blocking(self.run_gate(green_register())[1], "G6"))  # untracked gap

    def test_shape_errors(self):
        reg = green_register()
        reg.EVIDENCE["V9.9.9"] = [{"kind": "test", "path": "a", "name": "b"}]
        reg.EVIDENCE["V1.1.1"] = [{"kind": "vibes"}]
        reg.CARRYOVERS.append({"id": "CO-9", "status": "superseded", "summary": "x"})
        reg.CARRYOVERS.append({"id": "CO-10", "status": "open", "summary": "y", "dueOn": "soon"})
        reg.THREAT_REVIEW["TM-NOPE-01"] = {}
        errs = lg.shape_errors(reg, set(MAPPED), {"V8.8.8"}, THREATS)
        joined = "\n".join(errs)
        for needle in ("V9.9.9: not an ASVS", "unknown kind 'vibes'", "CO-9: superseded needs",
                       "TM-NOPE-01: unknown", "CO-10: dueOn must be"):
            self.assertIn(needle, joined)

    def test_report_is_deterministic(self):
        reg = green_register()
        a = self.run_gate(copy.deepcopy(reg))[1]
        b = self.run_gate(copy.deepcopy(reg))[1]
        self.assertEqual(a, b)


if __name__ == "__main__":
    unittest.main()

