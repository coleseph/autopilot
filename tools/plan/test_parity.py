import json
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).parent))
import parity  # noqa: E402


def row(feature="Jobs", item="T-917", pages=("jobs",), actions=("jobs:acceptAction",), routes=(), how="same"):
    return dict(feature=feature, pages=list(pages), actions=list(actions), routes=list(routes), item=item, how=how)


SURFACE = ({"jobs"}, {"jobs:acceptAction"}, {"queue.list"}, {"queue.list"})
IDS = {"T-917"}


def run(rows, surface=SURFACE, web_only=None, done=None, ids=IDS, root=Path("/nonexistent")):
    return parity.problems(surface, rows, web_only or {}, done or {}, ids, root)


def test_a_complete_table_has_no_problems():
    assert run([row(routes=["queue.list"])]) == []


def test_a_web_server_action_without_a_row_fails():
    """T-909 AC 1: a web server action with no row fails."""
    surface = ({"jobs"}, {"jobs:acceptAction", "jobs:newAction"}, {"queue.list"}, {"queue.list"})
    assert run([row(routes=["queue.list"])], surface) == ["web action not in parity.py: jobs:newAction"]


def test_a_new_page_and_a_new_route_fail_by_name():
    surface = ({"jobs", "tips"}, {"jobs:acceptAction"}, {"queue.list", "tips.get"}, {"queue.list", "tips.get"})
    out = run([row(routes=["queue.list"])], surface)
    assert "web page not in parity.py: tips" in out
    assert "API route used by web not in parity.py: tips.get" in out


def test_a_row_naming_something_web_no_longer_has_fails():
    out = run([row(pages=["jobs", "gone"], actions=["jobs:acceptAction", "jobs:goneAction"], routes=["queue.list", "x.y"])])
    assert "parity.py names a page web does not have: gone" in out
    assert "parity.py names an action web does not have: jobs:goneAction" in out
    assert "parity.py names an unknown API route: x.y" in out


def test_a_done_row_needs_existing_screen_and_test_files(tmp_path):
    """T-909 AC 2: a done row whose screen or test file is missing fails."""
    (tmp_path / "screen.tsx").write_text("x")
    rows = [row(routes=["queue.list"])]
    out = run(rows, done={"Jobs": {"screen": "screen.tsx", "test": "screen.test.tsx"}}, root=tmp_path)
    assert out == ["done row Jobs: test file does not exist: screen.test.tsx"]
    out = run(rows, done={"Jobs": {"screen": "missing.tsx", "test": "screen.tsx"}}, root=tmp_path)
    assert out == ["done row Jobs: screen file does not exist: missing.tsx"]
    assert run(rows, done={"Jobs": {"screen": "screen.tsx"}}, root=tmp_path) == ["done row Jobs has no test file"]
    (tmp_path / "t.test.tsx").write_text("x")
    assert run(rows, done={"Jobs": {"screen": "screen.tsx", "test": "t.test.tsx"}}, root=tmp_path) == []


def test_a_done_entry_for_an_unknown_feature_fails():
    assert run([row(routes=["queue.list"])], done={"Nope": {"screen": "a", "test": "b"}}) == [
        "parity-status.json names a feature with no row: Nope"
    ]


def test_a_planned_row_needs_a_real_item():
    out = run([row(item="T-999", routes=["queue.list"])])
    assert out == ["parity row points at an unknown item: Jobs -> T-999"]


def test_a_web_only_row_needs_a_reason_and_cannot_be_done():
    r = row(item="web-only", routes=["queue.list"], how="same")
    assert run([r]) == ["web-only row needs a reason: Jobs"]
    r = row(item="web-only", routes=["queue.list"], how="Server probe")
    assert "web-only row cannot be done: Jobs" in run([r], done={"Jobs": {"screen": "a", "test": "b"}})


def test_status_of_rows():
    assert parity.status_of(row(item="web-only"), {}) == "web-only"
    assert parity.status_of(row(), {}) == "planned"
    assert parity.status_of(row(), {"Jobs": {}}) == "done"


