#!/usr/bin/env python3
"""Prints each roadmap item's merged state from commit subjects (T-727, F-23).

Item ids come from the `### T-xxx — title` headings in docs/plan/08_IMPLEMENTATION_ROADMAP.md
and docs/plan/mobile/04_ROADMAP.md (the mobile plan, T-9xx).
A commit subject `T-xxx: ...` (also `T-xxx part 2: ...`, or `T-xxx, T-yyy: ...` for both) counts as
build work. A subject
`T-xxx-design: ...` counts as design work and is kept apart, so an item whose design merged but
whose build did not (how T-409 was missed) shows as `design only`. `merged` means at least one
build commit; a multi-part item may still have parts left, so read the commit counts too.

  python3 tools/plan/status.py            # table of every item
  python3 tools/plan/status.py --json     # the same as JSON
  python3 tools/plan/status.py T-409      # one item
  python3 tools/plan/status.py --fetch    # deepen a shallow clone first, then report

A shallow clone (the default for a cloud session) has no history, so every merged item would read
`not started`. The script refuses with exit code 3 and says how to fix it, or deepens the clone
itself when given `--fetch` (T-819).
"""
from __future__ import annotations

import json
import re
import subprocess
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
ROADMAP = ROOT / "docs/plan/08_IMPLEMENTATION_ROADMAP.md"
MOBILE_ROADMAP = ROOT / "docs/plan/mobile/04_ROADMAP.md"
HEADING = re.compile(r"^### (T-\d+) — (.+)$", re.M)
# One id or a comma separated list of them: `T-891, T-892: ...` counts for both.
SUBJECT = re.compile(r"^T-\d+(?:-design)?(?:, ?T-\d+(?:-design)?)*(?=[: ])")
ID = re.compile(r"(T-\d+)(-design)?")


def subject_ids(subject: str) -> list[tuple[str, bool]]:
    """(item id, is design work) for each id a commit subject starts with."""
    m = SUBJECT.match(subject.strip())
    return [(i, bool(d)) for i, d in ID.findall(m.group(0))] if m else []


def roadmap_items(text: str) -> list[tuple[str, str]]:
    return [(m.group(1), m.group(2).strip()) for m in HEADING.finditer(text)]


def classify(subjects: list[str], ids: list[str]) -> dict[str, dict[str, object]]:
    """State per id: `merged` (build commits), `design only`, or `not started`."""
    build = {i: 0 for i in ids}
    design = {i: 0 for i in ids}
    for s in subjects:
        for i, is_design in subject_ids(s):
            if i in build:
                (design if is_design else build)[i] += 1
    out: dict[str, dict[str, object]] = {}
    for i in ids:
        state = "merged" if build[i] else "design only" if design[i] else "not started"
        out[i] = {"state": state, "build_commits": build[i], "design_commits": design[i]}
    return out


def is_shallow(root: Path | None = None) -> bool:
    out = subprocess.run(
        ["git", "rev-parse", "--is-shallow-repository"],
        cwd=root or ROOT, check=True, capture_output=True, text=True,
    )
    return out.stdout.strip() == "true"


def unshallow(root: Path | None = None) -> None:
    subprocess.run(
        ["git", "fetch", "--unshallow", "--no-tags", "origin"], cwd=root or ROOT, check=True
    )


SHALLOW_MESSAGE = (
    "status.py: this is a shallow clone, so merged items would show as not started.\n"
    "Run `git fetch --unshallow` (or re-run with --fetch) and try again."
)


def git_subjects(ref: str = "HEAD") -> list[str]:
    out = subprocess.run(
        ["git", "log", "--format=%s", ref], cwd=ROOT, check=True, capture_output=True, text=True
    )
    return out.stdout.splitlines()


def main(argv: list[str]) -> int:
    as_json = "--json" in argv
    if is_shallow():
        if "--fetch" not in argv:
            print(SHALLOW_MESSAGE, file=sys.stderr)
            return 3
        unshallow()
    wanted = [a for a in argv if re.fullmatch(r"T-\d+", a)]
    items = [i for p in (ROADMAP, MOBILE_ROADMAP) for i in roadmap_items(p.read_text(encoding="utf-8"))]
    titles = dict(items)
    ids = [i for i, _ in items]
    states = classify(git_subjects(), ids)
    shown = wanted or ids
    unknown = [w for w in wanted if w not in states]
    if unknown:
        print(f"unknown item: {', '.join(unknown)}", file=sys.stderr)
        return 2
    if as_json:
        print(json.dumps({i: {**states[i], "title": titles[i]} for i in shown}, indent=2))
        return 0
    for i in shown:
        s = states[i]
        extra = f" ({s['build_commits']} build, {s['design_commits']} design)"
        print(f"{i:<7} {s['state']:<12}{extra:<24} {titles[i]}")
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
