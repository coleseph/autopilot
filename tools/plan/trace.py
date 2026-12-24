#!/usr/bin/env python3
"""Traces every roadmap acceptance criterion to a test (T-812, F-38).

A criterion has a stable id, `T-xxx AC n`: its position (from 1) in the item's `acc` list in
docs/plan/items.json. A test carries the id in its title or in the title of a describe block around
it, for example `describe('rate limits (T-709 AC 2)', ...)`. Several criteria can be listed, as in
`T-709 AC 1, 2` or `T-709 AC 1-3`. A python test carries it in the first line of its docstring.

A criterion that no automated test can check is listed in docs/plan/trace-reasons.json with a kind
(manual, provider, design-only) and a reason, and shows in the matrix with that reason. A multi-part
item whose first part has merged lists the criteria of its later parts with kind `later-part` and the
part that delivers them; the entry is replaced by a test id when that part lands.

  python3 tools/plan/trace.py            # write docs/plan/16_TRACEABILITY.md
  python3 tools/plan/trace.py --check    # CI: fail when the matrix is stale or a rule is broken
  python3 tools/plan/trace.py --check --base origin/main   # PRs: also compare the baseline to the base's

Check mode fails when:
  1. the committed matrix differs from the one the tests and items produce (rename a test that
     carries an id and this fails until the matrix is regenerated);
  2. a test names a criterion that does not exist (a typo or a stale number);
  3. an item of wave 8 or later that has merged has a criterion with no test and no reason, unless
     the criterion is grandfathered in tools/plan/trace-baseline.json;
  4. the count of untraced criteria in earlier waves exceeds the baseline; with `--base REF`, the
     baseline may also not be raised, or grow its grandfathered list, compared with REF's copy.

Exit 0 when clean, 1 on a finding, 3 on a shallow clone (merged state needs history).
"""
from __future__ import annotations

import json
import re
import subprocess
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).parent))
import status  # noqa: E402

ROOT = status.ROOT
ITEMS = ROOT / "docs/plan/items.json"
MATRIX = ROOT / "docs/plan/16_TRACEABILITY.md"
REASONS = ROOT / "docs/plan/trace-reasons.json"
BASELINE = ROOT / "tools/plan/trace-baseline.json"
SCAN = ["apps", "packages", "tools", "infra", "fixtures"]
SKIP_DIRS = {"node_modules", "dist", ".next", "coverage", "cdk.out", "__pycache__", "fixtures-out"}
TS_TEST = re.compile(r"\.(test|spec)\.(ts|tsx|mjs|cjs|js)$")
STRICT_FROM_WAVE = 8
REASON_KINDS = ("manual", "provider", "design-only", "later-part")

# `T-709 AC 2`, `T-709 AC2`, `T-709 AC 1, 2`, `T-709 AC 1-3`
REF = re.compile(r"\b(T-\d+)\s+AC\s?(\d+(?:\s*(?:,|&|and|-|–)\s*\d+)*)")
NUMBER_RANGE = re.compile(r"(\d+)(?:\s*[-–]\s*(\d+))?")
TS_CALL = re.compile(
    r"^(?P<indent>\s*)(?P<kind>describe|it|test|tester\.run|xdescribe|xit|xtest)"
    r"(?P<mods>(?:\.(?:each|skip|only|todo|concurrent|sequential)(?:\([^)]*\))?)*)\(\s*(?:(?P<q>['\"`])(?P<title>.*?)(?P=q)|$)"
)
PY_SKIP = re.compile(r"^\s*@(?:pytest\.mark\.(?:skip|xfail)\b|unittest\.skip)")
PY_TEST = re.compile(r"def (test_\w+)\([^)]*\):\s*\n\s*(?:\"\"\"|''')(.*?)(?:\"\"\"|''')", re.S)


class Test:
    """One test (or a describe block that names criteria) and the criteria its title names."""

    def __init__(self, file: str, title: str, refs: list[tuple[str, int]]):
        self.file, self.title, self.refs = file, title, refs


