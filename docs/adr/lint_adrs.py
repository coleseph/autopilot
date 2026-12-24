#!/usr/bin/env python3
"""Docs lint for ADRs (T-001).

Checks every docs/adr/NNNN-*.md (except the template) for the required
metadata lines and headings, that its status is Accepted/Proposed/Superseded,
that the index lists it, and that every T-xxx id it cites exists in
docs/plan/items.json or docs/plan/mobile/items.json. Exits non-zero with one line per problem.
Standard library only so it runs before the monorepo scaffold exists.
"""
from __future__ import annotations

import json
import re
import sys
from pathlib import Path

ADR_DIR = Path(__file__).resolve().parent
ITEMS = ADR_DIR.parent / "plan" / "items.json"
HEADINGS = ("## Context", "## Options", "## Decision", "## Consequences", "## Unblocks")
META = ("- **Status:**", "- **Date:**", "- **Deciders:**", "- **Source:**")
STATUS_RE = re.compile(r"^- \*\*Status:\*\* (Accepted|Proposed|Superseded by ADR-\d{4})", re.M)
TITLE_RE = re.compile(r"^# ADR-(\d{4}) — \S", re.M)
ITEM_RE = re.compile(r"\bT-\d{3}\b")


def lint(adr_dir: Path = ADR_DIR, items_path: Path = ITEMS) -> list[str]:
    problems: list[str] = []
    mobile = items_path.parent / "mobile" / "items.json"
    known = {i["id"] for p in (items_path, mobile) if p.exists() for i in json.loads(p.read_text())}
    index = (adr_dir / "README.md").read_text()
    files = sorted(p for p in adr_dir.glob("[0-9][0-9][0-9][0-9]-*.md") if not p.name.startswith("0000"))
    if not files:
        problems.append("no ADRs found")
    for p in files:
        text = p.read_text()
        m = TITLE_RE.search(text)
        if not m or m.group(1) != p.name[:4]:
            problems.append(f"{p.name}: title must be '# ADR-{p.name[:4]} — <title>'")
        for line in META:
            if line not in text:
                problems.append(f"{p.name}: missing metadata line {line!r}")
        if not STATUS_RE.search(text):
            problems.append(f"{p.name}: status must be Accepted, Proposed or 'Superseded by ADR-NNNN'")
        positions = [text.find(h + "\n") for h in HEADINGS]
        for h, pos in zip(HEADINGS, positions):
            if pos < 0:
                problems.append(f"{p.name}: missing heading {h!r}")
        if all(pos >= 0 for pos in positions) and positions != sorted(positions):
            problems.append(f"{p.name}: headings out of order (expected {', '.join(HEADINGS)})")
        unblocks = text.split("## Unblocks\n", 1)[-1] if "## Unblocks\n" in text else ""
        if not ITEM_RE.search(unblocks):
            problems.append(f"{p.name}: Unblocks section names no T-xxx item")
        for tid in sorted(set(ITEM_RE.findall(text)) - known):
            problems.append(f"{p.name}: cites unknown item {tid}")
        if f"({p.name})" not in index:
            problems.append(f"{p.name}: not listed in README.md index")
    return problems


def main() -> int:
    problems = lint()
    for line in problems:
        print(line)
    print(f"lint_adrs: {'FAIL' if problems else 'ok'} ({len(problems)} problem(s))")
    return 1 if problems else 0


if __name__ == "__main__":
    sys.exit(main())