def test_web_surface_reads_pages_actions_and_routes(tmp_path):
    app = tmp_path / "apps/web/src/app/(app)/jobs"
    app.mkdir(parents=True)
    (app / "page.tsx").write_text("export default function P() {}")
    (app / "actions.ts").write_text("export async function acceptAction() {}\nexport function helper() {}\n")
    (tmp_path / "apps/web/src/lib.ts").write_text("import { queueList } from 'c'; queueList")
    routes = tmp_path / "packages/contracts/src/routes"
    routes.mkdir(parents=True)
    (routes / "q.ts").write_text("export const queueList = defineContract({\n  id: 'queue.list',\n})\n"
                                 "export const unused = defineContract({\n  id: 'q.unused',\n})\n")
    pages, actions, used, every = parity.web_surface(tmp_path)
    assert pages == {"jobs"} and actions == {"jobs:acceptAction"}
    assert used == {"queue.list"} and every == {"queue.list", "q.unused"}


def test_the_repo_has_no_drift():
    """The gate itself: fails CI when web and the mobile table disagree."""
    rows, web_only, done, ids = parity.load()
    assert parity.problems(parity.web_surface(), rows, web_only, done, ids) == []


def test_the_script_prints_totals_and_the_open_rows(capsys):
    """T-909 AC 3: the script prints parity totals and the open rows."""
    assert parity.main() == 0
    out = capsys.readouterr().out
    assert out.startswith("parity: ") and "%)" in out
    assert "  open  T-" in out


def test_every_async_export_of_an_actions_file_counts_whatever_its_name(tmp_path):
    """T-909 AC 1: a server action cannot hide behind its name."""
    app = tmp_path / "apps/web/src/app/jobs"
    app.mkdir(parents=True)
    (app / "actions.ts").write_text(
        "'use server';\nexport async function approveIt() {}\nexport const pushIt = async () => {};\n"
        "export function syncHelper() {}\nexport const LIMIT = 3;\n"
    )
    (app / "route.ts").write_text("export async function GET() {}\nexport async function helper() {}\n")
    (tmp_path / "packages/contracts/src/routes").mkdir(parents=True)
    _, actions, _, _ = parity.web_surface(tmp_path)
    assert actions == {"jobs:approveIt", "jobs:pushIt", "jobs:GET"}


def _status_tree(tmp_path, old, files):
    mobile = tmp_path / "docs/plan/mobile"
    (mobile / "parity-status").mkdir(parents=True)
    (mobile / "parity-status.json").write_text(json.dumps(old))
    for name, body in files.items():
        (mobile / "parity-status" / name).write_text(json.dumps(body))
    return tmp_path


def test_done_rows_come_from_the_old_file_and_the_folder(tmp_path):
    root = _status_tree(tmp_path, {"Jobs": {"screen": "a", "test": "b"}},
                        {"insights.json": {"feature": "Insights", "screen": "c", "test": "d"}})
    done, errors = parity.load_done(root)
    assert errors == [] and done == {"Jobs": {"screen": "a", "test": "b"}, "Insights": {"screen": "c", "test": "d"}}


def test_a_row_in_both_places_fails_the_gate(tmp_path):
    root = _status_tree(tmp_path, {"Insights": {"screen": "a", "test": "b"}},
                        {"insights.json": {"feature": "Insights", "screen": "c", "test": "d"}})
    assert parity.load_done(root)[1] == ["done row is in both parity-status.json and parity-status/: Insights"]


def test_a_row_file_must_name_its_feature_and_match_its_file_name(tmp_path):
    root = _status_tree(tmp_path, {}, {"x.json": {"screen": "a", "test": "b"},
                                       "wrong.json": {"feature": "Insights", "screen": "a", "test": "b"}})
    errors = parity.load_done(root)[1]
    assert "parity-status/x.json has no feature name" in errors
    assert "parity-status/wrong.json should be named insights.json for feature Insights" in errors


def test_a_done_row_in_the_folder_still_needs_its_files(tmp_path):
    done = {"Jobs": {"screen": "nope.tsx", "test": "nope.test.tsx"}}
    out = parity.problems((set(), set(), set(), set()), [row()], [], done, {"T-1"}, tmp_path)
    assert "done row Jobs: screen file does not exist: nope.tsx" in out
