"""Self-tests for the mobile part of the security register (T-940).
Run: python3 -m pytest docs/security/tools/test_register_mobile.py"""
import pathlib
import sys
import types
import unittest

sys.dont_write_bytecode = True
HERE = pathlib.Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))
import secdocs  # noqa: E402


def thr(threats, abuse=()):
    return types.SimpleNamespace(THREATS=list(threats), ABUSE=list(abuse))


def row(tid, owners):
    return (tid, "APP", "TB12", "S", "threat", "control", owners, "Low")


class LoadsBothPlans(unittest.TestCase):
    def test_mobile_items_are_owners(self):
        d = secdocs.load()
        self.assertIn("T-940", d["items"])
        self.assertIn("T-101", d["items"])
        self.assertIn("T-940", d["mobile"])
        self.assertNotIn("T-101", d["mobile"])

    def test_every_mobile_threat_has_a_mobile_owner_and_none_is_high(self):
        d = secdocs.load()
        for t in d["thr"].THREATS:
            if t[1] in ("APP", "PSH", "MRL"):
                self.assertTrue(any(i in d["mobile"] for i in t[6]), t[0])
                self.assertNotEqual(t[7], "High", t[0])


class MobileGated(unittest.TestCase):
    MOBILE = {"T-901", "T-911"}

    def test_only_rows_owned_wholly_by_mobile_items(self):
        t = thr([row("TM-A", ["T-911"]), row("TM-B", ["T-911", "T-103"]), row("TM-C", ["T-103"])],
                [("AB-1", "n", "a", "s", "c", ["T-901"], "sig"), ("AB-2", "n", "a", "s", "c", ["T-103"], "sig")])
        self.assertEqual(secdocs.mobile_gated(t, self.MOBILE), {"TM-A", "AB-1"})

    def test_a_row_with_no_owner_is_not_exempt(self):
        self.assertEqual(secdocs.mobile_gated(thr([row("TM-A", [])]), self.MOBILE), set())

    def test_real_register_keeps_web_rows_in_g8(self):
        d = secdocs.load()
        gated = secdocs.mobile_gated(d["thr"], d["mobile"])
        self.assertIn("TM-APP-04", gated)
        self.assertIn("AB-20", gated)
        self.assertNotIn("TM-AUT-01", gated)
        self.assertNotIn("AB-01", gated)


class MasvsMap(unittest.TestCase):
    def test_vendored_list_has_all_24_controls(self):
        ids = [r["control_id"] for r in secdocs.masvs_controls()]
        self.assertEqual(len(ids), 24)
        self.assertEqual(len(set(ids)), 24)
        self.assertIn("MASVS-PRIVACY-4", ids)

    def test_every_control_is_mapped_or_na(self):
        m = secdocs.load()["masvs"].MASVS
        for r in secdocs.masvs_controls():
            e = m[r["control_id"]]
            self.assertTrue(("na" in e and e["na"]) or (e.get("items") and e.get("control")), r["control_id"])

    def problems(self, mmap):
        return secdocs.masvs_problems(mmap, ["MASVS-CODE-1", "MASVS-CODE-2"], {"T-914": {}})

    def test_good_map_has_no_problems(self):
        self.assertEqual(self.problems({"MASVS-CODE-1": dict(na="out at launch"),
                                        "MASVS-CODE-2": dict(items=["T-914"], control="min version")}), [])

    def test_missing_control_fails(self):
        self.assertEqual(self.problems({"MASVS-CODE-2": dict(items=["T-914"], control="x")}),
                         ["MASVS MASVS-CODE-1: not mapped and not N/A"])

    def test_unknown_item_unknown_key_and_unknown_control_fail(self):
        p = self.problems({"MASVS-CODE-1": dict(items=["T-999"], control="x", owner="me"),
                           "MASVS-CODE-2": dict(na="x"), "MASVS-CODE-9": dict(na="x")})
        self.assertIn("MASVS MASVS-CODE-1: item T-999 not in roadmap", p)
        self.assertIn("MASVS MASVS-CODE-1: unknown keys ['owner']", p)
        self.assertIn("MASVS key MASVS-CODE-9 matches no control", p)

    def test_na_needs_a_reason_and_nothing_else(self):
        p = self.problems({"MASVS-CODE-1": dict(na=""), "MASVS-CODE-2": dict(na="x", items=["T-914"])})
        self.assertEqual(len(p), 2)

    def test_mapped_needs_items_control_and_real_evidence(self):
        p = self.problems({"MASVS-CODE-1": dict(items=[], control=""),
                           "MASVS-CODE-2": dict(items=["T-914"], control="x", evidence=["docs/nope.md"])})
        self.assertIn("MASVS MASVS-CODE-1: needs items and a control", p)
        self.assertIn("MASVS MASVS-CODE-2: evidence docs/nope.md does not exist", p)

    def test_real_map_has_no_problems(self):
        d = secdocs.load()
        ids = [r["control_id"] for r in secdocs.masvs_controls()]
        self.assertEqual(secdocs.masvs_problems(d["masvs"].MASVS, ids, d["items"]), [])


class PushVendors(unittest.TestCase):
    LOCK = "lockfileVersion: '9.0'\n\npackages:\n\n  firebase-admin@13.0.0:\n    resolution: {integrity: x}\n\nsnapshots:\n"

    def test_apns_and_fcm_rows_exist_with_no_sdk(self):
        rows = {r["name"]: r for r in secdocs.load()["sub"].SUBPROCESSORS}
        for name in ("Apple (Push Notification service)", "Google (Firebase Cloud Messaging)"):
            self.assertEqual(rows[name]["sdkPackages"], [])
            self.assertTrue(rows[name]["sdkNone"])

    def test_a_firebase_sdk_in_the_lockfile_fails(self):
        gaps = secdocs.vendor_gaps(self.LOCK, secdocs.load()["sub"].SUBPROCESSORS)
        self.assertEqual(gaps, ["firebase-admin is not in the sdkPackages of Google (Firebase Cloud Messaging)"])


if __name__ == "__main__":
    unittest.main()
