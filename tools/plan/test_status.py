import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).parent))
import status  # noqa: E402


def test_design_only_is_kept_apart_from_build():
    out = status.classify(
        ["T-409-design: Auto lane cloud runner (#121)", "T-001: adr", "T-001 part 2: more", "Bump x"],
        ["T-409", "T-001", "T-002"],
    )
    assert out["T-409"]["state"] == "design only"
    assert out["T-001"] == {"state": "merged", "build_commits": 2, "design_commits": 0}
    assert out["T-002"]["state"] == "not started"


def test_a_build_commit_wins_over_design():
    out = status.classify(["T-409-design: x", "T-409: part 1a"], ["T-409"])
    assert out["T-409"]["state"] == "merged"


def test_prefix_is_exact_so_t_40_is_not_t_409():
    out = status.classify(["T-409: x"], ["T-40", "T-409"])
    assert out["T-40"]["state"] == "not started"


def test_roadmap_headings_are_found():
    ids = [i for i, _ in status.roadmap_items(status.ROADMAP.read_text(encoding="utf-8"))]
    assert "T-727" in ids and len(ids) > 100


def test_mobile_items_are_reported(capsys):
    assert status.main(["T-901", "T-727"]) == 0
    out = capsys.readouterr().out
    assert "T-901" in out and "T-727" in out
