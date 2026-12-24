#!/usr/bin/env python3
"""Self-test for lint_adrs: the real ADRs pass and a broken ADR fails."""
import json
import shutil
import tempfile
import unittest
from pathlib import Path

import lint_adrs

GOOD = """# ADR-0001 — Good

- **Status:** Accepted
- **Date:** 2026-12-19
- **Deciders:** cole
- **Source:** D-01

## Context
x
## Options
x
## Decision
x
## Consequences
x
## Unblocks
T-001
"""


class LintAdrsTest(unittest.TestCase):
    def setUp(self):
        self.tmp = Path(tempfile.mkdtemp())
        (self.tmp / "adr").mkdir()
        self.items = self.tmp / "items.json"
        self.items.write_text(json.dumps([{"id": "T-001"}]))
        (self.tmp / "adr" / "README.md").write_text("[0001](0001-good.md)")

    def tearDown(self):
        shutil.rmtree(self.tmp)

    def run_lint(self, body, name="0001-good.md"):
        (self.tmp / "adr" / name).write_text(body)
        return lint_adrs.lint(self.tmp / "adr", self.items)

    def test_repository_adrs_pass(self):
        self.assertEqual(lint_adrs.lint(), [])

    def test_mobile_plan_items_are_known(self):
        body = GOOD.replace("T-001", "T-901")
        self.assertTrue(any("unknown item T-901" in p for p in self.run_lint(body)))
        (self.tmp / "mobile").mkdir()
        (self.tmp / "mobile" / "items.json").write_text(json.dumps([{"id": "T-901"}]))
        self.assertEqual(self.run_lint(body), [])

    def test_good_adr_passes(self):
        self.assertEqual(self.run_lint(GOOD), [])

    def test_missing_heading_fails(self):
        self.assertTrue(any("## Options" in p for p in self.run_lint(GOOD.replace("## Options\n", ""))))

    def test_bad_status_fails(self):
        self.assertTrue(any("status" in p for p in self.run_lint(GOOD.replace("Accepted", "Maybe"))))

    def test_unknown_item_fails(self):
        self.assertTrue(any("T-999" in p for p in self.run_lint(GOOD.replace("T-001", "T-999"))))

    def test_unindexed_adr_fails(self):
        problems = self.run_lint(GOOD.replace("ADR-0001", "ADR-0002"), name="0002-other.md")
        self.assertTrue(any("not listed" in p for p in problems))


if __name__ == "__main__":
    unittest.main()
