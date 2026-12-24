import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).parent))
import trace as tr  # noqa: E402

TS = """
describe('rate limits (T-901 AC 2)', () => {
  it('blocks the 31st call', () => {});
  describe('inner', () => {
    it('keeps blocking', () => {});
  });
});
describe('other', () => {
  it('names its own criteria (T-902 AC 1, 3)', () => {});
  it('a range (T-903 AC 1-3)', () => {});
  it('no id here', () => {});
});
it.each([1, 2])('each (T-904 AC 1)', () => {});
tester.run('the rule (T-905 AC 1)', rule, {});
it(
  'title on the next line (T-906 AC 1)',
  () => {},
);
"""

ITEMS = [
    {"id": "T-901", "wave": 8, "title": "Limits", "acc": ["a", "b"]},
    {"id": "T-902", "wave": 8, "title": "Names", "acc": ["a", "b", "c"]},
    {"id": "T-100", "wave": 1, "title": "Old", "acc": ["x", "y"]},
]


def test_references_parse_lists_ranges_and_spacing():
    assert tr.refs_in("T-5 AC 1") == [("T-5", 1)]
    assert tr.refs_in("T-5 AC2") == [("T-5", 2)]
    assert tr.refs_in("T-5 AC 1, 3") == [("T-5", 1), ("T-5", 3)]
    assert tr.refs_in("T-5 AC 1-3") == [("T-5", 1), ("T-5", 2), ("T-5", 3)]
    assert tr.refs_in("T-5 AC 1 and T-6 AC 2") == [("T-5", 1), ("T-6", 2)]
    assert tr.refs_in("nothing here") == []


def test_a_test_carries_the_ids_of_its_describe_blocks():
    found = {t.title: t.refs for t in tr.scan_ts(TS, "x.test.ts")}
    assert found["rate limits (T-901 AC 2) > blocks the 31st call"] == [("T-901", 2)]
    assert found["rate limits (T-901 AC 2) > inner > keeps blocking"] == [("T-901", 2)]
    assert found["other > names its own criteria (T-902 AC 1, 3)"] == [("T-902", 1), ("T-902", 3)]
    assert found["other > a range (T-903 AC 1-3)"] == [("T-903", 1), ("T-903", 2), ("T-903", 3)]
    assert "other > no id here" not in found
    assert found["each (T-904 AC 1)"] == [("T-904", 1)]
    assert found["the rule (T-905 AC 1)"] == [("T-905", 1)]
    assert found["title on the next line (T-906 AC 1)"] == [("T-906", 1)]


def test_a_describe_does_not_leak_into_the_next_block():
    text = "describe('a (T-1 AC 1)', () => {\n  it('x', () => {});\n});\ndescribe('b', () => {\n  it('y', () => {});\n});\n"
    assert [t.title for t in tr.scan_ts(text, "f.test.ts")] == ["a (T-1 AC 1) > x"]


def test_a_python_test_carries_an_id_in_its_docstring():
    text = 'def test_a():\n    """T-7 AC 2: a clear error."""\n    pass\n\ndef test_b():\n    pass\n'
    found = tr.scan_py(text, "test_x.py")
    assert [(t.title, t.refs) for t in found] == [("test_a: T-7 AC 2: a clear error.", [("T-7", 2)])]


def _resolved(tests, reasons=None):
    return tr.resolve(ITEMS, tests, reasons or {})


def _test(item, n, title="t"):
    return tr.Test("a.test.ts", title, [(item, n)])


def test_a_criterion_resolves_to_a_test_a_reason_or_nothing():
    res = _resolved([_test("T-901", 1)], {"T-901 AC 2": {"kind": "manual", "reason": "read the log"}})
    assert res[("T-901", 1)][0] == "test"
    assert res[("T-901", 2)][0] == "reason"
    assert res[("T-902", 1)][0] == "none"


def _problems(tests, states, baseline, reasons=None, committed=None):
    reasons = reasons or {}
    res = _resolved(tests, reasons)
    expected = tr.render(ITEMS, res)
    return tr.problems(ITEMS, tests, res, states, baseline, reasons, expected if committed is None else committed, expected)


FULL = [_test("T-901", 1), _test("T-901", 2), _test("T-902", 1), _test("T-902", 2), _test("T-902", 3)]


def test_a_traced_wave_8_item_passes():
    errors, _ = _problems(FULL, {"T-901": "merged", "T-902": "merged"}, {"untracedEarlier": 2})
    assert errors == []


def test_a_merged_wave_8_item_with_an_untraced_criterion_fails():
    """T-812 AC 2: a wave 8 item with a criterion that no test names fails the check."""
    errors, _ = _problems(FULL[1:], {"T-901": "merged", "T-902": "merged"}, {"untracedEarlier": 2})
    assert len(errors) == 1 and "T-901 AC 1 has no test and no reason" in errors[0]


def test_an_item_that_has_not_merged_is_not_held_to_it_yet():
    errors, _ = _problems([], {"T-901": "not started", "T-902": "not started"}, {"untracedEarlier": 2})
    assert errors == []


def test_a_grandfathered_criterion_passes():
    base = {"untracedEarlier": 2, "grandfathered": {"T-901": [1]}}
    errors, _ = _problems(FULL[1:], {"T-901": "merged", "T-902": "merged"}, base)
    assert errors == []


