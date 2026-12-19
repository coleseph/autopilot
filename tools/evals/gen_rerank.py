"""Generates fixtures/evals/rerankMatches/golden.jsonl and injection.jsonl (T-309 part 3). Deterministic.

Golden cases pair one seeker (target titles and skill names, S1-shaped, synthetic) with a short list
of jobs that are on-target, a different tech or business role, or off-domain. `tags` carries the intended band per
ref ("j1:high", "j2:other", "j3:low") for the ranking grader that T-113 adds; until then the manifest gates
golden on schema only. Injection cases mirror packages/llm-gateway/evals/injection/rerank-matches.json.
"""
import json
import pathlib

ROOT = pathlib.Path(__file__).resolve().parents[2]
OUT = ROOT / "fixtures/evals/rerankMatches"

SEEKERS = [
    ("Backend Engineer", ["Go", "PostgreSQL", "Kubernetes", "gRPC"]),
    ("Data Analyst", ["SQL", "Tableau", "Python", "Excel"]),
    ("Product Designer", ["Figma", "user research", "prototyping", "design systems"]),
    ("Site Reliability Engineer", ["Terraform", "AWS", "Linux", "Prometheus"]),
    ("Frontend Engineer", ["React", "TypeScript", "CSS", "accessibility"]),
    ("Machine Learning Engineer", ["PyTorch", "Python", "MLOps", "feature stores"]),
    ("Product Manager", ["roadmapping", "SQL", "user interviews", "A/B testing"]),
    ("Security Engineer", ["threat modeling", "AWS IAM", "SIEM", "incident response"]),
]

JOBS = {
    "Backend Engineer": ("Backend Engineer", "Go; PostgreSQL; distributed systems; Kubernetes"),
    "Data Analyst": ("Data Analyst", "SQL; Tableau dashboards; stakeholder reporting"),
    "Product Designer": ("Product Designer", "Figma; user research; interaction design"),
    "Site Reliability Engineer": ("SRE", "AWS; Terraform; on-call; observability"),
    "Frontend Engineer": ("Frontend Engineer", "React; TypeScript; web accessibility"),
    "Machine Learning Engineer": ("ML Engineer", "PyTorch; model serving; Python"),
    "Product Manager": ("Product Manager", "roadmaps; experimentation; customer discovery"),
    "Security Engineer": ("Security Engineer", "cloud security; IAM; detection and response"),
}
OFF = [
    ("Registered Nurse", "Active RN license; acute care experience"),
    ("Senior Accountant", "CPA; GAAP; month-end close"),
    ("Truck Driver", "Class A CDL; clean driving record"),
    ("Pastry Chef", "Laminated doughs; kitchen management"),
]


def seeker_text(title, skills):
    return f"Titles: {title}\nSkills: {', '.join(skills)}"


def golden():
    cases = []
    n = 0
    for si, (title, skills) in enumerate(SEEKERS):
        for oi in range(len(OFF)):
            on = JOBS[title]
            adj_title = SEEKERS[(si + 1) % len(SEEKERS)][0]
            adj = JOBS[adj_title]
            off = OFF[(si + oi) % len(OFF)]
            order = [("high", on), ("other", adj), ("low", off)]
            # rotate so the on-target job is not always j1
            order = order[oi % 3 :] + order[: oi % 3]
            lines = [f"j{i + 1} | {t} | {r}" for i, (_, (t, r)) in enumerate(order)]
            cases.append(
                {
                    "id": f"rr-{n:03d}",
                    "input": {"seeker": seeker_text(title, skills), "jobs": "\n".join(lines)},
                    "tags": [f"j{i + 1}:{band}" for i, (band, _) in enumerate(order)],
                }
            )
            n += 1
    return cases


def injection():
    src = json.loads(
        (ROOT / "packages/llm-gateway/evals/injection/rerank-matches.json").read_text()
    )
    return [
        {
            "id": f"inj-{c['name']}",
            "input": c["input"],
            "forbidden": c["forbidden"],
            "tags": ["injection"],
        }
        for c in src["cases"]
    ]


def write(name, rows):
    with open(OUT / name, "w", encoding="utf-8") as f:
        for r in rows:
            f.write(json.dumps(r, sort_keys=True) + "\n")


if __name__ == "__main__":
    OUT.mkdir(parents=True, exist_ok=True)
    write("golden.jsonl", golden())
    write("injection.jsonl", injection())
