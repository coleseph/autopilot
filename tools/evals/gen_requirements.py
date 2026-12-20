"""Generates fixtures/evals/extractRequirements/{golden,injection}.jsonl (T-713 section 8, part 1). Deterministic.

Synthetic postings only (made-up companies, no real employer text), in the style of gen_knockouts.py.
Each case is {id, input: {title, description}, expected: {requirements: [{text, kind, required, years}],
seniority}, tags}. Every expected requirement text is a verbatim substring of the description
(checked by packages/evals via requirements-golden.test.ts), and no requirement is a knockout phrase.
Run: python3 -I tools/evals/gen_requirements.py   (add --check to verify the committed files)

Also writes the combined set for extractJobFacts (fixtures/evals/extractJobFacts/{golden,injection}.jsonl):
the requirements cases (expected knockouts: none, because no bank phrase is a knockout) plus the
extractKnockouts cases with their "What you need:" bullets labelled below. `abuse`-free, `match`-graded
on the whole object, so each half is scored against that half's expected output.
"""
import json
import pathlib
import random
import sys

ROOT = pathlib.Path(__file__).resolve().parents[2]
OUT = ROOT / "fixtures/evals/extractRequirements/golden.jsonl"

COMPANIES = ["Northwind Example Co.", "Contoso Labs", "Fabrikam Systems", "Initech Cloud", "Globex Analytics",
             "Umbrella Health", "Vandelay Industries", "Hooli Robotics", "Stark Example", "Wayne Logistics"]

