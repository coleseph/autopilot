import subprocess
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


def test_a_comma_list_counts_for_every_id_in_it():
    out = status.classify(
        ["T-891, T-892: first deploy (#850)", "T-989,T-990: titles", "T-001-design, T-002: x"],
        ["T-891", "T-892", "T-989", "T-990", "T-001", "T-002"],
    )
    assert [out[i]["state"] for i in ("T-891", "T-892", "T-989", "T-990")] == ["merged"] * 4
    assert out["T-001"]["state"] == "design only"
    assert out["T-002"]["state"] == "merged"


def test_an_id_later_in_the_subject_does_not_count():
    out = status.classify(["T-001: follow up to T-002, T-003"], ["T-001", "T-002", "T-003"])
    assert out["T-002"]["state"] == out["T-003"]["state"] == "not started"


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


def _git(cwd, *args):
    subprocess.run(["git", *args], cwd=cwd, check=True, capture_output=True)


def _repo_with_history(tmp_path):
    src = tmp_path / "src"
    src.mkdir()
    _git(src, "init", "-q", "-b", "main")
    _git(src, "config", "user.email", "t@example.test")
    _git(src, "config", "user.name", "t")
    for i, subject in enumerate(["T-001: first", "T-002: second", "T-003: third"]):
        (src / f"f{i}").write_text(str(i))
        _git(src, "add", ".")
        _git(src, "commit", "-q", "-m", subject)
    return src


def test_a_shallow_clone_is_refused_not_reported_as_not_started(tmp_path, monkeypatch, capsys):
    """T-819 AC 2: a depth-1 clone gets a clear error, never `not started` for a merged item."""
    src = _repo_with_history(tmp_path)
    clone = tmp_path / "clone"
    _git(tmp_path, "clone", "-q", "--depth", "1", f"file://{src}", str(clone))
    assert status.is_shallow(clone)
    monkeypatch.setattr(status, "ROOT", clone)
    assert status.main([]) == 3
    err = capsys.readouterr().err
    assert "shallow clone" in err and "--unshallow" in err


def test_fetch_flag_deepens_the_clone_and_answers(tmp_path, monkeypatch, capsys):
    src = _repo_with_history(tmp_path)
    clone = tmp_path / "clone"
    _git(tmp_path, "clone", "-q", "--depth", "1", f"file://{src}", str(clone))
    monkeypatch.setattr(status, "ROOT", clone)
    monkeypatch.setattr(status, "unshallow", lambda root=clone: _git(clone, "fetch", "--unshallow", "-q"))
    # the roadmap lives in the real repo; classify the cloned history against known ids
    monkeypatch.setattr(status, "roadmap_items", lambda text: [("T-001", "a"), ("T-002", "b")])
    monkeypatch.setattr(status, "git_subjects", lambda ref="HEAD": subprocess.run(
        ["git", "log", "--format=%s", ref], cwd=clone, check=True, capture_output=True, text=True).stdout.splitlines())
    assert status.main(["--fetch"]) == 0
    out = capsys.readouterr().out
    assert "T-001   merged" in out and "T-002   merged" in out
