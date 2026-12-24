#!/usr/bin/env python3
"""A TODO must name an open roadmap item (T-819, F-45).

Every TODO or FIXME in source must read `TODO(T-xxx)` with an id from the roadmap, and that item
must not already be merged according to tools/plan/status.py. An item can have a build commit and
still have work left; those are listed with a reason in tools/plan/todos-open-after-merge.json.

  python3 tools/plan/check_todos.py

Exit 0 when clean, 1 on a finding, 3 on a shallow clone (history is needed to know what merged).
"""
from __future__ import annotations

import json
import re
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).parent))
import status  # noqa: E402

ROOT = status.ROOT
SCAN = ["apps", "packages", "tools", "infra", "fixtures"]
SUFFIXES = {".ts", ".tsx", ".mjs", ".cjs", ".js", ".py", ".sql", ".sh"}
SKIP_DIRS = {"node_modules", "dist", ".next", "coverage", "cdk.out", "__pycache__"}
SKIP_FILES = {"tools/plan/check_todos.py", "tools/plan/test_check_todos.py"}
MARKER = re.compile(r"\b(TODO|FIXME)\b(\((T-\d+)\))?")
ALLOW = ROOT / "tools/plan/todos-open-after-merge.json"


def findings(text: str, states: dict[str, str], allowed: dict[str, str]) -> list[tuple[int, str]]:
    """(line, problem) for each marker in `text`."""
    out: list[tuple[int, str]] = []
    for n, line in enumerate(text.splitlines(), 1):
        for m in MARKER.finditer(line):
            item = m.group(3)
            if item is None:
                out.append((n, f"{m.group(1)} names no item: write {m.group(1)}(T-xxx)"))
            elif item not in states:
                out.append((n, f"{m.group(1)}({item}): not a roadmap item"))
            elif states[item] == "merged" and item not in allowed:
                out.append(
                    (n, f"{m.group(1)}({item}): {item} is merged; do the work, name an open item, "
                        f"or list {item} in tools/plan/todos-open-after-merge.json with a reason")
                )
    return out


def source_files(root: Path = ROOT):
    for top in SCAN:
        for p in sorted((root / top).rglob("*")):
            if p.suffix in SUFFIXES and p.is_file() and not (SKIP_DIRS & set(p.parts)):
                if p.relative_to(root).as_posix() not in SKIP_FILES:
                    yield p


def main() -> int:
    if status.is_shallow():
        print(status.SHALLOW_MESSAGE.replace("status.py", "check_todos.py"), file=sys.stderr)
        return 3
    items = [i for p in (status.ROADMAP, status.MOBILE_ROADMAP) for i in status.roadmap_items(p.read_text(encoding="utf-8"))]
    ids = [i for i, _ in items]
    states = {i: str(v["state"]) for i, v in status.classify(status.git_subjects(), ids).items()}
    allowed = json.loads(ALLOW.read_text(encoding="utf-8"))
    bad = 0
    for path in source_files():
        for line, problem in findings(path.read_text(encoding="utf-8", errors="replace"), states, allowed):
            print(f"{path.relative_to(ROOT)}:{line}: {problem}", file=sys.stderr)
            bad += 1
    return 1 if bad else 0


if __name__ == "__main__":
    sys.exit(main())