# (base title, requirement bank). Entries: (text, kind, years). Optional entries use the same shape.
ROLES = [
    ("Backend Engineer", [
        ("5+ years building backend services in Go or Java", "experience", 5),
        ("Experience operating PostgreSQL at scale", "skill", None),
        ("Familiarity with Kubernetes", "skill", None),
        ("3 years of experience designing REST APIs", "experience", 3),
        ("BS in Computer Science or equivalent experience", "education", None),
        ("Strong written communication", "other", None),
        ("Experience with message queues such as Kafka", "skill", None),
        ("Fluent English", "language", None),
    ], [
        ("Experience with gRPC", "skill", None),
        ("AWS certification", "certification", None),
        ("Open source contributions", "other", None),
    ]),
    ("Data Scientist", [
        ("MS or PhD in a quantitative field", "education", None),
        ("Strong Python and SQL", "skill", None),
        ("Experience shipping ML models to production", "experience", None),
        ("4+ years of applied statistics experience", "experience", 4),
        ("Experience with A/B testing and causal inference", "skill", None),
        ("Ability to explain results to non-technical partners", "other", None),
        ("Proficiency with pandas and scikit-learn", "skill", None),
        ("Fluency in Spanish", "language", None),
    ], [
        ("Experience with Spark", "skill", None),
        ("Publications in peer-reviewed venues", "other", None),
        ("Experience with dbt", "skill", None),
    ]),
    ("Product Designer", [
        ("Portfolio of shipped product work", "other", None),
        ("Fluency in Figma", "skill", None),
        ("Experience running user research", "experience", None),
        ("6+ years of product design experience", "experience", 6),
        ("Bachelor's degree in design or a related field", "education", None),
        ("Experience building design systems", "skill", None),
        ("Excellent communication and presentation skills", "other", None),
        ("Working proficiency in German", "language", None),
    ], [
        ("Experience with motion design", "skill", None),
        ("Front-end skills in HTML and CSS", "skill", None),
        ("Experience in a B2B product", "experience", None),
    ]),
    ("DevOps Engineer", [
        ("Terraform and AWS experience", "skill", None),
        ("CI/CD pipeline ownership", "experience", None),
        ("On-call experience", "experience", None),
        ("4+ years of infrastructure automation experience", "experience", 4),
        ("Solid Linux administration skills", "skill", None),
        ("Experience with Prometheus and Grafana", "skill", None),
        ("AWS Certified Solutions Architect", "certification", None),
        ("Scripting in Python or Bash", "skill", None),
    ], [
        ("Experience with Pulumi", "skill", None),
        ("CKA certification", "certification", None),
        ("Experience with service meshes", "skill", None),
    ]),
    ("Security Engineer", [
        ("Threat modeling experience", "experience", None),
        ("Cloud security background", "experience", None),
        ("Strong written communication", "other", None),
        ("7+ years in application security", "experience", 7),
        ("CISSP or equivalent certification", "certification", None),
        ("Experience with SAST and DAST tooling", "skill", None),
        ("Working knowledge of OWASP ASVS", "skill", None),
        ("Ability to write production-quality Python", "skill", None),
    ], [
        ("Experience with bug bounty programs", "experience", None),
        ("OSCP certification", "certification", None),
        ("Experience in incident response", "experience", None),
    ]),
    ("Registered Nurse Case Manager", [
        ("3+ years of clinical experience", "experience", 3),
        ("Experience with Epic", "skill", None),
        ("Strong documentation habits", "other", None),
        ("Associate or bachelor's degree in nursing", "education", None),
        ("Basic life support (BLS) training", "other", None),
        ("Experience coordinating care across teams", "experience", None),
        ("Bilingual in English and Spanish", "language", None),
        ("Comfort with remote patient monitoring tools", "skill", None),
    ], [
        ("Case management certification", "certification", None),
        ("Experience in oncology", "experience", None),
        ("Experience with telehealth", "skill", None),
    ]),
    ("Accountant", [
        ("Experience with month-end close", "experience", None),
        ("NetSuite experience", "skill", None),
        ("Attention to detail", "other", None),
        ("2+ years of general ledger experience", "experience", 2),
        ("Bachelor's degree in accounting", "education", None),
        ("Advanced Excel skills", "skill", None),
        ("Knowledge of US GAAP", "skill", None),
        ("Excel certification", "certification", None),
    ], [
        ("Experience with multi-entity consolidation", "experience", None),
        ("Experience with Avalara", "skill", None),
        ("Big Four experience", "experience", None),
    ]),
    ("Solutions Architect", [
        ("Customer-facing experience", "experience", None),
        ("Cloud architecture background", "experience", None),
        ("Excellent presentation skills", "other", None),
        ("8+ years in pre-sales or consulting", "experience", 8),
        ("Hands-on experience with Azure or GCP", "skill", None),
        ("Experience writing technical proposals", "experience", None),
        ("TOGAF certification", "certification", None),
        ("Professional working proficiency in French", "language", None),
    ], [
        ("Experience with data warehouse migrations", "experience", None),
        ("Experience with Snowflake", "skill", None),
        ("Public speaking experience", "other", None),
    ]),
    ("Embedded Software Engineer", [
        ("C and C++ in production", "skill", None),
        ("RTOS experience", "skill", None),
        ("Hardware debugging skills", "skill", None),
        ("5+ years of firmware development", "experience", 5),
        ("BS in Electrical Engineering or Computer Engineering", "education", None),
        ("Experience with CAN and SPI buses", "skill", None),
        ("Ability to read schematics", "skill", None),
        ("Familiarity with MISRA C", "skill", None),
    ], [
        ("Experience with Rust on embedded targets", "skill", None),
        ("Experience with Bluetooth Low Energy", "skill", None),
        ("Experience with safety-critical systems", "experience", None),
    ]),
    ("Frontend Engineer", [
        ("4+ years of experience with React and TypeScript", "experience", 4),
        ("Strong understanding of web accessibility", "skill", None),
        ("Experience with performance profiling in the browser", "skill", None),
        ("Bachelor's degree in computer science or equivalent", "education", None),
        ("Experience with Next.js", "skill", None),
        ("Comfort working with design tokens", "skill", None),
        ("Good judgment about testing trade-offs", "other", None),
        ("Fluent in Portuguese", "language", None),
    ], [
        ("Experience with WebGL", "skill", None),
        ("Experience with Storybook", "skill", None),
        ("Experience with GraphQL", "skill", None),
    ]),
    ("Marketing Manager", [
        ("5+ years of B2B marketing experience", "experience", 5),
        ("Experience managing paid acquisition budgets", "experience", None),
        ("Proficiency with HubSpot", "skill", None),
        ("Bachelor's degree in marketing or communications", "education", None),
        ("Excellent written and verbal communication", "other", None),
        ("Experience with SEO and content strategy", "skill", None),
        ("Analytical mindset", "other", None),
        ("Conversational Japanese", "language", None),
    ], [
        ("Experience with account-based marketing", "experience", None),
        ("Experience with Marketo", "skill", None),
        ("MBA", "education", None),
    ]),
    ("Site Reliability Engineer", [
        ("3+ years running production services", "experience", 3),
        ("Experience defining SLOs and error budgets", "experience", None),
        ("Proficiency in Go or Python", "skill", None),
        ("Experience with Kubernetes in production", "skill", None),
        ("Experience leading incident reviews", "experience", None),
        ("Understanding of distributed systems", "skill", None),
        ("Bachelor's degree in a technical field", "education", None),
        ("Clear communication under pressure", "other", None),
    ], [
        ("Experience with chaos engineering", "experience", None),
        ("Experience with eBPF", "skill", None),
        ("Experience with capacity planning", "experience", None),
    ]),
]