def refs_in(text: str) -> list[tuple[str, int]]:
    """Every (item, criterion number) a title names, in order, without repeats."""
    out: list[tuple[str, int]] = []
    for m in REF.finditer(text):
        for r in NUMBER_RANGE.finditer(m.group(2)):
            lo = int(r.group(1))
            hi = int(r.group(2)) if r.group(2) else lo
            for n in range(lo, min(hi, lo + 50) + 1):
                if (m.group(1), n) not in out:
                    out.append((m.group(1), n))
    return out


def scan_ts(text: str, file: str) -> list[Test]:
    """Titles from describe/it/test calls, each test carrying the titles of the blocks around it."""
    tests: list[Test] = []
    # (indent, title, skipped) of the describe blocks that are open
    stack: list[tuple[int, str, bool]] = []
    lines = text.splitlines()
    for n, line in enumerate(lines):
        m = TS_CALL.match(line)
        if not m:
            continue
        title = m.group("title")
        if title is None:  # the title is on the next line
            nxt = re.match(r"\s*(['\"`])(.*?)\1", lines[n + 1]) if n + 1 < len(lines) else None
            if not nxt:
                continue
            title = nxt.group(2)
        indent = len(m.group("indent").expandtabs(2))
        while stack and stack[-1][0] >= indent:
            stack.pop()
        path = [t for _, t, _ in stack] + [title]
        # A skipped or todo test, or one inside a skipped describe, proves nothing: it never runs.
        skipped = (
            m.group("kind").startswith("x")
            or ".skip" in m.group("mods")
            or ".todo" in m.group("mods")
            or any(sk for _, _, sk in stack)
        )
        if m.group("kind") in ("describe", "xdescribe"):
            stack.append((indent, title, skipped))
            continue
        if skipped:
            continue
        refs = refs_in(" ".join(path))
        if refs:
            tests.append(Test(file, " > ".join(path), refs))
    return tests


def scan_py(text: str, file: str) -> list[Test]:
    tests = []
    for m in PY_TEST.finditer(text):
        before = text[: m.start()].splitlines()
        if before and PY_SKIP.match(before[-1]):  # a skipped test never runs
            continue
        first = m.group(2).strip().splitlines()[0] if m.group(2).strip() else ""
        refs = refs_in(first)
        if refs:
            tests.append(Test(file, f"{m.group(1)}: {first}", refs))
    return tests


def test_files(root: Path = ROOT):
    for top in SCAN:
        for p in sorted((root / top).rglob("*")):
            if not p.is_file() or (SKIP_DIRS & set(p.parts)):
                continue
            if TS_TEST.search(p.name) or (p.suffix == ".py" and p.name.startswith("test_")):
                yield p


def all_tests(root: Path = ROOT) -> list[Test]:
    found: list[Test] = []
    for p in test_files(root):
        rel = p.relative_to(root).as_posix()
        text = p.read_text(encoding="utf-8", errors="replace")
        found += scan_py(text, rel) if p.suffix == ".py" else scan_ts(text, rel)
    return found


def criteria(items: list[dict]) -> list[tuple[str, int, int, str]]:
    """(item id, number, wave, text) for every criterion, in items.json order."""
    return [(i["id"], n, i["wave"], a) for i in items for n, a in enumerate(i["acc"], 1)]


def resolve(items: list[dict], tests: list[Test], reasons: dict[str, dict[str, str]]):
    """Per criterion: ('test', [Test...]), ('reason', {kind, reason}) or ('none', None)."""
    by_ref: dict[tuple[str, int], list[Test]] = {}
    for t in tests:
        for ref in t.refs:
            by_ref.setdefault(ref, []).append(t)
    out = {}
    for item, n, _wave, _text in criteria(items):
        key = f"{item} AC {n}"
        if (item, n) in by_ref:
            out[(item, n)] = ("test", sorted(by_ref[(item, n)], key=lambda t: (t.file, t.title)))
        elif key in reasons:
            out[(item, n)] = ("reason", reasons[key])
        else:
            out[(item, n)] = ("none", None)
    return out


