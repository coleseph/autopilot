"""Regenerate docs/security/*.md from the register. Usage: python3 docs/security/tools/gen.py"""
import sys
sys.dont_write_bytecode = True
import pathlib

sys.path.insert(0, str(pathlib.Path(__file__).resolve().parent))
import secdocs  # noqa: E402

for path, text in secdocs.outputs(secdocs.load()).items():
    path.write_text(text, encoding="utf-8")
    print("wrote", path.relative_to(secdocs.REPO))
