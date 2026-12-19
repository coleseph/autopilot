#!/usr/bin/env python3
"""Collects application-form question labels from public Greenhouse job boards (T-205 seed).

Reads the public Job Board API only (GET, no auth, no application is ever submitted):
  https://boards-api.greenhouse.io/v1/boards/{board}/jobs
  https://boards-api.greenhouse.io/v1/boards/{board}/jobs/{id}?questions=true

Writes fixtures/evals/intents/greenhouse_questions.jsonl: one row per distinct label with the
number of postings that ask it. Rows carry no candidate data. A reviewer labels a sample of them
(label field) and gen_labelled.py appends the labelled rows to the evaluation set.

Usage:
  python3 packages/intents/scripts/greenhouse_questions.py --boards boards.txt --postings 500

boards.txt holds one public board token per line (the slug in boards.greenhouse.io/<token>).
Not run in the build sandbox, whose network policy does not allow boards-api.greenhouse.io.
"""
import argparse
import collections
import json
import time
import urllib.request
from pathlib import Path

API = "https://boards-api.greenhouse.io/v1/boards"
ROOT = Path(__file__).resolve().parents[3]
OUT = ROOT / "fixtures" / "evals" / "intents" / "greenhouse_questions.jsonl"
UA = "autopilot-intent-seed/1.0 (public job board API, read only)"
DELAY_S = 1.0  # one request per second per host


def get(url: str) -> dict:
    req = urllib.request.Request(url, headers={"User-Agent": UA, "Accept": "application/json"})
    with urllib.request.urlopen(req, timeout=20) as resp:  # noqa: S310 (fixed https host)
        return json.load(resp)


def labels(job: dict) -> list[str]:
    out = []
    for section in ("questions", "location_questions", "compliance", "demographic_questions"):
        items = job.get(section) or []
        if isinstance(items, dict):
            items = items.get("questions", [])
        for q in items:
            for key in ("label", "description"):
                text = (q.get(key) or "").strip()
                if text and key == "label":
                    out.append(text[:500])
            for sub in q.get("questions", []) or []:
                text = (sub.get("label") or "").strip()
                if text:
                    out.append(text[:500])
    return out


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--boards", required=True, type=Path)
    ap.add_argument("--postings", type=int, default=500)
    args = ap.parse_args()
    boards = [b.strip() for b in args.boards.read_text().splitlines() if b.strip() and not b.startswith("#")]
    counts: collections.Counter[str] = collections.Counter()
    seen = 0
    for board in boards:
        if seen >= args.postings:
            break
        try:
            jobs = get(f"{API}/{board}/jobs").get("jobs", [])
        except Exception as err:  # noqa: BLE001 (skip a dead board, keep going)
            print(f"skip {board}: {err}")
            continue
        time.sleep(DELAY_S)
        for job in jobs[:5]:  # spread the sample across companies
            if seen >= args.postings:
                break
            try:
                detail = get(f"{API}/{board}/jobs/{job['id']}?questions=true")
            except Exception as err:  # noqa: BLE001
                print(f"skip {board}/{job.get('id')}: {err}")
                continue
            counts.update(set(labels(detail)))
            seen += 1
            time.sleep(DELAY_S)
    with OUT.open("w") as f:
        for text, n in counts.most_common():
            f.write(json.dumps({"question": text, "postings": n, "label": None}) + "\n")
    print(f"{seen} postings, {len(counts)} distinct labels -> {OUT}")


if __name__ == "__main__":
    main()