def cell(s: str, limit: int = 140) -> str:
    s = " ".join(s.split()).replace("|", "\\|")
    return s if len(s) <= limit else s[: limit - 1].rstrip() + "…"


def render(items: list[dict], resolved) -> str:
    waves: dict[int, list[int]] = {}
    for item, n, wave, _ in criteria(items):
        kind = resolved[(item, n)][0]
        row = waves.setdefault(wave, [0, 0, 0, 0])
        row[0] += 1
        row[{"test": 1, "reason": 2, "none": 3}[kind]] += 1
    total = [sum(r[k] for r in waves.values()) for k in range(4)]
    lines = [
        "# Acceptance criteria traced to tests",
        "",
        "Generated by `python3 tools/plan/trace.py` (T-812). Do not edit by hand; run `pnpm gen:trace`.",
        "",
        "A criterion id is `T-xxx AC n`: its position in the item's acceptance list in",
        "`docs/plan/items.json`. A test carries the id in its title or in a describe block around it,",
        "for example `describe('rate limits (T-709 AC 2)', ...)`; `AC 1, 2` and `AC 1-3` name several.",
        "A criterion that no automated test can check is listed in `docs/plan/trace-reasons.json` with a",
        "kind (manual, provider, design-only) and a reason. CI fails when this file is stale, when a merged",
        "item of wave 8 or later has a criterion with neither, or when the untraced count of earlier waves",
        "goes up (`tools/plan/trace-baseline.json`).",
        "",
        "| Wave | Criteria | Test | Other reason | Untraced |",
        "| ---: | ---: | ---: | ---: | ---: |",
    ]
    for w in sorted(waves):
        lines.append(f"| {w} | " + " | ".join(str(x) for x in waves[w]) + " |")
    lines.append("| all | " + " | ".join(str(x) for x in total) + " |")
    for it in items:
        lines += ["", f"## {it['id']} {it['title']} (wave {it['wave']})", "",
                  "| Criterion | Text | Checked by |", "| --- | --- | --- |"]
        for n, text in enumerate(it["acc"], 1):
            kind, what = resolved[(it["id"], n)]
            if kind == "test":
                shown = what[:3]
                by = "<br>".join(f"`{t.file}` {cell(t.title, 110)}" for t in shown)
                if len(what) > 3:
                    by += f"<br>and {len(what) - 3} more"
            elif kind == "reason":
                by = f"{what['kind']}: {cell(what['reason'], 110)}"
            else:
                by = "**untraced**"
            lines.append(f"| {it['id']} AC {n} | {cell(text)} | {by} |")
    return "\n".join(lines) + "\n"


