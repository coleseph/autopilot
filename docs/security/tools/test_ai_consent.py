"""T-924 test 5: a changed AI disclosure without a version bump fails the S7 check.
Run: python3 docs/security/tools/test_ai_consent.py"""
import pathlib
import sys
import unittest
sys.dont_write_bytecode = True
sys.path.insert(0, str(pathlib.Path(__file__).resolve().parent))
import secdocs  # noqa: E402


def matches(d):
    """What check.py S7 asserts: the current version's recorded digest equals the rendered disclosure's."""
    a = d["aic"]
    return a.AI_CONSENT_DIGESTS.get(a.AI_CONSENT_VERSION) == secdocs.ai_disclosure_digest(d)


class AiConsentVersion(unittest.TestCase):
    def test_the_committed_register_matches_its_version(self):
        self.assertTrue(matches(secdocs.load()))

    def test_every_ai_provider_row_is_in_the_disclosure(self):
        d = secdocs.load()
        names = [p["name"] for p in secdocs.ai_disclosure(d)["providers"]]
        self.assertEqual(names, ["Amazon Transcribe", "Anthropic", "Voyage AI"])

    def test_a_changed_ai_row_without_a_bump_fails(self):
        d = secdocs.load()
        row = next(r for r in d["sub"].SUBPROCESSORS if r.get("ai") and r["ai"]["provider"] == "Anthropic")
        row["ai"]["does"] += " and more"
        self.assertFalse(matches(d))

    def test_a_new_ai_vendor_without_a_bump_fails(self):
        d = secdocs.load()
        row = next(r for r in d["sub"].SUBPROCESSORS if not r.get("ai"))
        row["ai"] = dict(provider="New Vendor", does="does something with your data")
        self.assertFalse(matches(d))

    def test_a_changed_sent_list_without_a_bump_fails(self):
        d = secdocs.load()
        d["aic"].SENT.append("Something new.")
        self.assertFalse(matches(d))

    def test_a_bump_with_its_digest_passes(self):
        d = secdocs.load()
        d["aic"].SENT.append("Something new.")
        d["aic"].AI_CONSENT_VERSION = 2
        d["aic"].AI_CONSENT_DIGESTS[2] = secdocs.ai_disclosure_digest(d)
        self.assertTrue(matches(d))

    def test_the_generated_file_carries_the_version_and_digest(self):
        d = secdocs.load()
        text = secdocs.render_ai_consent_ts(d)
        self.assertIn(f"AI_CONSENT_VERSION = {d['aic'].AI_CONSENT_VERSION};", text)
        self.assertIn(secdocs.ai_disclosure_digest(d), text)


if __name__ == "__main__":
    unittest.main()