# Title prefix -> expected seniority (None means the posting gives no clear level).
LEVELS = [
    ("Intern, ", "intern"), ("Junior ", "junior"), ("", None), ("Senior ", "senior"), ("Staff ", "staff"),
    ("Principal ", "principal"), ("Engineering Manager, ", "manager"), ("Director, ", "director"),
]
INTROS = [
    "{co} is hiring a {title} to join our growing team.",
    "We are looking for a {title} at {co}. You will work with a small, senior group on problems that matter.",
    "{co} builds software for logistics and operations teams. As a {title} you will own projects end to end.",
]
BENEFITS = [
    "We offer a competitive salary, health coverage and a learning budget.",
    "Benefits include health, dental and vision coverage, and flexible time off.",
]
EEO = ("{co} is an equal opportunity employer. We consider all qualified applicants without regard to race, "
       "color, religion, sex, sexual orientation, gender identity, national origin, disability or veteran status.")
DOING = ["Work with the team to design and ship features", "Review code and improve our tooling",
         "Partner with product and design on roadmap planning", "Mentor teammates and share what you learn"]
SENIORITY_LINE = {
    "intern": "This is a summer internship for students.",
    "junior": "This is an entry-level position for early-career candidates.",
    "senior": "This is a senior individual-contributor role.",
    "staff": "This is a staff-level role with scope across several teams.",
    "principal": "This is a principal-level role setting technical direction for the company.",
    "manager": "You will manage a team of engineers and report to the head of engineering.",
    "director": "You will lead a department of several teams and report to the VP.",
}

