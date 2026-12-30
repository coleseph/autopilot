"""Parity gate (T-909): every web page, server action and API route has a row in docs/plan/mobile/tools/parity.py.

A row is `planned` (built by a T-9xx item), `done` (one file docs/plan/mobile/parity-status/<slug>.json with the
feature name, a screen file and a test file that exist) or `web-only` (item "web-only" with a reason in `how`).
One file per row keeps two PRs from conflicting on a shared list. The old single file parity-status.json is still read
(expand/contract); a feature in both places fails the gate, and the old file goes once open PRs have moved over.

usage: python3 tools/plan/parity.py        prints totals and the open rows, exits 1 on any violation
"""
import json
import re
import runpy
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
MOBILE = ROOT / "docs/plan/mobile"
HTTP = ("GET", "POST", "PUT", "DELETE", "PATCH")


def folder(app: Path, p: Path) -> str:
    return "/".join(x for x in p.relative_to(app).parts[:-1] if not (x.startswith("(") and x.endswith(")")))


def web_surface(root: Path = ROOT):
    """Pages, actions and API route ids that apps/web has or calls today."""
    app = root / "apps/web/src/app"
    pages = {folder(app, p) for p in app.rglob("page.tsx")}
    actions = set()
    for f in [*app.rglob("actions.ts"), *app.rglob("route.ts")]:
        text = f.read_text()
        if f.name == "actions.ts":  # a 'use server' file: every async export is an action, whatever its name
            names = re.findall(r"export async function (\w+)", text) + re.findall(r"export const (\w+)\s*=\s*async\b", text)
        else:
            names = [n for n in re.findall(r"export (?:async function|function|const) (\w+)", text) if n in HTTP]
        actions.update(f"{folder(app, f)}:{n}" for n in names)
    names = {}
    for f in (root / "packages/contracts/src/routes").glob("*.ts"):
        names.update(re.findall(r"export const (\w+) = defineContract\(\{\s*id: '([^']+)'", f.read_text()))
    # Web's calls moved into packages/app-client (T-905); a route either of them names counts as a web route.
    files = [*(root / "apps/web/src").rglob("*.ts*"), *(root / "packages/app-client/src").rglob("*.ts")]
    src = "\n".join(f.read_text() for f in files if ".test." not in f.name and "testing" not in f.parts)
    routes = {v for k, v in names.items() if re.search(rf"\b{k}\b", src)}
    return pages, actions, routes, set(names.values())


def status_of(row: dict, done: dict) -> str:
    if row["item"] == "web-only":
        return "web-only"
    return "done" if row["feature"] in done else "planned"


def problems(surface, rows, web_only_routes, done, item_ids, root: Path = ROOT) -> list[str]:
    pages, actions, routes, all_routes = surface
    have_p = {x for r in rows for x in r["pages"]}
    have_a = {x for r in rows for x in r["actions"]}
    have_r = {x for r in rows for x in r["routes"]}
    out = [f"web page not in parity.py: {x or '/'}" for x in sorted(pages - have_p)]
    out += [f"parity.py names a page web does not have: {x}" for x in sorted(have_p - pages)]
    out += [f"web action not in parity.py: {x}" for x in sorted(actions - have_a)]
    out += [f"parity.py names an action web does not have: {x}" for x in sorted(have_a - actions)]
    out += [f"API route used by web not in parity.py: {x}" for x in sorted(routes - have_r - set(web_only_routes))]
    out += [f"parity.py names an unknown API route: {x}" for x in sorted((have_r | set(web_only_routes)) - all_routes)]
    features = {r["feature"]: r for r in rows}
    for r in rows:
        if r["item"] == "web-only":
            if not r["how"].strip() or r["how"].strip() == "same":
                out.append(f"web-only row needs a reason: {r['feature']}")
            if r["feature"] in done:
                out.append(f"web-only row cannot be done: {r['feature']}")
        elif r["item"] not in item_ids:
            out.append(f"parity row points at an unknown item: {r['feature']} -> {r['item']}")
    for name, d in done.items():
        if name not in features:
            out.append(f"parity-status.json names a feature with no row: {name}")
            continue
        for key in ("screen", "test"):
            path = d.get(key)
            if not path:
                out.append(f"done row {name} has no {key} file")
            elif not (root / path).is_file():
                out.append(f"done row {name}: {key} file does not exist: {path}")
    return out


def slug(feature: str) -> str:
    return re.sub(r"[^a-z0-9]+", "-", feature.lower()).strip("-")


def load_done(root: Path = ROOT) -> tuple[dict, list[str]]:
    """The done rows from the old single file and the per-row directory, and what is wrong with how they are filed."""
    mobile = root / "docs/plan/mobile"
    old = mobile / "parity-status.json"
    done = json.loads(old.read_text()) if old.exists() else {}
    errors: list[str] = []
    folder_ = mobile / "parity-status"
    for f in sorted(folder_.glob("*.json")) if folder_.is_dir() else []:
        entry = json.loads(f.read_text())
        name = entry.pop("feature", None)
        if not name:
            errors.append(f"parity-status/{f.name} has no feature name")
        elif slug(name) != f.stem:
            errors.append(f"parity-status/{f.name} should be named {slug(name)}.json for feature {name}")
        elif name in done:
            errors.append(f"done row is in both parity-status.json and parity-status/: {name}")
        else:
            done[name] = entry
    return done, errors


def load(root: Path = ROOT):
    ns = runpy.run_path(str(root / "docs/plan/mobile/tools/parity.py"))
    sys.path.insert(0, str(root / "docs/plan/mobile/tools"))
    try:
        from items_mobile import I  # noqa: E402
    finally:
        sys.path.pop(0)
    done, _ = load_done(root)
    return ns["P"], ns["WEB_ONLY_ROUTES"], done, {i["id"] for i in I}


def main() -> int:
    rows, web_only_routes, done, item_ids = load()
    surface = web_surface()
    bad = load_done()[1] + problems(surface, rows, web_only_routes, done, item_ids)
    states = [status_of(r, done) for r in rows]
    n_done, n_planned = states.count("done"), states.count("planned")
    mobile = n_done + n_planned
    pct = 100 * n_done / mobile if mobile else 100.0
    print(f"parity: {n_done}/{mobile} mobile features done ({pct:.0f}%), {states.count('web-only')} web-only, "
          f"{len(surface[0])} pages, {len(surface[1])} actions, {len(surface[2])} routes")
    for r, s in zip(rows, states):
        if s == "planned":
            print(f"  open  {r['item']}  {r['feature']}")
    for p in bad:
        print(f"FAIL {p}")
    return 1 if bad else 0


if __name__ == "__main__":
    sys.exit(main())
