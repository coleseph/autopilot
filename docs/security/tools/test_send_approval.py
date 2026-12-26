"""T-955 test 6: a changed send approval text without a version bump fails the S8 check.
Run: python3 docs/security/tools/test_send_approval.py"""
import pathlib
import sys
import unittest
sys.dont_write_bytecode = True
sys.path.insert(0, str(pathlib.Path(__file__).resolve().parent))
import secdocs  # noqa: E402


def matches(d):
    """What check.py S8 asserts: the current version's recorded digest equals the rendered text's."""
    a = d["sap"]
    return a.SEND_APPROVAL_DIGESTS.get(a.SEND_APPROVAL_VERSION) == secdocs.send_approval_digest(d)


class SendApprovalVersion(unittest.TestCase):
    def test_the_committed_register_matches_its_version(self):
        self.assertTrue(matches(secdocs.load()))

    def test_changed_wording_without_a_bump_fails(self):
        d = secdocs.load()
        d["sap"].INTRO += " Also more."
        self.assertFalse(matches(d))

    def test_a_new_answer_group_without_a_bump_fails(self):
        d = secdocs.load()
        d["sap"].ANSWER_GROUPS.append(dict(key="other", default=False, label="Something else"))
        self.assertFalse(matches(d))

    def test_a_bump_with_its_digest_passes(self):
        d = secdocs.load()
        d["sap"].STOPPING += " Changed."
        d["sap"].SEND_APPROVAL_VERSION = 2
        d["sap"].SEND_APPROVAL_DIGESTS[2] = secdocs.send_approval_digest(d)
        self.assertTrue(matches(d))

    def test_the_generated_file_carries_the_version_and_digest(self):
        d = secdocs.load()
        text = secdocs.render_send_approval_ts(d)
        self.assertIn(f"SEND_APPROVAL_VERSION = {d['sap'].SEND_APPROVAL_VERSION};", text)
        self.assertIn(secdocs.send_approval_digest(d), text)

    def test_the_closed_groups_are_the_five_in_the_design(self):
        keys = [g["key"] for g in secdocs.send_approval_text(secdocs.load())["answerGroups"]]
        self.assertEqual(keys, ["contact", "history", "eligibility", "self_id", "consents"])


if __name__ == "__main__":
    unittest.main()