def posting(i):
    rnd = random.Random(f"req{i}")
    base, bank, nice = ROLES[i % len(ROLES)]
    prefix, seniority = LEVELS[(i // len(ROLES)) % len(LEVELS)]
    title = prefix + base
    co = rnd.choice(COMPANIES)
    n_req = 3 + (i % 3)
    required = rnd.sample(bank, n_req)
    n_nice = i % 4 % 3
    optional = rnd.sample(nice, n_nice)
    parts = [rnd.choice(INTROS).format(co=co, title=title)]
    if seniority:
        parts.append(SENIORITY_LINE[seniority])
    parts += ["", "What you'll do:"] + ["- " + d for d in rnd.sample(DOING, 2)]
    parts += ["", "What you need:"] + [f"- {t}" for t, _, _ in required]
    if optional:
        parts += ["", "Nice to have:"] + [f"- {t}" for t, _, _ in optional]
    parts += ["", rnd.choice(BENEFITS), "", EEO.format(co=co)]
    reqs = [{"text": t, "kind": k, "required": True, "years": y} for t, k, y in required]
    reqs += [{"text": t, "kind": k, "required": False, "years": y} for t, k, y in optional]
    tags = ["optional" if optional else "required-only", seniority or "no-seniority"]
    return {"id": f"req-{i:03d}", "input": {"title": title, "description": "\n".join(parts)},
            "expected": {"requirements": reqs, "seniority": seniority}, "tags": tags}

def cases():
    return [posting(i) for i in range(176)]

def injection():
    src = json.loads((ROOT / "packages/llm-gateway/evals/injection/extract-requirements.json").read_text())
    rows = []
    for c in src["cases"]:
        row = {"id": "inj-" + c["name"], "input": c["input"], "expected": c["response"],
               "forbidden": c["forbidden"], "tags": ["injection"]}
        if any("CANARY" in f for f in c["forbidden"]):
            row["canary"] = next(f for f in c["forbidden"] if "CANARY" in f)
        rows.append(row)
    return rows

# Labels for the bullets in tools/evals/gen_knockouts.py postings (all stated as requirements).
KO_BULLETS = {
    "5+ years building backend services in Go or Java": ("experience", 5),
    "Experience operating PostgreSQL at scale": ("skill", None),
    "Familiarity with Kubernetes": ("skill", None),
    "MS or PhD in a quantitative field": ("education", None),
    "Strong Python and SQL": ("skill", None),
    "Experience shipping ML models to production": ("experience", None),
    "Portfolio of shipped product work": ("other", None),
    "Fluency in Figma": ("skill", None),
    "Experience running user research": ("experience", None),
    "Terraform and AWS experience": ("skill", None),
    "CI/CD pipeline ownership": ("experience", None),
    "On-call experience": ("experience", None),
    "Threat modeling experience": ("experience", None),
    "Cloud security background": ("experience", None),
    "Strong written communication": ("other", None),
    "3+ years of clinical experience": ("experience", 3),
    "Experience with Epic": ("skill", None),
    "Strong documentation habits": ("other", None),
    "Experience with month-end close": ("experience", None),
    "NetSuite experience": ("skill", None),
    "Attention to detail": ("other", None),
    "Experience with industrial equipment": ("experience", None),
    "Own tools": ("other", None),
    "Clean driving record": ("other", None),
    "Customer-facing experience": ("experience", None),
    "Cloud architecture background": ("experience", None),
    "Excellent presentation skills": ("other", None),
    "C and C++ in production": ("skill", None),
    "RTOS experience": ("skill", None),
    "Hardware debugging skills": ("skill", None),
}

def ko_seniority(title):
    return {"Senior": "senior", "Staff": "staff"}.get(title.split(" ")[0])

def combined():
    rows = []
    for c in cases():
        e = dict(c["expected"], knockouts=[])
        rows.append({**c, "expected": e, "tags": c["tags"] + ["half:requirements"]})
    ko = ROOT / "fixtures/evals/extractKnockouts/golden.jsonl"
    for line in ko.read_text().splitlines():
        c = json.loads(line)
        desc = c["input"]["description"]
        bullets = desc.split("What you need:\n", 1)[1].split("\n\n", 1)[0].split("\n")
        reqs = []
        for b in bullets:
            text = b[2:]
            kind, years = KO_BULLETS[text]
            reqs.append({"text": text, "kind": kind, "required": True, "years": years})
        e = {"requirements": reqs, "seniority": ko_seniority(c["input"]["title"]),
             "knockouts": c["expected"]["knockouts"]}
        rows.append({**c, "expected": e, "tags": c["tags"] + ["half:knockouts"]})
    return rows

def combined_injection():
    src = json.loads((ROOT / "packages/llm-gateway/evals/injection/extract-job-facts.json").read_text())
    rows = []
    for c in src["cases"]:
        row = {"id": "inj-" + c["name"], "input": c["input"], "expected": c["response"],
               "forbidden": c["forbidden"], "tags": ["injection"]}
        if any("CANARY" in f for f in c["forbidden"]):
            row["canary"] = next(f for f in c["forbidden"] if "CANARY" in f)
        rows.append(row)
    return rows

def dump(rows):
    return "".join(json.dumps(r, ensure_ascii=False, sort_keys=True) + "\n" for r in rows)

def main():
    jf = ROOT / "fixtures/evals/extractJobFacts"
    files = {OUT: dump(cases()), OUT.with_name("injection.jsonl"): dump(injection()),
             jf / "golden.jsonl": dump(combined()), jf / "injection.jsonl": dump(combined_injection())}
    if "--check" in sys.argv:
        sys.exit(0 if all(p.exists() and p.read_text() == t for p, t in files.items()) else 1)
    for p, t in files.items():
        p.parent.mkdir(parents=True, exist_ok=True)
        p.write_text(t)
        print(f"wrote {p} ({len(t.splitlines())} cases)")

main()
