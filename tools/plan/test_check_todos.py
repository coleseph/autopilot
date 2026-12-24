import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).parent))
import check_todos  # noqa: E402

STATES = {"T-100": "merged", "T-200": "not started", "T-300": "design only"}


def test_a_todo_naming_an_open_item_passes():
    assert check_todos.findings("// TODO(T-200): wire it", STATES, {}) == []
    assert check_todos.findings("# FIXME(T-300) later", STATES, {}) == []


def test_a_todo_naming_a_merged_item_fails():
    out = check_todos.findings("x\n// TODO(T-100): already done", STATES, {})
    assert len(out) == 1 and out[0][0] == 2 and "is merged" in out[0][1]


def test_a_merged_item_with_a_listed_reason_passes():
    assert check_todos.findings("// TODO(T-100): x", STATES, {"T-100": "parts remain"}) == []


def test_a_todo_with_no_item_or_an_unknown_one_fails():
    assert "names no item" in check_todos.findings("// TODO: later", STATES, {})[0][1]
    assert "not a roadmap item" in check_todos.findings("// TODO(T-999): x", STATES, {})[0][1]


def test_the_repository_is_clean():
    """T-819 AC 3: no TODO names a merged item."""
    assert check_todos.main() in (0, 3)  # 3 on a shallow clone
