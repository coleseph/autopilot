"""Self-tests for the subprocessor register and the lockfile vendor check (T-510 part 2).
Run: python3 docs/security/tools/test_subprocessors.py"""
import pathlib
import sys
import unittest
sys.dont_write_bytecode = True
sys.path.insert(0, str(pathlib.Path(__file__).resolve().parent))
import secdocs  # noqa: E402

LOCK = """lockfileVersion: '9.0'

packages:

  '@aws-sdk/client-kms@3.1.0':
    resolution: {integrity: x}

  stripe@17.0.0:
    resolution: {integrity: x}

  left-pad@1.0.0:
    resolution: {integrity: x}

snapshots:

  stripe@17.0.0: {}
"""


class VendorCheck(unittest.TestCase):
    def rows(self, drop=None):
        d = secdocs.load()
        return [r for r in d["sub"].SUBPROCESSORS if r["name"] != drop]

    def test_packages_parsed(self):
        self.assertEqual(secdocs.lockfile_packages(LOCK), {"@aws-sdk/client-kms", "stripe", "left-pad"})

    def test_all_vendors_covered(self):
        self.assertEqual(secdocs.vendor_gaps(LOCK, self.rows()), [])

    def test_stripe_without_a_row_fails(self):
        gaps = secdocs.vendor_gaps(LOCK, self.rows(drop="Stripe"))
        self.assertEqual(len(gaps), 1)
        self.assertIn("stripe", gaps[0])

    def test_scope_without_a_row_fails(self):
        self.assertTrue(secdocs.vendor_gaps(LOCK, self.rows(drop="Amazon Web Services")))

    def test_unknown_package_is_ignored(self):
        self.assertEqual(secdocs.vendor_gaps("\npackages:\n\n  left-pad@1.0.0:\n    x: y\n", []), [])

    def test_real_lockfile_is_covered(self):
        text = (secdocs.REPO / "pnpm-lock.yaml").read_text(encoding="utf-8")
        self.assertEqual(secdocs.vendor_gaps(text, self.rows()), [])


if __name__ == "__main__":
    unittest.main()