def test_more_untraced_earlier_criteria_than_the_baseline_fails():
    """T-812 AC 3: a PR that raises the untraced count of earlier waves fails."""
    errors, _ = _problems(FULL, {}, {"untracedEarlier": 1})
    assert any("waves before 8" in e for e in errors)


def test_fewer_untraced_earlier_criteria_is_a_note_to_lower_the_baseline():
    _, notes = _problems(FULL + [_test("T-100", 1), _test("T-100", 2)], {}, {"untracedEarlier": 2})
    assert any("lower untracedEarlier" in n for n in notes)


def test_a_stale_matrix_fails_after_a_traced_test_is_renamed():
    """T-812 AC 4: renaming a test that carries an id fails until the matrix is regenerated."""
    before = [_test("T-901", 1, "old title")] + FULL[1:]
    after = [_test("T-901", 1, "renamed title")] + FULL[1:]
    committed = tr.render(ITEMS, _resolved(before))
    errors, _ = _problems(after, {}, {"untracedEarlier": 2}, committed=committed)
    assert any("is stale" in e for e in errors)


def test_a_test_naming_a_criterion_that_does_not_exist_fails():
    errors, _ = _problems(FULL + [_test("T-901", 9), _test("T-999", 1)], {}, {"untracedEarlier": 2})
    assert any("T-901 has 2 criteria" in e for e in errors)
    assert any("T-999 is not an item" in e for e in errors)


def test_a_later_part_reason_counts_as_resolved():
    res = _resolved([], {"T-901 AC 1": {"kind": "later-part", "reason": "part 2 delivers it"}})
    assert res[("T-901", 1)][0] == "reason"
    errors, _ = _problems(FULL[1:], {"T-901": "merged", "T-902": "merged"}, {"untracedEarlier": 2},
                          {"T-901 AC 1": {"kind": "later-part", "reason": "part 2 delivers it"}})
    assert errors == []


def test_a_reason_needs_a_kind_a_reason_and_a_real_criterion():
    bad = {"T-901 AC 1": {"kind": "vibes", "reason": ""}, "T-901 AC 7": {"kind": "manual", "reason": "x"}}
    errors, _ = _problems(FULL, {}, {"untracedEarlier": 2}, bad)
    assert any("needs a kind" in e for e in errors)
    assert any("'T-901 AC 7' is not a criterion" in e for e in errors)


def test_the_baseline_may_be_lowered_but_not_raised_or_grown():
    base = {"untracedEarlier": 10, "grandfathered": {"T-801": [1, 2]}}
    assert tr.baseline_regressions(base, {"untracedEarlier": 9, "grandfathered": {"T-801": [1]}}) == []
    assert "raises untracedEarlier" in tr.baseline_regressions(base, {"untracedEarlier": 11})[0]
    grown = tr.baseline_regressions(base, {"untracedEarlier": 10, "grandfathered": {"T-801": [1, 2, 3]}})
    assert "grandfathers T-801 AC 3" in grown[0]


def test_the_committed_matrix_and_rules_hold_for_this_repository():
    """T-812 AC 1: the matrix is generated, committed and fresh."""
    assert tr.main(["--check"]) in (0, 3)  # 3 on a shallow clone


def test_a_skipped_or_todo_test_does_not_trace_a_criterion():
    """T-812 follow-up: a test that never runs proves nothing."""
    text = (
        "it.skip('a (T-1 AC 1)', () => {});\n"
        "it.todo('b (T-1 AC 2)');\n"
        "xit('c (T-1 AC 3)', () => {});\n"
        "test.skip.each([1])('d (T-1 AC 4)', () => {});\n"
        "it('e (T-1 AC 5)', () => {});\n"
    )
    assert [t.title for t in tr.scan_ts(text, "f.test.ts")] == ["e (T-1 AC 5)"]


def test_a_test_inside_a_skipped_describe_does_not_trace_a_criterion():
    """T-812 follow-up: a describe.skip hides every test inside it, and only those."""
    text = (
        "describe.skip('group (T-1 AC 1)', () => {\n"
        "  it('inner', () => {});\n"
        "});\n"
        "xdescribe('other', () => {\n"
        "  it('also (T-1 AC 2)', () => {});\n"
        "});\n"
        "describe('live', () => {\n"
        "  it('runs (T-1 AC 3)', () => {});\n"
        "});\n"
    )
    assert [t.title for t in tr.scan_ts(text, "f.test.ts")] == ["live > runs (T-1 AC 3)"]


def test_a_skipped_python_test_does_not_trace_a_criterion():
    """T-812 follow-up: @pytest.mark.skip means the docstring id counts for nothing."""
    text = (
        "@pytest.mark.skip(reason='later')\n"
        'def test_a():\n    """T-1 AC 1: skipped."""\n\n'
        "@pytest.mark.skipif(sys.platform == 'win32', reason='x')\n"
        'def test_b():\n    """T-1 AC 2: conditional skips still run elsewhere."""\n\n'
        'def test_c():\n    """T-1 AC 3: runs."""\n'
    )
    assert [t.title.split(":")[0] for t in tr.scan_py(text, "test_f.py")] == ["test_b", "test_c"]