def problems(
    items: list[dict],
    tests: list[Test],
    resolved,
    states: dict[str, str],
    baseline: dict,
    reasons: dict[str, dict[str, str]],
    committed: str | None,
    expected: str,
) -> tuple[list[str], list[str]]:
    """(errors, notes)."""
    errors: list[str] = []
    notes: list[str] = []
    if committed != expected:
        errors.append("docs/plan/16_TRACEABILITY.md is stale: run `pnpm gen:trace` and commit it")
    counts = {i["id"]: len(i["acc"]) for i in items}
    for t in tests:
        for item, n in t.refs:
            if item not in counts:
                errors.append(f"{t.file}: '{t.title}' names {item} AC {n}, but {item} is not an item")
            elif not 1 <= n <= counts[item]:
                errors.append(
                    f"{t.file}: '{t.title}' names {item} AC {n}, but {item} has {counts[item]} criteria"
                )
    for key, r in reasons.items():
        m = re.fullmatch(r"(T-\d+) AC (\d+)", key)
        if not m or m.group(1) not in counts or not 1 <= int(m.group(2)) <= counts[m.group(1)]:
            errors.append(f"trace-reasons.json: '{key}' is not a criterion")
        if r.get("kind") not in REASON_KINDS or not str(r.get("reason", "")).strip():
            errors.append(f"trace-reasons.json: '{key}' needs a kind ({', '.join(REASON_KINDS)}) and a reason")
    grandfathered = {k: set(v) for k, v in baseline.get("grandfathered", {}).items()}
    earlier = 0
    for item, n, wave, text in criteria(items):
        if resolved[(item, n)][0] != "none":
            continue
        if wave < STRICT_FROM_WAVE:
            earlier += 1
        elif states.get(item) == "merged":
            if n not in grandfathered.get(item, set()):
                errors.append(
                    f"{item} AC {n} has no test and no reason: name `{item} AC {n}` in a test title, "
                    f"or list it in docs/plan/trace-reasons.json ({cell(text, 80)})"
                )
    for item, nums in grandfathered.items():
        for n in nums:
            if resolved.get((item, n), ("test",))[0] != "none":
                notes.append(f"{item} AC {n} is traced now: remove it from trace-baseline.json grandfathered")
    if earlier > baseline.get("untracedEarlier", 0):
        errors.append(
            f"{earlier} criteria of waves before {STRICT_FROM_WAVE} have no test or reason; the baseline "
            f"allows {baseline.get('untracedEarlier', 0)}. Trace the new ones (the count may only go down)"
        )
    elif earlier < baseline.get("untracedEarlier", 0):
        notes.append(f"untraced earlier criteria fell to {earlier}: lower untracedEarlier in trace-baseline.json")
    return errors, notes


def baseline_regressions(base: dict, head: dict) -> list[str]:
    """A PR may lower the baseline but never raise it, nor grandfather a criterion the base did not."""
    out: list[str] = []
    if head.get("untracedEarlier", 0) > base.get("untracedEarlier", 0):
        out.append(
            f"trace-baseline.json raises untracedEarlier from {base.get('untracedEarlier', 0)} "
            f"to {head.get('untracedEarlier', 0)}"
        )
    before = {(k, n) for k, v in base.get("grandfathered", {}).items() for n in v}
    for k, v in head.get("grandfathered", {}).items():
        for n in v:
            if (k, n) not in before:
                out.append(f"trace-baseline.json grandfathers {k} AC {n}, which the base did not")
    return out


def load_items() -> list[dict]:
    return json.loads(ITEMS.read_text(encoding="utf-8"))


def load_json(path: Path, default):
    return json.loads(path.read_text(encoding="utf-8")) if path.exists() else default


def main(argv: list[str]) -> int:
    items = load_items()
    reasons = load_json(REASONS, {})
    tests = all_tests()
    resolved = resolve(items, tests, reasons)
    expected = render(items, resolved)
    if "--check" not in argv:
        MATRIX.write_text(expected, encoding="utf-8")
        print(f"wrote {MATRIX.relative_to(ROOT)}")
        return 0
    if status.is_shallow():
        print(status.SHALLOW_MESSAGE.replace("status.py", "trace.py"), file=sys.stderr)
        return 3
    ids = [i["id"] for i in items]
    states = {i: str(v["state"]) for i, v in status.classify(status.git_subjects(), ids).items()}
    committed = MATRIX.read_text(encoding="utf-8") if MATRIX.exists() else None
    baseline = load_json(BASELINE, {})
    errors, notes = problems(items, tests, resolved, states, baseline, reasons, committed, expected)
    if "--base" in argv:
        ref = argv[argv.index("--base") + 1]
        shown = subprocess.run(
            ["git", "show", f"{ref}:tools/plan/trace-baseline.json"],
            cwd=ROOT, capture_output=True, text=True,
        )
        if shown.returncode == 0:
            errors += baseline_regressions(json.loads(shown.stdout), baseline)
        elif "exists on disk, but not in" not in shown.stderr and "does not exist" not in shown.stderr:
            errors.append(f"cannot read the base baseline ({ref}): {shown.stderr.strip()}")
    for n in notes:
        print(f"note: {n}")
    for e in errors:
        print(f"trace: {e}", file=sys.stderr)
    return 1 if errors else 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
