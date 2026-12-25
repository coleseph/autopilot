"""T-926: the CASA pack names the phone's Gmail entry point.
Run: python3 -m pytest tools/plan/test_casa_mobile.py"""
import pathlib
import re
import sys
import unittest
sys.dont_write_bytecode = True
CASA = pathlib.Path(__file__).resolve().parents[2] / "docs/security/casa"


def text(name):
    return (CASA / name).read_text()


class CasaMobileEntryPoint(unittest.TestCase):
    def test_pack_covers_the_phone_entry_point(self):
        """T-926 AC 4: docs/security/casa covers the mobile entry point."""
        flows, controls = text("data-flows.md"), text("controls.md")
        self.assertIn("## The phone entry point (T-926)", flows)
        self.assertIn("return nonce", flows)
        self.assertIn("## 4. The phone entry point (T-926)", controls)
        for binding in ("Flow cookie", "Pairing and PKCE verifier", "Return nonce", "forwarded-link"):
            self.assertIn(binding, controls)
        self.assertIn("## Entry points", text("scope-justification.md"))
        demo = text("demo-video.md")
        for shot in ("9. **Phone disclosure", "10. **Phone consent", "11. **Phone activity"):
            self.assertIn(shot, demo)

    def test_every_link_in_the_phone_sections_resolves(self):
        for name in ("data-flows.md", "controls.md", "scope-justification.md"):
            for target in re.findall(r"\]\(([^)#]+\.md)(?:#[^)]*)?\)", text(name)):
                self.assertTrue((CASA / target).resolve().exists(), f"{name} links to {target}")


if __name__ == "__main__":
    unittest.main()
